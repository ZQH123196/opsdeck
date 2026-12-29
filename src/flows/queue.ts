/**
 * 防重账本与定时排期队列的业务流程。
 *
 * 入队前校验配置、封面与文字策略；按源视频 sha256 + 账号 + 平台登记主键。
 * 单次触发执行队列下一条；退出码 2 会暂停条目并暂停队列，不消费后续条目。
 * queue run 用锁文件互斥，并检查 startedAt 标记，避免并发或崩溃后重复消费。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { type PublishConfig, loadPublishConfig, loadPublishConfigIdentity } from '../config/publish-config.js'
import {
  buildDiagnostic,
  configError,
  humanRequiredError,
  isOpsdeckError,
  OpsdeckError,
  withErrorContext,
} from '../errors.js'
import { resolvePublishMeta } from '../prepare/publish-meta.js'
import { sha256File } from '../state/control-file.js'
import {
  assertSubmissionNotDuplicate,
  isBlockingLedgerEntry,
  type LedgerEntry,
  type LedgerFile,
  loadLedger,
  loadQueue,
  type QueueEntry,
  type QueueFile,
  queuePath,
  saveLedgerAndQueue,
  saveQueue,
  submissionKey,
  upsertLedgerEntry,
} from '../state/ledger.js'
import { beijingNowIso } from '../util/time.js'
import { assertPublishPreflight } from './preflight.js'
import { type PublishRecord, runPublish } from './publish.js'

export interface AddQueueOptions {
  force?: boolean
  now?: number
}

export interface AddQueueResult {
  entries: QueueEntry[]
  ledgerEntries: LedgerEntry[]
}

/** 把输入路径归一到 publish.toml 路径。支持 toml、成片视频或 publish-meta.json。 */
export function resolveQueueConfigPath(input: string): string {
  const resolved = resolve(input.replace(/^~\//, `${process.env['HOME'] ?? ''}/`))
  if (!existsSync(resolved)) {
    throw configError(`队列输入不存在：${resolved}`)
  }
  if (resolved.endsWith('.toml')) return resolved
  let videoPath: string
  if (resolved.endsWith('.publish-meta.json')) {
    videoPath = resolvePublishMeta(resolved).videoPath
  } else {
    videoPath = resolved
  }
  const stem = videoPath.slice(videoPath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
  const configPath = join(dirname(videoPath), `${stem}.publish.toml`)
  if (!existsSync(configPath)) {
    throw configError(`找不到成片对应的投稿配置：${configPath}。先运行 opsdeck prepare 生成 publish.toml。`)
  }
  return configPath
}

function makeQueueEntryId(nowMs: number): string {
  return `q-${nowMs.toString(36)}-${randomUUID().slice(0, 8)}`
}

function previousFromExisting(existing: LedgerEntry | undefined): LedgerEntry['previous'] {
  if (existing === undefined) return null
  if (existing.status === 'pending' && existing.previous !== null) return existing.previous
  return {
    status: existing.status,
    bvid: existing.bvid,
    runDir: existing.runDir,
    updatedAt: existing.updatedAt,
  }
}

function toLedgerEntryFromQueue(
  entry: QueueEntry,
  existing: LedgerEntry | undefined,
  nowIso: string,
): LedgerEntry {
  return {
    key: submissionKey(entry.account, entry.videoSha256),
    platform: 'bilibili',
    account: entry.account,
    videoSha256: entry.videoSha256,
    videoPath: entry.videoPath,
    title: entry.title,
    visibility: entry.visibility,
    publishMode: entry.publishMode,
    scheduleAt: entry.scheduleAt,
    status: entry.status,
    bvid: entry.bvid,
    runDir: entry.runDir,
    configPath: entry.configPath,
    queueId: entry.id,
    failedStage: entry.failedStage,
    mayHaveSiteSideEffect: entry.mayHaveSiteSideEffect,
    errorCode: entry.errorCode,
    error: entry.error,
    hint: entry.hint,
    previous: previousFromExisting(existing),
    createdAt: existing?.createdAt ?? entry.createdAt,
    updatedAt: nowIso,
  }
}

function replaceLedgerEntry(ledger: LedgerFile, entry: LedgerEntry): void {
  const index = ledger.entries.findIndex((item) => item.key === entry.key)
  if (index >= 0) ledger.entries[index] = entry
  else ledger.entries.push(entry)
}

/** 运行结束落盘前重读队列并只更新自己的条目，保留并发 queue add 新增的条目。 */
function latestQueueForEntry(entry: QueueEntry, pausedSource?: QueueFile): QueueFile {
  const latest = loadQueue()
  const index = latest.entries.findIndex((item) => item.id === entry.id)
  if (index >= 0) latest.entries[index] = entry
  else latest.entries.push(entry)
  if (pausedSource?.paused === true) {
    latest.paused = true
    latest.pauseReason = pausedSource.pauseReason
    latest.pausedAt = pausedSource.pausedAt
    latest.pausedByEntryId = pausedSource.pausedByEntryId
  }
  return latest
}

/** 批量入队。先校验全部输入，再统一写队列与账本，避免半批落盘。 */
export function addToQueue(inputs: readonly string[], options: AddQueueOptions = {}): AddQueueResult {
  if (inputs.length === 0) {
    throw configError('至少给一个投稿配置、成片视频或 publish-meta.json。')
  }
  const nowMs = options.now ?? Date.now()
  const nowIso = beijingNowIso(nowMs)
  const ledger = loadLedger()
  const queue = loadQueue()
  const seenKeys = new Set<string>()
  const prepared: Array<{ config: PublishConfig; videoSha256: string; configPath: string }> = []

  for (const input of inputs) {
    const configPath = resolveQueueConfigPath(input)
    const config = loadPublishConfig(configPath, nowMs)
    assertPublishPreflight(config)
    const videoPath = config.videos[0]
    if (videoPath === undefined) {
      throw configError(`投稿配置没有视频：${configPath}`)
    }
    const videoSha256 = sha256File(videoPath)
    const key = submissionKey(config.account, videoSha256)
    if (!options.force && seenKeys.has(key)) {
      throw new OpsdeckError('DUPLICATE_SUBMISSION', `同一批入队里有相同源视频：${videoPath}。确认重复入队时显式加 --force。`, 2, {
        failedStage: 'ledger',
        mayHaveSiteSideEffect: false,
        hint: '去掉重复项，或确认后加 --force。',
        details: { key },
      })
    }
    assertSubmissionNotDuplicate(
      { account: config.account, videoSha256, videoPath },
      { force: options.force === true },
    )
    seenKeys.add(key)
    prepared.push({ config, videoSha256, configPath })
  }

  const entries: QueueEntry[] = []
  const ledgerEntries: LedgerEntry[] = []
  for (const item of prepared) {
    const { config, videoSha256, configPath } = item
    const videoPath = config.videos[0] ?? ''
    const key = submissionKey(config.account, videoSha256)
    if (options.force === true) {
      const staleSameKey = queue.entries.find(
        (existingQueueEntry) =>
          existingQueueEntry.status === 'pending' &&
          existingQueueEntry.startedAt !== null &&
          submissionKey(existingQueueEntry.account, existingQueueEntry.videoSha256) === key,
      )
      if (staleSameKey !== undefined) {
        throw humanRequiredError(
          `同主键旧条目 ${staleSameKey.id} 上次执行未收尾（startedAt 非空仍 pending），不能用 --force 直接覆盖。`,
          {
            failedStage: 'queue',
            mayHaveSiteSideEffect: true,
            hint: '先到创作中心核对是否已生成作品，不要直接重入队；确认后人工处理旧条目并运行 queue resume。',
            details: { entryId: staleSameKey.id, startedAt: staleSameKey.startedAt },
          },
        )
      }
      // 显式 force 重入队时，把同主键未开始执行的 pending 旧条目标记为被替代，避免旧条先被消费。
      for (const existingQueueEntry of queue.entries) {
        if (
          existingQueueEntry.status === 'pending' &&
          existingQueueEntry.startedAt === null &&
          submissionKey(existingQueueEntry.account, existingQueueEntry.videoSha256) === key
        ) {
          existingQueueEntry.status = 'failed'
          existingQueueEntry.failedStage = 'queue'
          existingQueueEntry.errorCode = 'SUPERSEDED'
          existingQueueEntry.error = '被显式 --force 新入队条目替代，未执行。'
          existingQueueEntry.hint = '新入队条目会按队列顺序执行。'
          existingQueueEntry.updatedAt = nowIso
          existingQueueEntry.finishedAt = nowIso
        }
      }
    }
    const id = makeQueueEntryId(nowMs)
    const entry: QueueEntry = {
      id,
      configPath,
      account: config.account,
      platform: 'bilibili',
      videoPath,
      videoSha256,
      title: config.title,
      visibility: config.visibility,
      publishMode: config.publishMode,
      scheduleAt: config.scheduleAt,
      forced: options.force === true,
      status: 'pending',
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      finishedAt: null,
      bvid: null,
      runDir: null,
      failedStage: null,
      mayHaveSiteSideEffect: false,
      errorCode: null,
      error: null,
      hint: null,
    }
    queue.entries.push(entry)
    entries.push(entry)
    const existing = ledger.entries.find((ledgerEntry) => ledgerEntry.key === key)
    const ledgerEntry = toLedgerEntryFromQueue(entry, existing, nowIso)
    replaceLedgerEntry(ledger, ledgerEntry)
    ledgerEntries.push(ledgerEntry)
  }
  saveLedgerAndQueue(ledger, queue)
  return { entries, ledgerEntries }
}

function pausedQueueError(queue: QueueFile): OpsdeckError {
  return humanRequiredError(`投稿队列已暂停：${queue.pauseReason ?? '存在需要人工处理的条目'}`, {
    failedStage: 'queue',
    mayHaveSiteSideEffect: false,
    hint: '先处理暂停原因，再运行 opsdeck queue resume 恢复队列；队列暂停期间不会消费后续条目。',
    details: {
      queuePaused: true,
      pausedByEntryId: queue.pausedByEntryId,
      pauseReason: queue.pauseReason,
      pausedAt: queue.pausedAt,
    },
  })
}

/** 查看下一条待执行条目，不改变任何状态。 */
export function peekNextQueueEntry(): QueueEntry | null {
  const queue = loadQueue()
  if (queue.paused) throw pausedQueueError(queue)
  return queue.entries.find((entry) => entry.status === 'pending') ?? null
}

export interface QueueExecutorOutcome {
  record: PublishRecord | null
  error: unknown
}

export type QueueExecutor = (config: PublishConfig, entry: QueueEntry) => Promise<QueueExecutorOutcome>

/** 默认执行器：调用投稿流程，不重复写账本（队列层统一回写）。 */
export const defaultQueueExecutor: QueueExecutor = async (config) => {
  let record: PublishRecord | null = null
  try {
    const result = await runPublish(config, {
      skipLedger: true,
      onFinished: (finished) => {
        record = finished
      },
    })
    return { record: result, error: null }
  } catch (error) {
    return { record, error }
  }
}

export interface RunQueueOptions {
  dryRun?: boolean
  now?: number
  execute?: QueueExecutor
}

export type RunQueueResult =
  | { kind: 'empty'; entry: null; queue: QueueFile }
  | { kind: 'dry-run'; entry: QueueEntry; config: PublishConfig }
  | { kind: 'success'; entry: QueueEntry; record: PublishRecord }

export function queueLockPath(): string {
  return `${queuePath()}.lock`
}

interface QueueLockContent {
  pid: number
  startedAt: string
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readQueueLock(path: string): QueueLockContent | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<QueueLockContent>
    if (typeof parsed.pid !== 'number' || typeof parsed.startedAt !== 'string') return null
    return { pid: parsed.pid, startedAt: parsed.startedAt }
  } catch {
    return null
  }
}

function acquireQueueLock(startedAt: string): () => void {
  const lockPath = queueLockPath()
  mkdirSync(dirname(lockPath), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt }), { encoding: 'utf8', flag: 'wx' })
      let released = false
      return () => {
        if (released) return
        released = true
        try {
          unlinkSync(lockPath)
        } catch {
          // 锁已经不在，视为已释放。
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const existing = readQueueLock(lockPath)
      if (existing !== null && !isProcessAlive(existing.pid)) {
        try {
          unlinkSync(lockPath)
        } catch {
          // 别的进程可能同时清理；继续下一次尝试。
        }
        continue
      }
      throw humanRequiredError(
        `另一个队列执行正在进行${existing === null ? '' : `（PID ${existing.pid}，开始于 ${existing.startedAt}）`}；拒绝并发消费。`,
        {
          failedStage: 'queue',
          mayHaveSiteSideEffect: false,
          hint: '等待当前触发结束后再运行；不要并发执行 queue run。',
          details: { lockPath, lock: existing },
        },
      )
    }
  }
  throw humanRequiredError('队列锁竞争失败：请稍后重试。', {
    failedStage: 'queue',
    mayHaveSiteSideEffect: false,
    hint: '等待当前触发结束后再运行。',
    details: { lockPath },
  })
}

/** startedAt 已写但状态仍为 pending：上次执行没收尾，按可能已有站点副作用处理。 */
function pauseStalePendingEntry(queue: QueueFile, nowIso: string): OpsdeckError | null {
  const stale = queue.entries.find((entry) => entry.status === 'pending' && entry.startedAt !== null)
  if (stale === undefined) return null
  stale.status = 'human_required'
  stale.failedStage = 'queue'
  stale.mayHaveSiteSideEffect = true
  stale.errorCode = 'HUMAN_REQUIRED'
  stale.error = `上次队列执行未收尾：startedAt=${stale.startedAt ?? '空'} 但条目仍是 pending。`
  stale.hint = '先到创作中心核对是否已生成作品，不要直接重跑；确认后再 queue resume 或 queue add --force。'
  stale.finishedAt = nowIso
  stale.updatedAt = nowIso
  queue.paused = true
  queue.pauseReason = `条目 ${stale.id}（${stale.title}）上次执行未收尾，已暂停队列`
  queue.pausedAt = nowIso
  queue.pausedByEntryId = stale.id
  const ledger = loadLedger()
  replaceLedgerEntry(ledger, toLedgerEntryFromQueue(stale, ledger.entries.find((item) => item.key === submissionKey(stale.account, stale.videoSha256)), nowIso))
  saveLedgerAndQueue(ledger, latestQueueForEntry(stale, queue))
  return humanRequiredError(`队列条目 ${stale.id}（${stale.title}）上次执行未收尾，可能已产生站点副作用；队列已暂停。`, {
    failedStage: 'queue',
    mayHaveSiteSideEffect: true,
    hint: '先到创作中心核对是否已生成作品，不要直接重跑；人工确认后再运行 opsdeck queue resume。',
    details: { entryId: stale.id, entryTitle: stale.title, queuePaused: true, startedAt: stale.startedAt },
  })
}

/** 非交互单次触发：取最早 pending 条目执行一次。 */
export async function runQueueOnce(options: RunQueueOptions = {}): Promise<RunQueueResult> {
  const nowMs = options.now ?? Date.now()
  const nowIso = beijingNowIso(nowMs)

  if (options.dryRun === true) {
    const queue = loadQueue()
    if (queue.paused) throw pausedQueueError(queue)
    const lockPath = queueLockPath()
    if (existsSync(lockPath)) {
      const lock = readQueueLock(lockPath)
      if (lock === null || isProcessAlive(lock.pid)) {
        throw humanRequiredError(
          `另一个队列执行正在进行${lock === null ? '' : `（PID ${lock.pid}，开始于 ${lock.startedAt}）`}；dry-run 不干扰在途执行。`,
          {
            failedStage: 'queue',
            mayHaveSiteSideEffect: false,
            hint: '等待当前触发结束后再运行；不要并发执行 queue run。',
            details: { lockPath, lock, dryRun: true },
          },
        )
      }
    }
    const stale = queue.entries.find((item) => item.status === 'pending' && item.startedAt !== null)
    if (stale !== undefined) {
      throw humanRequiredError(`队列条目 ${stale.id}（${stale.title}）上次执行未收尾，可能已产生站点副作用；真实执行会暂停队列。`, {
        failedStage: 'queue',
        mayHaveSiteSideEffect: true,
        hint: '先到创作中心核对是否已生成作品，不要直接重跑；人工确认后再运行 queue run/queue resume。',
        details: { entryId: stale.id, entryTitle: stale.title, startedAt: stale.startedAt, dryRun: true },
      })
    }
    const entry = queue.entries.find((item) => item.status === 'pending')
    if (entry === undefined) return { kind: 'empty', entry: null, queue }
    assertSubmissionNotDuplicate(
      { account: entry.account, videoSha256: entry.videoSha256, videoPath: entry.videoPath },
      { force: entry.forced, ignoreQueueId: entry.id },
    )
    const config = loadPublishConfig(entry.configPath, nowMs)
    assertPublishPreflight(config)
    return { kind: 'dry-run', entry, config }
  }

  const releaseLock = acquireQueueLock(nowIso)
  try {
    const queue = loadQueue()
    if (queue.paused) throw pausedQueueError(queue)
    const staleError = pauseStalePendingEntry(queue, nowIso)
    if (staleError !== null) throw staleError
    const entry = queue.entries.find((item) => item.status === 'pending')
    if (entry === undefined) return { kind: 'empty', entry: null, queue }

    entry.startedAt = nowIso
    entry.updatedAt = nowIso
    saveQueue(latestQueueForEntry(entry))

    let config: PublishConfig | null = null
    let outcome: QueueExecutorOutcome
    const execute = options.execute ?? defaultQueueExecutor
    try {
      assertSubmissionNotDuplicate(
        { account: entry.account, videoSha256: entry.videoSha256, videoPath: entry.videoPath },
        { force: entry.forced, ignoreQueueId: entry.id },
      )
      config = loadPublishConfig(entry.configPath, nowMs)
      const currentVideoPath = config.videos[0] ?? ''
      const currentSha = sha256File(currentVideoPath)
      if (resolve(currentVideoPath) !== resolve(entry.videoPath) || currentSha !== entry.videoSha256) {
        throw humanRequiredError('投稿配置的源视频已变化，与入队时的账本主键不一致。', {
          failedStage: 'queue',
          mayHaveSiteSideEffect: false,
          hint: '重新运行 opsdeck prepare 并用 opsdeck queue add --force 重新入队；不要沿用旧条目。',
        })
      }
      outcome = await execute(config, entry)
    } catch (error) {
      outcome = { record: null, error }
    }

    const record = outcome.record
    if (outcome.error === null && record !== null && record.ok) {
      const finishedIso = beijingNowIso(options.now ?? Date.now())
      entry.status = config?.publishMode === 'schedule' ? 'scheduled' : 'published'
      entry.bvid = record.bvid
      entry.runDir = record.runDir
      entry.finishedAt = finishedIso
      entry.updatedAt = finishedIso
      entry.failedStage = null
      entry.mayHaveSiteSideEffect = record.mayHaveSiteSideEffect
      entry.errorCode = null
      entry.error = null
      entry.hint = null
      const ledger = loadLedger()
      const ledgerEntry = toLedgerEntryFromQueue(
        entry,
        ledger.entries.find((item) => item.key === submissionKey(entry.account, entry.videoSha256)),
        finishedIso,
      )
      replaceLedgerEntry(ledger, ledgerEntry)
      saveLedgerAndQueue(ledger, latestQueueForEntry(entry))
      return { kind: 'success', entry, record }
    }

    const failure =
      outcome.error ??
      (record === null
        ? new OpsdeckError('QUEUE_RUN_FAILED', '队列条目没有返回运行记录。', 1)
        : new OpsdeckError('QUEUE_RUN_FAILED', record.error ?? '投稿流程返回失败。', 1))
    const exitCode = isOpsdeckError(failure) ? failure.exitCode : 1
    const diagnostic = isOpsdeckError(failure) ? buildDiagnostic(failure) : null
    const failedStage = record?.failedStage ?? diagnostic?.failedStage ?? 'queue'
    const mayHaveSiteSideEffect = record?.mayHaveSiteSideEffect ?? diagnostic?.mayHaveSiteSideEffect ?? false
    const errorCode = diagnostic?.code ?? 'UNEXPECTED'
    const reason = failure instanceof Error ? failure.message : String(failure)
    const hint = diagnostic?.hint ?? null
    const finishedIso = beijingNowIso(options.now ?? Date.now())

    entry.status = exitCode === 2 ? 'human_required' : 'failed'
    entry.finishedAt = finishedIso
    entry.updatedAt = finishedIso
    entry.failedStage = failedStage
    entry.mayHaveSiteSideEffect = mayHaveSiteSideEffect
    entry.errorCode = errorCode
    entry.error = reason
    entry.hint = hint
    if (exitCode === 2) {
      queue.paused = true
      queue.pauseReason = `条目 ${entry.id}（${entry.title}）需要人工：${reason}`
      queue.pausedAt = finishedIso
      queue.pausedByEntryId = entry.id
    }
    const ledger = loadLedger()
    const ledgerEntry = toLedgerEntryFromQueue(
      entry,
      ledger.entries.find((item) => item.key === submissionKey(entry.account, entry.videoSha256)),
      finishedIso,
    )
    replaceLedgerEntry(ledger, ledgerEntry)
    saveLedgerAndQueue(ledger, latestQueueForEntry(entry, exitCode === 2 ? queue : undefined))

    if (exitCode === 2) {
      throw humanRequiredError(`队列条目 ${entry.id}（${entry.title}）需要人工，已暂停队列：${reason}`, {
        failedStage,
        mayHaveSiteSideEffect,
        hint: `${hint ?? '按原因人工处理后再恢复队列。'} 处理后运行 opsdeck queue resume；本次未消费后续条目。`,
        details: {
          entryId: entry.id,
          entryTitle: entry.title,
          queuePaused: true,
          originalCode: errorCode,
          configPath: entry.configPath,
        },
      })
    }
    throw withErrorContext(failure, {
      failedStage,
      mayHaveSiteSideEffect,
      ...(hint === null ? {} : { hint }),
      details: { entryId: entry.id, entryTitle: entry.title },
    })
  } finally {
    releaseLock()
  }
}

export interface ResumeQueueResult {
  wasPaused: boolean
  queue: QueueFile
}

/** 人工处理完告警后恢复队列。不自动重试 human_required 条目。 */
export function resumeQueue(): ResumeQueueResult {
  const queue = loadQueue()
  const wasPaused = queue.paused
  queue.paused = false
  queue.pauseReason = null
  queue.pausedAt = null
  queue.pausedByEntryId = null
  saveQueue(queue)
  return { wasPaused, queue }
}

/** 供 CLI 输出用：重新读队列。 */
export function listQueue(): QueueFile {
  return loadQueue()
}

/** 账本查看：按输入路径定位主键并检查是否被拦截。 */
export function checkLedgerForInput(input: string, options: { force?: boolean } = {}): {
  key: string
  entry: LedgerEntry | null
  blocked: boolean
  reason: string | null
} {
  const resolved = resolve(input.replace(/^~\//, `${process.env['HOME'] ?? ''}/`))
  const configPath = resolveQueueConfigPath(resolved)
  const identity = loadPublishConfigIdentity(configPath)
  const videoPath = identity.videoPath
  if (!existsSync(videoPath)) {
    throw configError(`账本检查找不到视频文件：${videoPath || input}`)
  }
  const videoSha256 = sha256File(videoPath)
  const key = submissionKey(identity.account, videoSha256)
  const ledger = loadLedger()
  const entry = ledger.entries.find((item) => item.key === key) ?? null
  const blocked = entry !== null && options.force !== true && isBlockingLedgerEntry(entry)
  return { key, entry, blocked, reason: blocked && entry !== null ? `已登记为 ${entry.status}` : null }
}

export { upsertLedgerEntry }
