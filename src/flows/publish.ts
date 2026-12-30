/**
 * 投稿流程：按投稿配置把页面填成目标状态，投递，确认结果，落运行记录。
 *
 * 页面知识全在 page 层，这里只负责顺序、计时与留档。
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ConsoleChannel } from '../console/ports.js'
import { stageFileForBrowser } from '../console/staging.js'
import type { PublishConfig } from '../config/publish-config.js'
import type { CoverVerificationResult } from '../cover/verify-cover.js'
import { fieldWriteError, humanRequiredError, isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import type { DraftPolicy, FormSnapshot, SubmitResult, UploadSample } from '../page/upload-page.js'
import { UploadPage } from '../page/upload-page.js'
import type { ArchiveRow } from '../read/archives.js'
import { awaitBvid } from '../read/archives.js'
import type { ControlInput } from '../state/control-file.js'
import { sha256File } from '../state/control-file.js'
import { assertSubmissionNotDuplicate, upsertLedgerEntry } from '../state/ledger.js'
import type { RunRecord } from '../state/run-record.js'
import { formatEpochSeconds } from '../util/time.js'

import { assertPublishPreflight } from './preflight.js'
import { runWriteFlow, secondsSince, type WriteFlowDeps } from './write-flow.js'

export interface PublishStep {
  field: string
  seconds: number
}

export interface SubmitCapture {
  url: string
  method: string
  postData: string
  bvid: string | null
  code: number | null
  message: string | null
}

export interface PublishUpload {
  files: string[]
  seconds: number
  samples: UploadSample[]
}

export interface PublishRecord extends RunRecord {
  config: Record<string, unknown>
  /** 失败时所处阶段；成功为 null。 */
  failedStage: string | null
  /** 失败前是否可能已在站点产生副作用（临时上传或提交请求）。 */
  mayHaveSiteSideEffect: boolean
  coverVerification: CoverVerificationResult | null
  ledgerError?: string | null
  steps: PublishStep[]
  upload: PublishUpload | null
  fillSeconds: number
  stateBeforeSubmit: FormSnapshot | null
  submitCapture: SubmitCapture | null
  submitResult: SubmitResult | null
  postCheck: ArchiveRow | null
  bvid: string | null
  runDir: string | null
}

export interface PublishOptions {
  onStep?: (step: PublishStep) => void
  onProgress?: (sample: UploadSample) => void
  keepPage?: boolean
  draftPolicy?: DraftPolicy
  /** 显式覆盖防重账本的拦截。 */
  force?: boolean
  /** 队列层自己维护账本时跳过账本读写。 */
  skipLedger?: boolean
  /** 发布记录落盘后回调；成功与失败都会调用。 */
  onFinished?: (record: PublishRecord) => void
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

export async function runPublish(config: PublishConfig, options: PublishOptions = {}): Promise<PublishRecord> {
  const {
    onStep,
    onProgress,
    keepPage = false,
    draftPolicy = 'abort',
    force = false,
    skipLedger = false,
    onFinished,
    deps,
  } = options

  // 前置硬拦截：文字策略、封面核验与防重账本都在动浏览器之前，失败零站点副作用。
  const preflight = assertPublishPreflight(config)
  const videoPath = config.videos[0]
  if (videoPath === undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '投稿配置里没有视频。', 2, {
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
    })
  }
  const videoSha256 = skipLedger ? null : sha256File(videoPath)
  if (videoSha256 !== null) {
    assertSubmissionNotDuplicate({ account: config.account, videoSha256, videoPath }, { force })
  }

  const state: { record: PublishRecord | null } = { record: null }
  let failureHint: string | null = null
  let failureExitCode: 0 | 1 | 2 = 0
  try {
    return await runWriteFlow<PublishRecord>({
      kind: 'publish',
      account: config.account,
      keepPage,
      deps,
      createRecord: (startedAt) => {
        const record: PublishRecord = {
          kind: 'publish',
          startedAt,
          finishedAt: startedAt,
          seconds: 0,
          ok: false,
          config: summarizePublishConfig(config),
          failedStage: null,
          mayHaveSiteSideEffect: false,
          coverVerification: preflight.coverVerification,
          steps: [],
          upload: null,
          fillSeconds: 0,
          stateBeforeSubmit: null,
          submitCapture: null,
          submitResult: null,
          postCheck: null,
          bvid: null,
          runDir: null,
        }
        state.record = record
        return record
      },
      control: (chromeVersion) => publishControlInput(config, chromeVersion),
      run: async ({ channel, record }) => {
        let currentStage = 'open'
        let sideEffect = false
        try {
          const openStarted = Date.now()
          const page = await UploadPage.open(channel, { draftPolicy })
          record.steps.push({ field: 'open-upload-page', seconds: secondsSince(openStarted) })

          currentStage = 'upload'
          sideEffect = true
          // 新版投稿页先选视频，表单与选项才挂载。先传视频，再核对选项，最后填表。
          const windowsVideo = stageFileForBrowser(videoPath)
          await page.attachVideo(windowsVideo)
          const uploaded = await page.waitUploaded(1, { ...(onProgress === undefined ? {} : { onSample: onProgress }) })
          record.upload = {
            files: [videoPath],
            seconds: uploaded.seconds,
            samples: thinSamples(uploaded.samples),
          }
          currentStage = 'fill'

          // 表单挂载后才能核对分区与创作声明；核对发生在填表与提交之前。
          const partitions = await page.partitionOptions()
          if (!partitions.includes(config.partition)) {
            throw new OpsdeckError(
              'CONFIG_INVALID',
              `分区里没有「${config.partition}」。可选 ${partitions.join('、')}`,
              2,
              {
                failedStage: 'fill',
                mayHaveSiteSideEffect: true,
                hint: '视频已传到站点草稿区；按页面可选分区修正 publish.toml 后重试。',
              },
            )
          }
          const declarations = await page.declarationOptions()
          if (!declarations.includes(config.declaration)) {
            throw new OpsdeckError(
              'CONFIG_INVALID',
              `创作声明里没有「${config.declaration}」。可选 ${declarations.join('、')}`,
              2,
              {
                failedStage: 'fill',
                mayHaveSiteSideEffect: true,
                hint: '视频已传到站点草稿区；按页面可选创作声明修正 publish.toml 后重试。',
              },
            )
          }

          const fillStarted = Date.now()
          const plan: Array<{ field: string; action: () => Promise<void> }> = [
            { field: 'title', action: async () => await page.setTitle(config.title) },
            { field: 'description', action: async () => await page.setDescription(config.description) },
            { field: 'declaration', action: async () => await page.setDeclaration(config.declaration) },
            { field: 'partition', action: async () => await page.setPartition(config.partition) },
            { field: 'tags', action: async () => await page.setTags(config.tags) },
            { field: 'visibility', action: async () => await page.setVisibility(config.visibility) },
          ]
          if (config.cover !== null) {
            const windowsCover = stageFileForBrowser(config.cover)
            plan.push({
              field: 'cover',
              action: async () => {
                await page.setCover(windowsCover)
              },
            })
          }
          plan.push({ field: 'schedule', action: async () => await page.setSchedule(config.scheduleAt) })

          for (const step of plan) {
            const stepStarted = Date.now()
            await step.action()
            const timing: PublishStep = { field: step.field, seconds: secondsSince(stepStarted) }
            record.steps.push(timing)
            onStep?.(timing)
          }
          record.fillSeconds = secondsSince(fillStarted)
          const beforeSubmit = await page.snapshot()
          record.stateBeforeSubmit = beforeSubmit
          assertReadyToSubmit(beforeSubmit, config)

          currentStage = 'submit'
          sideEffect = true
          record.submitCapture = await captureSubmit(channel, page, (capture) => {
            record.submitCapture = capture
          })
          record.submitResult = await page.waitSubmitResult()

          currentStage = 'post-check'
          const bvid = record.submitCapture.bvid ?? record.submitResult.bvid
          record.postCheck = bvid === null ? null : await awaitBvid(channel, bvid)
          record.bvid = bvid
          if (record.bvid === null) {
            // 请求已经发出去了，可能已投递。这时不能退 1 诱导重投。
            throw humanRequiredError(
              '投递请求已发出但没拿到作品号。可能已经投递，先到创作中心核对，不要直接重投。',
              {
                failedStage: 'post-check',
                mayHaveSiteSideEffect: true,
                hint: '立即到创作中心核对是否已生成作品，不要直接重投。',
              },
            )
          }
          assertPublishedVisibility(config, record.postCheck)
          record.failedStage = null
          record.mayHaveSiteSideEffect = sideEffect
        } catch (error) {
          record.failedStage =
            isOpsdeckError(error) && error.failedStage !== undefined ? error.failedStage : currentStage
          record.mayHaveSiteSideEffect =
            isOpsdeckError(error) && error.mayHaveSiteSideEffect !== undefined ? error.mayHaveSiteSideEffect : sideEffect
          throw withErrorContext(error, {
            failedStage: record.failedStage,
            mayHaveSiteSideEffect: record.mayHaveSiteSideEffect,
            ...(isOpsdeckError(error) ? {} : { hint: '查看运行记录定位失败阶段；修正后重试。' }),
          })
        }
      },
    })
  } catch (error) {
    failureHint = isOpsdeckError(error) ? error.hint ?? null : null
    failureExitCode = isOpsdeckError(error) ? error.exitCode : 1
    throw error
  } finally {
    const finishedRecord = state.record
    if (finishedRecord !== null && !skipLedger && videoSha256 !== null) {
      try {
        const ledgerStatus = finishedRecord.ok
          ? config.publishMode === 'schedule'
            ? 'scheduled'
            : 'published'
          : failureExitCode === 2
            ? 'human_required'
            : 'failed'
        upsertLedgerEntry({
          account: config.account,
          videoSha256,
          videoPath,
          title: config.title,
          visibility: config.visibility,
          publishMode: config.publishMode,
          scheduleAt: config.scheduleAt,
          status: ledgerStatus,
          bvid: finishedRecord.bvid,
          runDir: finishedRecord.runDir,
          configPath: config.source,
          failedStage: finishedRecord.failedStage,
          mayHaveSiteSideEffect: finishedRecord.mayHaveSiteSideEffect,
          errorCode: finishedRecord.errorCode ?? null,
          error: finishedRecord.error ?? null,
          hint: failureHint,
        })
      } catch (error) {
        finishedRecord.ledgerError = error instanceof Error ? error.message : String(error)
        if (finishedRecord.runDir !== null) {
          try {
            writeFileSync(
              join(finishedRecord.runDir, 'record.json'),
              `${JSON.stringify(finishedRecord, null, 2)}\n`,
              'utf8',
            )
          } catch {
            // 运行记录已经写过一次；补写失败不盖业务结果。
          }
        }
      }
    }
    if (finishedRecord !== null && onFinished !== undefined) {
      try {
        onFinished(finishedRecord)
      } catch {
        // 回调只用于账本/队列回写；失败不盖掉业务结果。
      }
    }
  }
}

/**
 * 抓提交请求与应答。请求与应答是浏览器路径与接口路径同源的证据。
 *
 * 判据：应答等待必须在动作之前登记。动作之后再登记会漏掉已经发生的应答。
 * Playwright 只提供这一种形状，所以这里先登记、再点提交、最后取应答。
 */
export async function captureSubmit(
  channel: ConsoleChannel,
  page: UploadPage,
  onCapture?: (capture: SubmitCapture) => void,
): Promise<SubmitCapture> {
  const capture: SubmitCapture = { url: '', method: '', postData: '', bvid: null, code: null, message: null }
  const waiter = channel.captureResponse(
    (url, method) =>
      method === 'POST' && (url.includes('/x/vu/web') || url.includes('submit')),
    25_000,
  )
  let submitted = false
  try {
    await page.submit()
    submitted = true
  } finally {
    if (!submitted) {
      waiter.cancel()
    }
  }
  const response = await waiter.answer
  // 运行记录会进 ~/.opsdeck 并被贴进报告。签名与 csrf 一律脱敏后再落盘。
  capture.url = redactUrl(response.url)
  capture.method = 'POST'
  capture.postData = redactBody(response.requestBody).slice(0, 6_000)
  const answer = parseSubmitAnswer(response.text)
  if (answer !== null) {
    capture.bvid = answer.bvid
    capture.code = answer.code
    capture.message = answer.message
    onCapture?.(capture)
    if (answer.code !== 0) {
      const signal = detectSubmitHumanSignal(response.text, answer.message)
      if (signal !== null) {
        throw humanRequiredError(`站点拒绝投稿并要求人工处理：${signal}（code=${answer.code} ${answer.message ?? ''}）`, {
          failedStage: 'submit',
          mayHaveSiteSideEffect: true,
          hint: '站点可能已收到提交请求。先到创作中心核对作品状态，再由人处理审核/验证码/风控提示；不要自动循环重试。',
        })
      }
      throw new OpsdeckError(
        'PUBLISH_REJECTED',
        `站点拒绝投稿：code=${answer.code} ${answer.message ?? ''}`,
        2,
        {
          failedStage: 'submit',
          mayHaveSiteSideEffect: true,
          hint: '核对站点拒绝原因与提交响应；修改后可重试。若请求可能已投递，先到创作中心核对，不要直接重投。',
        },
      )
    }
    const afterSuccessSignal = detectSubmitHumanSignal(response.text, null, true)
    if (afterSuccessSignal !== null) {
      throw humanRequiredError(`提交应答提示需要人工处理：${afterSuccessSignal}`, {
        failedStage: 'submit',
        mayHaveSiteSideEffect: true,
        hint: '立即到创作中心核对是否已生成作品；由人处理人机验证或审核提示，不要直接重投。',
      })
    }
  }
  return capture
}

interface SubmitAnswer {
  bvid: string | null
  code: number
  message: string | null
}

/** 解析投稿提交的应答体。读不懂就是读不懂，返回 null，不猜。 */
export function parseSubmitAnswer(text: string): SubmitAnswer | null {
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  const data = (payload['data'] ?? {}) as Record<string, unknown>
  const bvid = data['bvid'] ?? data['bvidstr']
  return {
    bvid: typeof bvid === 'string' ? bvid : null,
    code: typeof payload['code'] === 'number' ? payload['code'] : -1,
    message: typeof payload['message'] === 'string' ? payload['message'] : null,
  }
}

/** 提交应答中的人机验证 / 审核拦截信号。 */
export function detectSubmitHumanSignal(text: string, message: string | null, structuredOnly = false): string | null {
  let payload: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>
    }
  } catch {
    payload = null
  }
  const data = payload !== null && payload['data'] !== null && typeof payload['data'] === 'object'
    ? (payload['data'] as Record<string, unknown>)
    : {}
  if (data['need_captcha'] === true || payload?.['need_captcha'] === true) return '站点要求验证码'
  if (typeof data['v_voucher'] === 'string' && data['v_voucher'] !== '') return '站点要求安全验证'
  if (typeof data['b_v_voucher'] === 'string' && data['b_v_voucher'] !== '') return '站点要求安全验证'
  if (structuredOnly) return null
  const combined = `${message ?? ''} ${typeof payload?.['message'] === 'string' ? payload['message'] : ''}`
  const patterns = ['验证码', 'captcha', '滑块', '安全验证', '审核', '违规', '风控', '账号异常', '频繁']
  const hit = patterns.find((pattern) => combined.toLowerCase().includes(pattern.toLowerCase()))
  return hit === undefined ? null : `站点提示包含「${hit}」`
}

/** 自见投稿的投递后回读：作品列表必须读到且只自己可见，否则立即报需要人工。 */
export function assertPublishedVisibility(config: PublishConfig, postCheck: ArchiveRow | null): void {
  if (config.visibility !== 'self') return
  if (postCheck === null) {
    throw humanRequiredError('投递后作品列表没读到该作品，无法核对仅自己可见。立即到创作中心核对，不要重投。', {
      failedStage: 'post-check',
      mayHaveSiteSideEffect: true,
      hint: '立即到创作中心核对是否已生成作品以及可见范围；不要重投。',
    })
  }
  if (postCheck.onlySelf !== 1) {
    throw humanRequiredError(
      `作品 ${postCheck.bvid ?? '(无 BV 号)'} 投递后作品列表回读 onlySelf=${postCheck.onlySelf}，不是仅自己可见。立即到创作中心核对，不要重投。`,
      {
        failedStage: 'post-check',
        mayHaveSiteSideEffect: true,
        hint: '立即到创作中心核对可见范围；不要重投。',
      },
    )
  }
}

/** 提交前回读核对全部取值，尤其是可见范围；任何一项不一致都不提交。 */
export function assertReadyToSubmit(state: FormSnapshot, config: PublishConfig): void {
  if (state.title !== config.title) {
    throw fieldWriteError(`提交前标题回读不一致：期望 ${JSON.stringify(config.title)}，实际 ${JSON.stringify(state.title)}`)
  }
  if (state.description.trim() !== config.description.trim()) {
    throw fieldWriteError('提交前简介回读不一致。')
  }
  if (state.partition !== config.partition) {
    throw fieldWriteError(`提交前分区回读不一致：期望 ${config.partition}，实际 ${state.partition ?? '空'}`)
  }
  if (state.declaration !== config.declaration) {
    throw fieldWriteError(`提交前创作声明回读不一致：期望 ${config.declaration}，实际 ${state.declaration ?? '空'}`)
  }
  if (state.visibility !== config.visibility) {
    throw fieldWriteError(`提交前可见范围回读不一致：期望 ${config.visibility}，实际 ${state.visibility ?? '空'}`)
  }
  const expectedTags = [...config.tags].sort().join('\u0000')
  const actualTags = [...state.tags].sort().join('\u0000')
  if (expectedTags !== actualTags) {
    throw fieldWriteError(`提交前标签回读不一致：期望 ${config.tags.join(',')}，实际 ${state.tags.join(',')}`)
  }
  if (config.cover !== null && (state.coverUrl === null || state.coverUrl.trim() === '')) {
    throw humanRequiredError('提交前封面为空：配置指定了封面，但没有读到封面地址，不能提交。', {
      failedStage: 'fill',
      mayHaveSiteSideEffect: true,
      hint: '确认站点已接受配置指定封面后再重试；不要直接提交。',
    })
  }
  if (config.publishMode === 'now') {
    if (state.scheduleActive !== false) {
      throw fieldWriteError(`提交前定时开关状态不一致：期望关闭，实际 ${String(state.scheduleActive)}`)
    }
    if (state.scheduledAt !== null) {
      throw fieldWriteError(`提交前非定时投稿不应带定时时间，实际 ${state.scheduledAt}`)
    }
  } else {
    if (state.scheduleActive !== true) {
      throw fieldWriteError(`提交前定时开关状态不一致：期望打开，实际 ${String(state.scheduleActive)}`)
    }
    if (config.scheduleAt === null) {
      throw fieldWriteError('投稿配置缺少定时时间，不能提交定时投稿。')
    }
    const expectedAt = new Date(config.scheduleAt * 1000).toISOString()
    if (state.scheduledAt !== expectedAt) {
      throw fieldWriteError(`提交前定时时间不一致：期望 ${expectedAt}，实际 ${state.scheduledAt ?? '空'}`)
    }
    const expectedText = formatEpochSeconds(config.scheduleAt)
    if (!state.scheduleText.includes(expectedText)) {
      throw fieldWriteError(`提交前定时区域文本未包含 ${expectedText}：${state.scheduleText}`)
    }
  }
}

/** 投稿写操作的控制文件输入：配置摘要与源文件（配置、视频、封面）。 */
export function publishControlInput(config: PublishConfig, chromeVersion: string | null): ControlInput {
  const sources: NonNullable<ControlInput['sources']> = [
    { role: 'publish-config', path: config.source },
    ...config.videos.map((path) => ({ role: 'video' as const, path })),
  ]
  if (config.cover !== null) {
    sources.push({ role: 'cover', path: config.cover })
  }
  return {
    params: summarizePublishConfig(config),
    sources,
    chromeVersion,
  }
}

/** 投稿配置摘要：投稿配置、运行记录与控制文件共用同一份口径。 */
export function summarizePublishConfig(config: PublishConfig): Record<string, unknown> {
  return {
    source: config.source,
    account: config.account,
    videos: config.videos,
    cover: config.cover,
    title: config.title,
    partition: config.partition,
    declaration: config.declaration,
    tags: config.tags,
    description: config.description,
    visibility: config.visibility,
    publishMode: config.publishMode,
    scheduleAt: config.scheduleAt,
    upstream: config.upstream,
  }
}

/** 上传曲线只留最多 60 个采样点，运行记录不要被采样淹没。 */
function thinSamples(samples: UploadSample[]): UploadSample[] {
  const stride = Math.max(1, Math.floor(samples.length / 60))
  return samples.filter((_, index) => index % stride === 0)
}

const SENSITIVE_QUERY = new Set([
  'csrf',
  'w_rid',
  'wts',
  'b_wet',
  't',
  'x-bili-device-req-json',
  'x-bili-locale-json',
])

/** 去掉地址里的签名参数。 */
function redactUrl(url: string): string {
  const [base, query] = url.split('?', 2)
  if (base === undefined || query === undefined) return url
  const kept = query
    .split('&')
    .filter((pair) => pair !== '')
    .map((pair) => {
      const [rawKey] = pair.split('=', 1)
      const key = rawKey ?? ''
      return SENSITIVE_QUERY.has(key) ? `${key}=***` : pair
    })
  return `${base}?${kept.join('&')}`
}

/** 去掉请求体里的 csrf 值。 */
function redactBody(body: string): string {
  return body.replace(/("csrf"\s*:\s*")[^"]*(")/g, '$1***$2')
}
