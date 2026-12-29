import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadPublishConfig } from '../config/publish-config.js'
import { OpsdeckError } from '../errors.js'
import { preparePublishConfig, resolvePublishMeta } from './publish-meta.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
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

interface FixtureOptions {
  title?: string
  description?: string
  tags?: string[]
  metaOverrides?: Record<string, unknown>
  coverName?: string
  videoName?: string
}

function makeFixture(options: FixtureOptions = {}): { root: string; metaPath: string; videoPath: string; coverPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'opsdeck-prepare-'))
  dirs.push(root)
  const tmp = join(root, 'apps', 'server', 'tmp')
  const videoName = options.videoName ?? 'final_书名_singleImage_1-25.mp4'
  const videoDir = join(tmp, 'final-video', 'tts-single', '书名', 'zh-Hans', 'singleImage')
  mkdirSync(videoDir, { recursive: true })
  const videoPath = join(videoDir, videoName)
  writeFileSync(videoPath, 'fake-video-bytes')
  const coverDir = join(tmp, 'image-gen', '书名')
  mkdirSync(coverDir, { recursive: true })
  const coverPath = join(coverDir, options.coverName ?? 'cover_zh-Hans_titled.png')
  writeFileSync(coverPath, pngHeader(2048, 1152))
  const stem = videoName.replace(/\.[^.]+$/, '')
  const metaPath = join(videoDir, `${stem}.publish-meta.json`)
  const meta = {
    schemaVersion: 1,
    generatedAt: '2026-12-28T12:00:00+08:00',
    bookName: '书名',
    targetLang: 'zh-Hans',
    productLine: 'tts-single',
    videoFile: videoName,
    chapterRange: [1, 25],
    tier: 'S',
    voiceGender: '男声',
    titleLead: '丰饶之主',
    episodeHook: '开局一块边境领地',
    title: options.title ?? '【S】[男声] 丰饶之主｜开局一块边境领地 1-25',
    description: options.description ?? '开局一块边境领地\n评级：S｜演播：男声｜章节：第 1-25 章\n核心看点：领地种田、慢热成长\n题材分类：玄幻',
    tags: options.tags ?? ['领地种田', '慢热成长'],
    coreTags: ['领地种田', '慢热成长'],
    categoryTags: ['玄幻'],
    ...options.metaOverrides,
  }
  writeFileSync(metaPath, JSON.stringify(meta, null, 2))
  return { root, metaPath, videoPath, coverPath }
}

describe('prepare 生成 publish.toml', () => {
  it('自动读取 publish-meta.json 与成品封面，默认 self 并写 [upstream] 溯源', () => {
    const fixture = makeFixture()
    const out = join(fixture.root, 'out', 'publish.toml')
    const result = preparePublishConfig({ input: fixture.metaPath, out, now: Date.UTC(2026, 11, 28, 4, 0, 0) })
    expect(result.configPath).toBe(out)
    expect(result.configPath).toBe(out)
    expect(result.config.visibility).toBe('self')
    expect(result.config.title).toBe('【S】[男声] 丰饶之主｜开局一块边境领地 1-25')
    expect(result.config.videos).toEqual([fixture.videoPath])
    expect(result.config.cover).toBe(fixture.coverPath)
    expect(result.config.upstream).toMatchObject({
      producer: 'trans_app',
      metaFile: fixture.metaPath,
      videoFile: fixture.videoPath,
      bookName: '书名',
      targetLang: 'zh-Hans',
      productLine: 'tts-single',
      chapterStart: 1,
      chapterEnd: 25,
      tier: 'S',
      voiceGender: '男声',
      metaSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const text = readFileSync(out, 'utf8')
    expect(text).toContain('[upstream]')
    expect(text).toContain('producer = "trans_app"')
    expect(loadPublishConfig(out).upstream?.bookName).toBe('书名')
  })

  it('可以直接传成片视频，自动找同目录 publish-meta.json', () => {
    const fixture = makeFixture()
    const metadata = resolvePublishMeta(fixture.videoPath)
    expect(metadata.metaPath).toBe(fixture.metaPath)
    const out = join(fixture.root, 'publish.toml')
    const result = preparePublishConfig({ input: fixture.videoPath, out })
    expect(result.config.upstream?.metaFile).toBe(fixture.metaPath)
  })

  it('拒绝 public 场景的账号自述词与非法封面', () => {
    const identity = makeFixture({ title: '本账号的上传 1-25' })
    expect(() =>
      preparePublishConfig({ input: identity.metaPath, out: join(identity.root, 'bad.toml'), visibility: 'public' }),
    ).toThrow(/账号/)
    const badCover = makeFixture({ coverName: 'cover_zh-Hans_titled.webp' })
    expect(() =>
      preparePublishConfig({ input: badCover.metaPath, out: join(badCover.root, 'bad.toml') }),
    ).toThrow(/扩展名|webp/i)
  })

  it('输出已存在时默认拒绝，--force 才覆盖', () => {
    const fixture = makeFixture()
    const out = join(fixture.root, 'publish.toml')
    preparePublishConfig({ input: fixture.metaPath, out })
    expect(() => preparePublishConfig({ input: fixture.metaPath, out })).toThrow(/已存在/)
    expect(() => preparePublishConfig({ input: fixture.metaPath, out, force: true })).not.toThrow()
    expect(existsSync(out)).toBe(true)
  })

  it('定时模式可渲染 at；非法时间由配置校验退 2', () => {
    const fixture = makeFixture()
    const out = join(fixture.root, 'scheduled.toml')
    const result = preparePublishConfig({
      input: fixture.metaPath,
      out,
      mode: 'schedule',
      at: '2026-12-28 12:30',
      now: Date.UTC(2026, 11, 28, 4, 0, 0),
    })
    expect(result.config.publishMode).toBe('schedule')
    expect(result.config.scheduleAt).toBe(Date.UTC(2026, 11, 28, 4, 30, 0) / 1000)
    expect(() =>
      preparePublishConfig({
        input: fixture.metaPath,
        out: join(fixture.root, 'bad-time.toml'),
        mode: 'schedule',
        at: '2026-12-28 12:01',
        now: Date.UTC(2026, 11, 28, 4, 0, 0),
      }),
    ).toThrow(OpsdeckError)
  })
})
