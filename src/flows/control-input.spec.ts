import { describe, expect, it } from 'vitest'

import type { PublishConfig } from '../config/publish-config.js'
import { commentControlInput } from './comment.js'
import { editControlInput } from './edit.js'
import { publishControlInput } from './publish.js'
import { replyControlInput } from './reply.js'

const CONFIG: PublishConfig = {
  source: '/tmp/example.toml',
  account: 'main',
  videos: ['/tmp/video.mp4'],
  cover: '/tmp/cover.png',
  title: '标题',
  partition: '知识',
  declaration: '含AI生成内容',
  tags: ['有声书'],
  description: '简介',
  visibility: 'self',
  publishMode: 'now',
  scheduleAt: null,
  upstream: null,
}

describe('各写操作的控制文件输入', () => {
  it('publish 带配置摘要、配置/视频/封面源文件', () => {
    const input = publishControlInput(CONFIG, 'Chrome/158.0.0.0')
    expect(input.params).toEqual({
      source: '/tmp/example.toml',
      account: 'main',
      videos: ['/tmp/video.mp4'],
      cover: '/tmp/cover.png',
      title: '标题',
      partition: '知识',
      declaration: '含AI生成内容',
      tags: ['有声书'],
      description: '简介',
      visibility: 'self',
      publishMode: 'now',
      scheduleAt: null,
      upstream: null,
    })
    expect(input.sources).toEqual([
      { role: 'publish-config', path: '/tmp/example.toml' },
      { role: 'video', path: '/tmp/video.mp4' },
      { role: 'cover', path: '/tmp/cover.png' },
    ])
    expect(input.chromeVersion).toBe('Chrome/158.0.0.0')
  })

  it('publish 没有封面时不放 cover 源', () => {
    const input = publishControlInput({ ...CONFIG, cover: null }, null)
    expect(input.sources).toEqual([
      { role: 'publish-config', path: '/tmp/example.toml' },
      { role: 'video', path: '/tmp/video.mp4' },
    ])
    expect(input.chromeVersion).toBeNull()
  })

  it('edit 记录改动参数与封面源文件', () => {
    const input = editControlInput(
      { bvid: 'BV1xx411c7mD', account: 'main', description: '新简介', cover: '/tmp/new.png' },
      'Chrome/158.0.0.0',
    )
    expect(input.params).toEqual({
      bvid: 'BV1xx411c7mD',
      account: 'main',
      description: '新简介',
      cover: '/tmp/new.png',
    })
    expect(input.sources).toEqual([{ role: 'cover', path: '/tmp/new.png' }])
    expect(editControlInput({ bvid: 'BV1xx411c7mD', account: 'main', description: '新简介' }, null).sources).toEqual([])
  })

  it('comment 记录操作类型与文本参数', () => {
    const input = commentControlInput(
      { bvid: 'BV1xx411c7mD', account: 'main', text: '评论正文', pin: true },
      'Chrome/158.0.0.0',
    )
    expect(input.params).toEqual({
      bvid: 'BV1xx411c7mD',
      account: 'main',
      text: '评论正文',
      readOnly: false,
      pin: true,
      pinMatch: null,
      delete: false,
      deleteMatch: null,
      rpid: null,
    })
    expect(input.sources).toBeUndefined()
  })

  it('reply 记录目标作品、匹配片段与回复正文', () => {
    const input = replyControlInput(
      { bvid: 'BV1xx411c7mD', account: 'main', match: '目标片段', text: '回复正文' },
      'Chrome/158.0.0.0',
    )
    expect(input.params).toEqual({
      bvid: 'BV1xx411c7mD',
      account: 'main',
      match: '目标片段',
      rpid: null,
      text: '回复正文',
    })
  })
})
