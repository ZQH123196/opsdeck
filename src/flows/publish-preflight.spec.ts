import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loadPublishConfig } from '../config/publish-config.js'
import { sha256File } from '../state/control-file.js'
import { upsertLedgerEntry } from '../state/ledger.js'

vi.mock('../console/chrome.js', () => ({
  ensureChrome: async () => {
    throw new Error('前置拦截失败时不应启动 Chrome')
  },
  readChromeVersion: async () => null,
}))
vi.mock('./login.js', () => ({
  requireLogin: async () => {
    throw new Error('前置拦截失败时不应探测登录')
  },
}))

import { runPublish } from './publish.js'

let home = ''
let work = ''
const originalHome = process.env.OPSDECK_HOME

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'opsdeck-publish-preflight-home-'))
  work = mkdtempSync(join(tmpdir(), 'opsdeck-publish-preflight-work-'))
  process.env.OPSDECK_HOME = home
})

afterEach(() => {
  if (originalHome === undefined) delete process.env.OPSDECK_HOME
  else process.env.OPSDECK_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
})

function pngHeader(): Buffer {
  const buffer = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(1920, 16)
  buffer.writeUInt32BE(1080, 20)
  return buffer
}

function makeConfig(options: { title?: string; cover?: string; visibility?: 'self' | 'public' } = {}) {
  const video = join(work, 'video.mp4')
  writeFileSync(video, 'video-bytes')
  const coverDir = join(work, 'image-gen', '书名')
  mkdirSync(coverDir, { recursive: true })
  const goodCover = join(coverDir, 'cover_zh-Hans_titled.png')
  writeFileSync(goodCover, pngHeader())
  const path = join(work, 'publish.toml')
  const text = [
    '[files]',
    `videos = [${JSON.stringify(video)}]`,
    `cover = ${JSON.stringify(options.cover ?? goodCover)}`,
    '[form]',
    `title = ${JSON.stringify(options.title ?? '测试稿件 第1章')}`,
    'partition = "知识"',
    'declaration = "含AI生成内容"',
    'tags = ["成长"]',
    'description = "测试简介"',
    '[publish]',
    `visibility = ${JSON.stringify(options.visibility ?? 'self')}`,
    'mode = "now"',
  ].join('\n')
  writeFileSync(path, text)
  return { path, video, goodCover }
}

describe('runPublish 前置硬拦截', () => {
  it('封面核验未通过时退 2，不启动浏览器', async () => {
    const badDir = join(work, 'final-video', 'book')
    mkdirSync(badDir, { recursive: true })
    const badCover = join(badDir, 'cover_zh-Hans.png')
    writeFileSync(badCover, pngHeader())
    const fixture = makeConfig({ cover: badCover })
    await expect(runPublish(loadPublishConfig(fixture.path))).rejects.toMatchObject({
      code: 'COVER_INVALID',
      exitCode: 2,
      failedStage: 'preflight',
    })
  })

  it('公开稿含账号自述词时退 2，不启动浏览器', async () => {
    const fixture = makeConfig({ title: '本账号的测试稿', visibility: 'public' })
    await expect(runPublish(loadPublishConfig(fixture.path))).rejects.toMatchObject({
      code: 'HUMAN_REQUIRED',
      exitCode: 2,
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
    })
  })

  it('账本已有已投稿记录时拒绝重复投稿，不启动浏览器', async () => {
    const fixture = makeConfig()
    const sha = sha256File(fixture.video)
    upsertLedgerEntry({
      account: 'main',
      videoSha256: sha,
      videoPath: fixture.video,
      title: '测试稿件 第1章',
      visibility: 'self',
      publishMode: 'now',
      scheduleAt: null,
      status: 'published',
      bvid: 'BV1xx411c7mD',
    })
    await expect(runPublish(loadPublishConfig(fixture.path))).rejects.toMatchObject({
      code: 'DUPLICATE_SUBMISSION',
      exitCode: 2,
      failedStage: 'ledger',
    })
    // --force 跳过账本拦截，才会进入登录探测（测试里被 mock 成抛错）。
    await expect(runPublish(loadPublishConfig(fixture.path), { force: true })).rejects.toThrow(/不应探测登录|登录/)
  })
})
