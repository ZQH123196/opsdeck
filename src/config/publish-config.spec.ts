/**
 * 锁死投稿配置的校验口径。
 *
 * 每条用例只验证一条规则。校验都发生在动浏览器之前。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { OpsdeckError } from '../errors.js'

import { loadPublishConfig } from './publish-config.js'

const VIDEO_BYTES = 'fake-video'
const COVER_BYTES = 'fake-cover'

let workDir = ''

beforeEach(() => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  workDir = mkdtempSync(join(process.cwd(), '.tmp', 'publish-config-'))
  writeFileSync(join(workDir, 'video.mp4'), VIDEO_BYTES)
  writeFileSync(join(workDir, 'cover.png'), COVER_BYTES)
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

interface ConfigOverrides {
  videos?: string
  cover?: string | null
  title?: string
  tags?: string
  visibility?: string
  mode?: string
  at?: string | null
}

function writeConfig(overrides: ConfigOverrides = {}): string {
  const videos = overrides.videos ?? '["video.mp4"]'
  const coverLine = overrides.cover === null ? '' : `cover = ${JSON.stringify(overrides.cover ?? 'cover.png')}`
  const title = overrides.title ?? '丰饶之主 第1章'
  const tags = overrides.tags ?? '["有声书", "小说"]'
  const visibility = overrides.visibility ?? 'self'
  const mode = overrides.mode ?? 'now'
  const atLine = overrides.at === null ? '' : `at = ${JSON.stringify(overrides.at ?? '2026-12-02 12:00')}`
  const text = [
    '[files]',
    `videos = ${videos}`,
    coverLine,
    '',
    '[form]',
    `title = ${JSON.stringify(title)}`,
    'partition = "知识"',
    'declaration = "含AI生成内容"',
    `tags = ${tags}`,
    'description = """多行简介"""',
    '',
    '[publish]',
    `visibility = ${JSON.stringify(visibility)}`,
    `mode = ${JSON.stringify(mode)}`,
    atLine,
  ].join('\n')
  const path = join(workDir, 'config.toml')
  writeFileSync(path, text)
  return path
}

// 2026-12-02 10:00:00 +08:00
const NOW = Date.UTC(2026, 11, 2, 2, 0, 0)

describe('loadPublishConfig 通过情形', () => {
  it('相对路径按配置目录解析，字段原样读出', () => {
    const config = loadPublishConfig(writeConfig(), NOW)
    expect(config.videos).toEqual([join(workDir, 'video.mp4')])
    expect(config.cover).toBe(join(workDir, 'cover.png'))
    expect(config.title).toBe('丰饶之主 第1章')
    expect(config.partition).toBe('知识')
    expect(config.declaration).toBe('含AI生成内容')
    expect(config.tags).toEqual(['有声书', '小说'])
    expect(config.description).toBe('多行简介')
    expect(config.visibility).toBe('self')
    expect(config.publishMode).toBe('now')
    expect(config.scheduleAt).toBeNull()
    expect(config.account).toBe('main')
  })

  it('定时发布换算成秒级时间戳', () => {
    const config = loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-02 12:00' }), NOW)
    expect(config.scheduleAt).toBe(Date.UTC(2026, 11, 2, 4, 0, 0) / 1_000)
  })

  it('不给封面时为 null', () => {
    const config = loadPublishConfig(writeConfig({ cover: null }), NOW)
    expect(config.cover).toBeNull()
  })
})

describe('loadPublishConfig 拒绝情形', () => {
  it('视频不是恰好一个', () => {
    expect(() => loadPublishConfig(writeConfig({ videos: '[]' }), NOW)).toThrow(OpsdeckError)
    expect(() =>
      loadPublishConfig(writeConfig({ videos: '["video.mp4", "video.mp4"]' }), NOW),
    ).toThrow('恰好 1 个')
  })

  it('标题超长', () => {
    expect(() => loadPublishConfig(writeConfig({ title: '标'.repeat(81) }), NOW)).toThrow('最多 80 字')
  })

  it('标签超过 10 个', () => {
    const tags = JSON.stringify(Array.from({ length: 11 }, (_, index) => `tag${index}`))
    expect(() => loadPublishConfig(writeConfig({ tags }), NOW)).toThrow('最多 10 个')
  })

  it('单个标签超过 20 字', () => {
    const tags = JSON.stringify(['标'.repeat(21)])
    expect(() => loadPublishConfig(writeConfig({ tags }), NOW)).toThrow('最多 20 字')
  })

  it('可见范围非法', () => {
    expect(() => loadPublishConfig(writeConfig({ visibility: 'friends' }), NOW)).toThrow(OpsdeckError)
  })

  it('定时模式缺时间', () => {
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: null }), NOW)).toThrow('必须给 publish.at')
  })

  it('定时早于 5 分钟', () => {
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-02 10:03' }), NOW)).toThrow('晚于当前时间 5 分钟')
  })

  it('定时超过 15 天', () => {
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-20 12:00' }), NOW)).toThrow('最晚 15 天')
  })

  it('视频文件不存在', () => {
    expect(() => loadPublishConfig(writeConfig({ videos: '["missing.mp4"]' }), NOW)).toThrow('不存在')
  })

  it('空文件与目录都不认', () => {
    writeFileSync(join(workDir, 'empty.mp4'), '')
    expect(() => loadPublishConfig(writeConfig({ videos: '["empty.mp4"]' }), NOW)).toThrow('空文件')
    mkdirSync(join(workDir, 'folder.mp4'))
    expect(() => loadPublishConfig(writeConfig({ videos: '["folder.mp4"]' }), NOW)).toThrow('普通文件')
  })

  it('空白标签与重复标签都不认', () => {
    expect(() => loadPublishConfig(writeConfig({ tags: '["  "]' }), NOW)).toThrow('空标签')
    expect(() => loadPublishConfig(writeConfig({ tags: '["有声书", "有声书"]' }), NOW)).toThrow('重复')
  })

  it('定时刚好 5 分钟可以通过，差 4 分钟不行', () => {
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-02 10:05' }), NOW)).not.toThrow()
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-02 10:04' }), NOW)).toThrow('5 分钟')
  })

  it('非法日期直接拒绝', () => {
    expect(() => loadPublishConfig(writeConfig({ mode: 'schedule', at: '2026-12-02 25:00' }), NOW)).toThrow()
  })

  it('$HOME 前缀按用户主目录展开', () => {
    const expected = join(homedir(), 'definitely-missing.mp4')
    expect(() => loadPublishConfig(writeConfig({ videos: '["$HOME/definitely-missing.mp4"]' }), NOW)).toThrow(expected)
  })

  it('配置文件不存在', () => {
    expect(() => loadPublishConfig(join(workDir, 'nope.toml'), NOW)).toThrow('不存在')
  })
})
