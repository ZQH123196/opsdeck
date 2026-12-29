/**
 * 投稿防重账本与本地队列的持久化基础。
 *
 * 账本主键：平台 + 账号 + 源视频文件 sha256。
 * 已投稿、已排期、排队中或需要人工的同一视频默认拒绝重复投稿，除非显式 force。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { stateRoot } from '../config/paths.js'
import { OpsdeckError } from '../errors.js'
import { beijingNowIso } from '../util/time.js'

export const DEFAULT_PLATFORM = 'bilibili'
export const LEDGER_SCHEMA_VERSION = 1
export const QUEUE_SCHEMA_VERSION = 1

export type SubmissionStatus = 'pending' | 'scheduled' | 'published' | 'human_required' | 'failed'

const nullableString = z.string().nullable()

export const LedgerEntrySchema = z.object({
  key: z.string().min(1),
  platform: z.literal(DEFAULT_PLATFORM),
  account: z.string().min(1),
  videoSha256: z.string().regex(/^[0-9a-f]{64}$/),
  videoPath: z.string().min(1),
  title: z.string(),
  visibility: z.enum(['public', 'self']),
  publishMode: z.enum(['now', 'schedule']),
  scheduleAt: z.number().int().nullable(),
  status: z.enum(['pending', 'scheduled', 'published', 'human_required', 'failed']),
  bvid: nullableString,
  runDir: nullableString,
  configPath: nullableString,
  queueId: nullableString,
  failedStage: nullableString,
  mayHaveSiteSideEffect: z.boolean(),
  errorCode: nullableString,
  error: nullableString,
  hint: nullableString,
  previous: z
    .object({
      status: z.enum(['pending', 'scheduled', 'published', 'human_required', 'failed']),
      bvid: nullableString,
      runDir: nullableString,
      updatedAt: z.string(),
    })
    .nullable()
    .default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>

export const LedgerFileSchema = z.object({
  schemaVersion: z.literal(LEDGER_SCHEMA_VERSION),
  entries: z.array(LedgerEntrySchema),
})
export type LedgerFile = z.infer<typeof LedgerFileSchema>

export const QueueEntrySchema = z.object({
  id: z.string().min(1),
  configPath: z.string().min(1),
  account: z.string().min(1),
  platform: z.literal(DEFAULT_PLATFORM),
  videoPath: z.string().min(1),
  videoSha256: z.string().regex(/^[0-9a-f]{64}$/),
  title: z.string(),
  visibility: z.enum(['public', 'self']),
  publishMode: z.enum(['now', 'schedule']),
  scheduleAt: z.number().int().nullable(),
  forced: z.boolean().default(false),
  status: z.enum(['pending', 'scheduled', 'published', 'human_required', 'failed']),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: nullableString,
  finishedAt: nullableString,
  bvid: nullableString,
  runDir: nullableString,
  failedStage: nullableString,
  mayHaveSiteSideEffect: z.boolean(),
  errorCode: nullableString,
  error: nullableString,
  hint: nullableString,
})
export type QueueEntry = z.infer<typeof QueueEntrySchema>

export const QueueFileSchema = z.object({
  schemaVersion: z.literal(QUEUE_SCHEMA_VERSION),
  paused: z.boolean(),
  pauseReason: nullableString,
  pausedAt: nullableString,
  pausedByEntryId: nullableString,
  entries: z.array(QueueEntrySchema),
})
export type QueueFile = z.infer<typeof QueueFileSchema>

export function ledgerPath(): string {
  return join(stateRoot(), 'ledger.json')
}

export function queuePath(): string {
  return join(stateRoot(), 'queue.json')
}

function readJsonFile<T>(path: string, schema: z.ZodType<T>, label: string): T | null {
  if (!existsSync(path)) return null
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new OpsdeckError('READ_FAILED', `${label} 不是合法 JSON：${path}\n${error instanceof Error ? error.message : String(error)}`, 1, {
      failedStage: 'ledger',
      mayHaveSiteSideEffect: false,
    })
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(根)'}：${issue.message}`).join('; ')
    throw new OpsdeckError('READ_FAILED', `${label} 结构不合法：${path}（${issues}）`, 1, {
      failedStage: 'ledger',
      mayHaveSiteSideEffect: false,
    })
  }
  return parsed.data
}

function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

export function loadLedger(): LedgerFile {
  return readJsonFile(ledgerPath(), LedgerFileSchema, '投稿防重账本') ?? {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    entries: [],
  }
}

export function saveLedger(file: LedgerFile): void {
  const parsed = LedgerFileSchema.parse(file)
  atomicWriteJson(ledgerPath(), parsed)
}

export function loadQueue(): QueueFile {
  return readJsonFile(queuePath(), QueueFileSchema, '投稿队列') ?? {
    schemaVersion: QUEUE_SCHEMA_VERSION,
    paused: false,
    pauseReason: null,
    pausedAt: null,
    pausedByEntryId: null,
    entries: [],
  }
}

export function saveQueue(file: QueueFile): void {
  const parsed = QueueFileSchema.parse(file)
  atomicWriteJson(queuePath(), parsed)
}

export function submissionKey(account: string, videoSha256: string, platform: typeof DEFAULT_PLATFORM = DEFAULT_PLATFORM): string {
  return `${platform}:${account}:${videoSha256}`
}

/** 会阻止重复投稿的账本状态。failed 只有在可能已有站点副作用时才拦。 */
export function isBlockingLedgerEntry(entry: LedgerEntry): boolean {
  if (entry.status === 'pending' || entry.status === 'scheduled' || entry.status === 'published' || entry.status === 'human_required') {
    return true
  }
  return entry.status === 'failed' && entry.mayHaveSiteSideEffect
}

export interface DuplicateCheckOptions {
  force?: boolean
  /** 队列执行自己已登记的 pending 条目时，不把这一条当成重复。 */
  ignoreQueueId?: string | null
}

export function findBlockingLedgerEntry(
  ledger: LedgerFile,
  key: string,
  options: DuplicateCheckOptions = {},
): LedgerEntry | null {
  if (options.force === true) return null
  const found = ledger.entries.find((entry) => entry.key === key)
  if (found === undefined) return null
  if (!isBlockingLedgerEntry(found)) return null
  if (options.ignoreQueueId !== undefined && options.ignoreQueueId !== null && found.queueId === options.ignoreQueueId) {
    return null
  }
  return found
}

export function assertSubmissionNotDuplicate(
  input: { account: string; videoSha256: string; videoPath: string },
  options: DuplicateCheckOptions = {},
): void {
  const key = submissionKey(input.account, input.videoSha256)
  const found = findBlockingLedgerEntry(loadLedger(), key, options)
  if (found === null) return
  const where = found.bvid === null ? '' : `，作品 ${found.bvid}`
  const queue = found.queueId === null ? '' : `，队列条目 ${found.queueId}`
  throw new OpsdeckError(
    'DUPLICATE_SUBMISSION',
    `视频已登记为 ${found.status}${where}${queue}：${input.videoPath}。默认拒绝重复投稿；确认重投时显式加 --force。`,
    2,
    {
      failedStage: 'ledger',
      mayHaveSiteSideEffect: false,
      hint: '先核对账本；确认需要重投时显式加 --force。',
      details: {
        key,
        existingStatus: found.status,
        existingBvid: found.bvid,
        existingRunDir: found.runDir,
        existingUpdatedAt: found.updatedAt,
      },
    },
  )
}

export interface LedgerUpsertInput {
  account: string
  videoSha256: string
  videoPath: string
  title: string
  visibility: 'public' | 'self'
  publishMode: 'now' | 'schedule'
  scheduleAt: number | null
  status: SubmissionStatus
  bvid?: string | null
  runDir?: string | null
  configPath?: string | null
  queueId?: string | null
  failedStage?: string | null
  mayHaveSiteSideEffect?: boolean
  errorCode?: string | null
  error?: string | null
  hint?: string | null
  now?: string
}

/** 按主键写入或更新账本条目，保留 createdAt。 */
export function upsertLedgerEntry(input: LedgerUpsertInput): LedgerEntry {
  const ledger = loadLedger()
  const key = submissionKey(input.account, input.videoSha256)
  const now = input.now ?? beijingNowIso()
  const existingIndex = ledger.entries.findIndex((entry) => entry.key === key)
  const existing = existingIndex >= 0 ? ledger.entries[existingIndex] : undefined
  const previous =
    existing === undefined
      ? null
      : existing.status === 'pending' && existing.previous !== null
        ? existing.previous
        : { status: existing.status, bvid: existing.bvid, runDir: existing.runDir, updatedAt: existing.updatedAt }
  const entry: LedgerEntry = {
    key,
    platform: DEFAULT_PLATFORM,
    account: input.account,
    videoSha256: input.videoSha256,
    videoPath: input.videoPath,
    title: input.title,
    visibility: input.visibility,
    publishMode: input.publishMode,
    scheduleAt: input.scheduleAt,
    status: input.status,
    bvid: input.bvid ?? null,
    runDir: input.runDir ?? null,
    configPath: input.configPath ?? null,
    queueId: input.queueId ?? null,
    failedStage: input.failedStage ?? null,
    mayHaveSiteSideEffect: input.mayHaveSiteSideEffect ?? false,
    errorCode: input.errorCode ?? null,
    error: input.error ?? null,
    hint: input.hint ?? null,
    previous,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  if (existingIndex >= 0) {
    ledger.entries[existingIndex] = entry
  } else {
    ledger.entries.push(entry)
  }
  saveLedger(ledger)
  return entry
}

/** 供队列批量入队使用：一次校验后统一写账本与队列，避免只写一半。 */
export function saveLedgerAndQueue(ledger: LedgerFile, queue: QueueFile): void {
  saveQueue(queue)
  saveLedger(ledger)
}
