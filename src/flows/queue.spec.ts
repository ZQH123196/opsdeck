import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { humanRequiredError, OpsdeckError } from '../errors.js'
import { loadLedger, loadQueue, saveQueue } from '../state/ledger.js'
import {
  addToQueue,
  checkLedgerForInput,
  peekNextQueueEntry,
  queueLockPath,
  resumeQueue,
  runQueueOnce,
  type QueueExecutor,
  upsertLedgerEntry,
} from './queue.js'
import type { PublishRecord } from './publish.js'

let home = ''
let work = ''
const originalHome = process.env.OPSDECK_HOME

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'opsdeck-queue-home-'))
  work = mkdtempSync(join(tmpdir(), 'opsdeck-queue-work-'))
  process.env.OPSDECK_HOME = home
})

afterEach(() => {
  if (originalHome === undefined) delete process.env.OPSDECK_HOME
  else process.env.OPSDECK_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
})

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function ensureCover(): string {
  const dir = join(work, 'image-gen', '书名')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'cover_zh-Hans_titled.png')
  writeFileSync(path, pngHeader(1920, 1080))
  return path
}

function makeItem(name: string, options: { title?: string; mode?: 'now' | 'schedule'; cover?: string; account?: string } = {}): {
  configPath: string
  videoPath: string
} {
  const videoPath = join(work, `${name}.mp4`)
  writeFileSync(videoPath, `video-${name}`)
  const configPath = join(work, `${name}.publish.toml`)
  const cover = options.cover ?? ensureCover()
  const atLine = options.mode === 'schedule' ? 'at = "2027-01-02 12:00"' : ''
  const text = [
    ...(options.account === undefined ? [] : ['[account]', `id = ${JSON.stringify(options.account)}`, '']),
    '[files]',
    `videos = [${JSON.stringify(videoPath)}]`,
    `cover = ${JSON.stringify(cover)}`,
    '',
    '[form]',
    `title = ${JSON.stringify(options.title ?? `测试稿件 ${name}`)}`,
    'partition = "知识"',
    'declaration = "含AI生成内容"',
    'tags = ["成长"]',
    'description = "测试简介"',
    '',
    '[publish]',
    'visibility = "self"',
    `mode = ${JSON.stringify(options.mode ?? 'now')}`,
    atLine,
  ].join('\n')
  writeFileSync(configPath, text)
  return { configPath, videoPath }
}

function makeRecord(bvid = 'BV1xx411c7mD', ok = true): PublishRecord {
  return {
    kind: 'publish',
    startedAt: '2026-12-29T01:00:00+08:00',
    finishedAt: '2026-12-29T01:00:10+08:00',
    seconds: 10,
    ok,
    config: {},
    failedStage: null,
    mayHaveSiteSideEffect: true,
    coverVerification: null,
    steps: [],
    upload: null,
    fillSeconds: 0,
    stateBeforeSubmit: null,
    submitCapture: null,
    submitResult: null,
    postCheck: null,
    bvid,
    runDir: '/tmp/opsdeck-run',
  }
}

const NOW = Date.UTC(2026, 11, 29, 2, 0, 0)

describe('队列入队与防重账本', () => {
  it('批量入队两部成片，登记 pending 主键；重复入队默认拒绝，--force 才放行', () => {
    const a = makeItem('a')
    const b = makeItem('b')
    const added = addToQueue([a.videoPath, b.configPath], { now: NOW })
    expect(added.entries.map((entry) => entry.status)).toEqual(['pending', 'pending'])
    expect(loadQueue().entries).toHaveLength(2)
    const ledger = loadLedger()
    expect(ledger.entries).toHaveLength(2)
    expect(ledger.entries[0]?.key).toMatch(/^bilibili:main:[0-9a-f]{64}$/)
    expect(ledger.entries[0]?.queueId).toBe(added.entries[0]?.id)

    expect(() => addToQueue([a.configPath], { now: NOW })).toThrow(/已登记为 pending/)
    expect(() => addToQueue([a.configPath], { now: NOW })).toThrow(OpsdeckError)
    const forced = addToQueue([a.configPath], { now: NOW, force: true })
    expect(forced.entries).toHaveLength(1)
    expect(loadQueue().entries).toHaveLength(3)

    const check = checkLedgerForInput(a.configPath)
    expect(check.blocked).toBe(true)
    expect(check.entry?.status).toBe('pending')
    expect(checkLedgerForInput(a.configPath, { force: true }).blocked).toBe(false)
  })

  it('防重按源视频主键，不按配置路径或标题区分', () => {
    const item = makeItem('same-key')
    addToQueue([item.configPath], { now: NOW })
    const anotherConfig = join(work, 'another-title.toml')
    writeFileSync(
      anotherConfig,
      [
        '[files]',
        `videos = [${JSON.stringify(item.videoPath)}]`,
        `cover = ${JSON.stringify(ensureCover())}`,
        '[form]',
        'title = "另一个标题 第1章"',
        'partition = "知识"',
        'declaration = "含AI生成内容"',
        'tags = ["成长"]',
        'description = "测试简介"',
        '[publish]',
        'visibility = "self"',
        'mode = "now"',
      ].join('\n'),
    )
    expect(() => addToQueue([anotherConfig], { now: NOW })).toThrow(/已登记为 pending/)
  })

  it('入队前拦截非法封面与公开文字', () => {
    const badCover = join(work, 'final-video', 'book', 'cover_zh-Hans.png')
    mkdirSync(join(work, 'final-video', 'book'), { recursive: true })
    writeFileSync(badCover, pngHeader(1920, 1080))
    const first = makeItem('cover-bad', { cover: badCover })
    expect(() => addToQueue([first.configPath], { now: NOW })).toThrow(/封面核验未通过/)
    expect(loadQueue().entries).toHaveLength(0)
    const identity = makeItem('identity', { title: '本账号的测试稿' })
    expect(() => addToQueue([identity.configPath], { now: NOW })).toThrow(/账号/)
    expect(loadQueue().entries).toHaveLength(0)
  })
})

describe('队列单次触发', () => {
  it('成功条目回写 published/scheduled、BV 号、运行记录与账本', async () => {
    const a = makeItem('a')
    const b = makeItem('b', { mode: 'schedule' })
    addToQueue([a.configPath, b.configPath], { now: NOW })
    const executor: QueueExecutor = async (config) => ({
      record: makeRecord(config.publishMode === 'schedule' ? 'BV1yy411c7mE' : 'BV1xx411c7mD'),
      error: null,
    })
    const first = await runQueueOnce({ execute: executor, now: NOW + 1_000 })
    expect(first.kind).toBe('success')
    const ledger = loadLedger()
    expect(ledger.entries[0]?.status).toBe('published')
    expect(ledger.entries[0]?.bvid).toBe('BV1xx411c7mD')
    expect(ledger.entries[0]?.runDir).toBe('/tmp/opsdeck-run')
    const queueAfterFirst = loadQueue()
    expect(queueAfterFirst.entries[0]?.status).toBe('published')
    expect(queueAfterFirst.entries[1]?.status).toBe('pending')

    const second = await runQueueOnce({ execute: executor, now: NOW + 2_000 })
    expect(second.kind).toBe('success')
    expect(loadQueue().entries[1]?.status).toBe('scheduled')
    expect(loadLedger().entries[1]?.status).toBe('scheduled')
  })

  it('退出码 2 自动暂停当前条目并暂停队列，不消费后续条目', async () => {
    const a = makeItem('a')
    const b = makeItem('b')
    const c = makeItem('c')
    addToQueue([a.configPath, b.configPath, c.configPath], { now: NOW })
    // 先成功执行第一条
    await runQueueOnce({
      execute: async () => ({ record: makeRecord('BV1aa411c7mD'), error: null }),
      now: NOW + 1_000,
    })
    expect(peekNextQueueEntry()?.title).toBe('测试稿件 b')

    const failExecutor: QueueExecutor = async () => ({
      record: null,
      error: humanRequiredError('站点要求验证码', {
        failedStage: 'submit',
        mayHaveSiteSideEffect: true,
        hint: '人工处理验证码',
      }),
    })
    let caught: unknown
    try {
      await runQueueOnce({ execute: failExecutor, now: NOW + 2_000 })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ exitCode: 2, failedStage: 'submit', mayHaveSiteSideEffect: true })
    const queue = loadQueue()
    expect(queue.paused).toBe(true)
    expect(queue.pausedByEntryId).toBe(queue.entries[1]?.id)
    expect(queue.entries[1]?.status).toBe('human_required')
    expect(queue.entries[2]?.status).toBe('pending')
    expect(loadLedger().entries[1]?.status).toBe('human_required')

    await expect(
      runQueueOnce({ execute: failExecutor, now: NOW + 3_000 }),
    ).rejects.toMatchObject({ exitCode: 2, failedStage: 'queue' })

    const resumed = resumeQueue()
    expect(resumed.wasPaused).toBe(true)
    const third = await runQueueOnce({
      execute: async () => ({ record: makeRecord('BV1cc411c7mG'), error: null }),
      now: NOW + 4_000,
    })
    expect(third.kind).toBe('success')
    expect(loadQueue().entries[2]?.status).toBe('published')
    expect(loadQueue().entries[1]?.status).toBe('human_required')
  })

  it('dry-run 只校验下一条，不入账、不改变状态', async () => {
    const item = makeItem('dry')
    addToQueue([item.configPath], { now: NOW })
    const result = await runQueueOnce({ dryRun: true, now: NOW + 1_000 })
    expect(result.kind).toBe('dry-run')
    const queue = loadQueue()
    expect(queue.entries[0]?.status).toBe('pending')
    expect(queue.entries[0]?.startedAt).toBeNull()
  })
})


describe('队列防重、并发锁与未收尾', () => {
  it('入队后账本被直接投稿改成 published，queue run 不再执行并暂停队列', async () => {
    const item = makeItem('already-published')
    addToQueue([item.configPath], { now: NOW })
    const entry = loadLedger().entries[0]
    expect(entry).toBeDefined()
    upsertLedgerEntry({
      account: 'main',
      videoSha256: entry?.videoSha256 ?? '',
      videoPath: item.videoPath,
      title: '测试稿件 already-published',
      visibility: 'self',
      publishMode: 'now',
      scheduleAt: null,
      status: 'published',
      bvid: 'BVdirectPublished',
      runDir: '/tmp/direct-run',
      configPath: item.configPath,
      failedStage: null,
      mayHaveSiteSideEffect: true,
      errorCode: null,
      error: null,
      hint: null,
    })
    let called = false
    let caught: unknown
    try {
      await runQueueOnce({
        execute: async () => {
          called = true
          return { record: makeRecord('BVshouldNotRun'), error: null }
        },
        now: NOW + 1_000,
      })
    } catch (error) {
      caught = error
    }
    expect(called).toBe(false)
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ exitCode: 2, failedStage: 'ledger', mayHaveSiteSideEffect: false })
    const queue = loadQueue()
    expect(queue.paused).toBe(true)
    expect(queue.entries[0]?.status).toBe('human_required')
    expect(loadLedger().entries[0]?.status).toBe('human_required')
    expect(loadLedger().entries[0]?.previous?.bvid).toBe('BVdirectPublished')
  })

  it('dry-run 也复查防重账本，命中退 2 且不改状态', async () => {
    const item = makeItem('dry-duplicate')
    addToQueue([item.configPath], { now: NOW })
    const entry = loadLedger().entries[0]
    upsertLedgerEntry({
      account: 'main',
      videoSha256: entry?.videoSha256 ?? '',
      videoPath: item.videoPath,
      title: '测试稿件 dry-duplicate',
      visibility: 'self',
      publishMode: 'now',
      scheduleAt: null,
      status: 'published',
      bvid: 'BVdryPublished',
      runDir: '/tmp/dry-run',
      configPath: item.configPath,
      failedStage: null,
      mayHaveSiteSideEffect: true,
      errorCode: null,
      error: null,
      hint: null,
    })
    await expect(runQueueOnce({ dryRun: true, now: NOW + 1_000 })).rejects.toMatchObject({
      code: 'DUPLICATE_SUBMISSION',
      exitCode: 2,
    })
    expect(loadQueue().entries[0]?.status).toBe('pending')
    expect(loadQueue().paused).toBe(false)
  })

  it('startedAt 非空但仍是 pending 视为上次未收尾，退 2 暂停且不执行', async () => {
    const item = makeItem('stale')
    addToQueue([item.configPath], { now: NOW })
    const queue = loadQueue()
    if (queue.entries[0] !== undefined) queue.entries[0].startedAt = '2026-12-29T01:00:00+08:00'
    saveQueue(queue)
    let called = false
    await expect(
      runQueueOnce({
        execute: async () => {
          called = true
          return { record: makeRecord('BVstaleShouldNotRun'), error: null }
        },
        now: NOW + 1_000,
      }),
    ).rejects.toMatchObject({ exitCode: 2, failedStage: 'queue', mayHaveSiteSideEffect: true })
    expect(called).toBe(false)
    const after = loadQueue()
    expect(after.paused).toBe(true)
    expect(after.entries[0]?.status).toBe('human_required')
    expect(after.entries[0]?.mayHaveSiteSideEffect).toBe(true)
    expect(loadLedger().entries[0]?.mayHaveSiteSideEffect).toBe(true)
  })

  it('并发锁存在时拒绝执行', async () => {
    const item = makeItem('locked')
    addToQueue([item.configPath], { now: NOW })
    writeFileSync(queueLockPath(), JSON.stringify({ pid: process.pid, startedAt: '2026-12-29T01:00:00+08:00' }))
    let called = false
    await expect(
      runQueueOnce({
        execute: async () => {
          called = true
          return { record: makeRecord('BVlockedShouldNotRun'), error: null }
        },
        now: NOW + 1_000,
      }),
    ).rejects.toMatchObject({ code: 'HUMAN_REQUIRED', exitCode: 2, failedStage: 'queue' })
    expect(called).toBe(false)
    expect(loadQueue().entries[0]?.status).toBe('pending')
    expect(JSON.parse(readFileSync(queueLockPath(), 'utf8')).pid).toBe(process.pid)
  })

  it('force 重入队保留账本 previous 并替代同主键旧 pending', () => {
    const item = makeItem('force-history')
    addToQueue([item.configPath], { now: NOW })
    const existing = loadLedger().entries[0]
    expect(existing).toBeDefined()
    upsertLedgerEntry({
      account: 'main',
      videoSha256: existing?.videoSha256 ?? '',
      videoPath: item.videoPath,
      title: '测试稿件 force-history',
      visibility: 'self',
      publishMode: 'now',
      scheduleAt: null,
      status: 'published',
      bvid: 'BVoldHistory',
      runDir: '/tmp/old-history-run',
      configPath: item.configPath,
      failedStage: null,
      mayHaveSiteSideEffect: true,
      errorCode: null,
      error: null,
      hint: null,
    })
    const forced = addToQueue([item.configPath], { now: NOW + 1_000, force: true })
    expect(forced.entries[0]?.forced).toBe(true)
    expect(loadQueue().entries[0]?.status).toBe('failed')
    expect(loadQueue().entries[0]?.errorCode).toBe('SUPERSEDED')
    const ledgerEntry = loadLedger().entries[0]
    expect(ledgerEntry?.status).toBe('pending')
    expect(ledgerEntry?.previous).toMatchObject({
      status: 'published',
      bvid: 'BVoldHistory',
      runDir: '/tmp/old-history-run',
    })
  })

  it('执行期间并发 queue add 的新条目不会被收尾保存覆盖', async () => {
    const a = makeItem('concurrent-a')
    const b = makeItem('concurrent-b')
    addToQueue([a.configPath], { now: NOW })
    const result = await runQueueOnce({
      execute: async () => {
        addToQueue([b.configPath], { now: NOW + 500 })
        return { record: makeRecord('BVconcurrentA'), error: null }
      },
      now: NOW + 1_000,
    })
    expect(result.kind).toBe('success')
    const queue = loadQueue()
    expect(queue.entries.map((entry) => entry.status)).toEqual(['published', 'pending'])
    expect(queue.entries[1]?.title).toBe('测试稿件 concurrent-b')
    const ledger = loadLedger()
    expect(ledger.entries.map((entry) => entry.status)).toEqual(['published', 'pending'])
  })

  it('force 入队遇到上次未收尾的同主键 pending 时拒绝，不冒充未执行', () => {
    const item = makeItem('force-stale')
    addToQueue([item.configPath], { now: NOW })
    const queue = loadQueue()
    if (queue.entries[0] !== undefined) queue.entries[0].startedAt = '2026-12-29T01:00:00+08:00'
    saveQueue(queue)
    expect(() => addToQueue([item.configPath], { now: NOW + 1_000, force: true })).toThrow(
      /未收尾.*不能.*--force|--force.*覆盖/,
    )
    const after = loadQueue()
    expect(after.entries[0]?.status).toBe('pending')
    expect(after.entries[0]?.errorCode).toBeNull()
    expect(after.entries).toHaveLength(1)
  })

  it('dry-run 遇到活锁时按并发冲突退 2，不误报未收尾', async () => {
    const item = makeItem('dry-locked')
    addToQueue([item.configPath], { now: NOW })
    writeFileSync(queueLockPath(), JSON.stringify({ pid: process.pid, startedAt: '2026-12-29T01:00:00+08:00' }))
    await expect(runQueueOnce({ dryRun: true, now: NOW + 1_000 })).rejects.toMatchObject({
      exitCode: 2,
      failedStage: 'queue',
      mayHaveSiteSideEffect: false,
    })
    const after = loadQueue()
    expect(after.paused).toBe(false)
    expect(after.entries[0]?.status).toBe('pending')
  })

  it('dry-run 遇到上次未收尾条目也会退 2 且不修改状态', async () => {
    const item = makeItem('dry-stale')
    addToQueue([item.configPath], { now: NOW })
    const queue = loadQueue()
    if (queue.entries[0] !== undefined) queue.entries[0].startedAt = '2026-12-29T01:00:00+08:00'
    saveQueue(queue)
    await expect(runQueueOnce({ dryRun: true, now: NOW + 1_000 })).rejects.toMatchObject({
      exitCode: 2,
      failedStage: 'queue',
      mayHaveSiteSideEffect: true,
    })
    const after = loadQueue()
    expect(after.paused).toBe(false)
    expect(after.entries[0]?.status).toBe('pending')
  })

  it('ledger check 从成片/publish-meta 同目录 publish.toml 读取账号', () => {
    const item = makeItem('alt-account', { account: 'alt' })
    addToQueue([item.configPath], { now: NOW })
    const check = checkLedgerForInput(item.videoPath)
    expect(check.key).toMatch(/^bilibili:alt:[0-9a-f]{64}$/)
    expect(check.blocked).toBe(true)
    expect(check.entry?.key).toBe(check.key)

    const metaPath = join(work, 'alt-account.publish-meta.json')
    writeFileSync(
      metaPath,
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-28T12:00:00+08:00',
        bookName: '书名',
        targetLang: 'zh-Hans',
        productLine: 'tts-single',
        videoFile: 'alt-account.mp4',
        chapterRange: [1, 25],
        tier: 'S',
        voiceGender: '男声',
        titleLead: '书名',
        episodeHook: '钩子',
        title: '测试稿件 alt-account',
        description: '测试简介',
        tags: ['成长'],
        coreTags: ['成长'],
        categoryTags: ['知识'],
      }),
    )
    const metaCheck = checkLedgerForInput(metaPath)
    expect(metaCheck.key).toBe(check.key)
    expect(metaCheck.blocked).toBe(true)
  })
})
