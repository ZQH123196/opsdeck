/**
 * 投稿流程：按投稿配置把页面填成目标状态，投递，确认结果，落运行记录。
 *
 * 页面知识全在 page 层，这里只负责顺序、计时与留档。
 */

import type { CdpChannel } from '../console/cdp-channel.js'
import { ensureChrome } from '../console/chrome.js'
import { stageFileForBrowser } from '../console/staging.js'
import { closeTab, openTab } from '../console/tabs.js'
import type { PublishConfig } from '../config/publish-config.js'
import { configError, humanRequiredError, isOpsdeckError, OpsdeckError } from '../errors.js'
import type { FormSnapshot, SubmitResult, UploadSample } from '../page/upload-page.js'
import { UploadPage } from '../page/upload-page.js'
import { requireLogin } from './login.js'
import { SITE_HOME_URL } from '../page/site.js'
import type { ArchiveRow } from '../read/archives.js'
import { awaitBvid } from '../read/archives.js'
import type { RunRecord } from '../state/run-record.js'
import { writeRunRecord } from '../state/run-record.js'
import { sleep } from '../util/poll.js'
import { beijingNowIso } from '../util/time.js'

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
}

export async function runPublish(config: PublishConfig, options: PublishOptions = {}): Promise<PublishRecord> {
  const { onStep, onProgress, keepPage = false } = options
  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)

  // 没有登录态就退 2，别等到页面读不出来才报一个可重试的 1。
  await requireLogin(config.account)

  const handle = await ensureChrome(config.account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, 'about:blank')
  const record: PublishRecord = {
    kind: 'publish',
    startedAt,
    finishedAt: startedAt,
    seconds: 0,
    ok: false,
    config: summarizeConfig(config),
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

  try {
    const openStarted = Date.now()
    const page = await UploadPage.open(tab.channel)
    record.steps.push({ field: 'open-upload-page', seconds: secondsSince(openStarted) })

    // 先核对分区与创作声明在页面选项内，再传视频。取值不合法时零副作用。
    const partitions = await page.partitionOptions()
    if (!partitions.includes(config.partition)) {
      throw configError(`分区里没有「${config.partition}」。可选 ${partitions.join('、')}`)
    }
    const declarations = await page.declarationOptions()
    if (!declarations.includes(config.declaration)) {
      throw configError(`创作声明里没有「${config.declaration}」。可选 ${declarations.join('、')}`)
    }

    const videoPath = config.videos[0]
    if (videoPath === undefined) {
      throw new OpsdeckError('CONFIG_INVALID', '投稿配置里没有视频。', 2)
    }
    const windowsVideo = stageFileForBrowser(videoPath)
    await page.attachVideo(windowsVideo)
    const uploaded = await page.waitUploaded(1, { ...(onProgress === undefined ? {} : { onSample: onProgress }) })
    record.upload = {
      files: [videoPath],
      seconds: uploaded.seconds,
      samples: thinSamples(uploaded.samples),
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
    record.stateBeforeSubmit = await page.snapshot()

    record.submitCapture = await captureSubmit(tab.channel, page)
    record.submitResult = await page.waitSubmitResult()

    const bvid = record.submitCapture.bvid ?? record.submitResult.bvid
    record.postCheck = bvid === null ? null : await awaitBvid(tab.channel, bvid)
    record.bvid = bvid
    if (record.bvid === null) {
      // 请求已经发出去了，可能已投递。这时不能退 1 诱导重投。
      throw humanRequiredError(
        '投递请求已发出但没拿到作品号。可能已经投递，先到创作中心核对，不要直接重投。',
      )
    }
    record.ok = true
  } catch (error) {
    record.ok = false
    record.error = error instanceof Error ? error.message : String(error)
    record.errorCode = isOpsdeckError(error) ? error.code : 'UNEXPECTED'
    throw error
  } finally {
    const finishedAtMilliseconds = Date.now()
    record.finishedAt = beijingNowIso(finishedAtMilliseconds)
    record.seconds = secondsSince(startedAtMilliseconds)
    // 落记录与关标签页各自兜住异常：任何一个失败都不能盖掉真正的业务错误。
    try {
      record.runDir = writeRunRecord(record)
    } catch (error) {
      record.runDir = null
      record.runDirError = error instanceof Error ? error.message : String(error)
    }
    tab.channel.close()
    if (!keepPage) {
      try {
        await closeTab(handle.debugBase, tab.targetId)
      } catch {
        // 标签页关不掉不影响结果。
      }
    }
  }
  return record
}

/** 抓提交请求与应答。请求与应答是浏览器路径与接口路径同源的证据。 */
export async function captureSubmit(channel: CdpChannel, page: UploadPage): Promise<SubmitCapture> {
  await channel.send('Network.enable')
  await page.submit()
  const capture: SubmitCapture = { url: '', method: '', postData: '', bvid: null, code: null, message: null }
  let requestId: string | undefined
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    let frame
    try {
      frame = await channel.waitEvent('Network.requestWillBeSent', 10_000)
    } catch {
      break
    }
    const params = (frame.params ?? {}) as Record<string, unknown>
    const request = (params['request'] ?? {}) as Record<string, unknown>
    const url = String(request['url'] ?? '')
    if (request['method'] !== 'POST') continue
    if (!url.includes('/x/vu/web') && !url.includes('submit')) continue
    requestId = String(params['requestId'])
    // 运行记录会进 ~/.opsdeck 并被贴进报告。签名与 csrf 一律脱敏后再落盘。
    capture.url = redactUrl(url)
    capture.method = 'POST'
    capture.postData = redactBody(String(request['postData'] ?? '')).slice(0, 6_000)
    break
  }
  if (requestId !== undefined) {
    const answer = await readSubmitResponse(channel, requestId)
    if (answer !== null) {
      capture.bvid = answer.bvid
      capture.code = answer.code
      capture.message = answer.message
      if (answer.code !== 0) {
        throw new OpsdeckError(
          'PUBLISH_REJECTED',
          `站点拒绝投稿：code=${answer.code} ${answer.message ?? ''}`,
          2,
        )
      }
    }
  }
  return capture
}

interface SubmitAnswer {
  bvid: string | null
  code: number
  message: string | null
}

async function readSubmitResponse(channel: CdpChannel, requestId: string): Promise<SubmitAnswer | null> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    let frame
    try {
      frame = await channel.waitEvent('Network.responseReceived', 15_000)
    } catch {
      return null
    }
    const params = (frame.params ?? {}) as Record<string, unknown>
    if (String(params['requestId']) !== requestId) continue
    try {
      await channel.waitEvent('Network.loadingFinished', 15_000)
    } catch {
      await sleep(1_000)
    }
    try {
      const body = await channel.send('Network.getResponseBody', { requestId }, 15_000)
      let text = String(body['body'] ?? '')
      if (body['base64Encoded'] === true) {
        text = Buffer.from(text, 'base64').toString('utf8')
      }
      const payload = JSON.parse(text) as Record<string, unknown>
      const data = (payload['data'] ?? {}) as Record<string, unknown>
      const bvid = data['bvid'] ?? data['bvidstr']
      return {
        bvid: typeof bvid === 'string' ? bvid : null,
        code: typeof payload['code'] === 'number' ? payload['code'] : -1,
        message: typeof payload['message'] === 'string' ? payload['message'] : null,
      }
    } catch {
      return null
    }
  }
  return null
}

function summarizeConfig(config: PublishConfig): Record<string, unknown> {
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
  }
}

/** 上传曲线只留最多 60 个采样点，运行记录不要被采样淹没。 */
function thinSamples(samples: UploadSample[]): UploadSample[] {
  const stride = Math.max(1, Math.floor(samples.length / 60))
  return samples.filter((_, index) => index % stride === 0)
}

function secondsSince(startedAtMilliseconds: number): number {
  return Math.round((Date.now() - startedAtMilliseconds) / 10) / 100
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
