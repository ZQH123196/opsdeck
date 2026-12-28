/**
 * 锁死回复流程的列表读取口径：目标评论可以排在超过前 12 条的位置。
 *
 * 只走假 ConsoleChannel 与假的站点依赖，不启动浏览器，也不访问真实站点。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ConsoleChannel } from '../console/ports.js'
import { CommentBox } from '../page/comment-box.js'
import { runReply } from './reply.js'

const state = vi.hoisted(() => ({
  rows: [] as string[],
  replyText: '这里讲得很清楚',
  targetFragment: '第十五条评论正文',
  channel: null as unknown as ConsoleChannel,
}))

vi.mock('../console/chrome.js', () => ({
  ensureChrome: async () => ({
    account: 'main',
    port: 9333,
    debugBase: 'http://127.0.0.1:1',
    launched: false,
  }),
  readChromeVersion: async () => '1.0.0-test',
}))

vi.mock('../console/tabs.js', () => ({
  mcpLogDirFor: () => ({}),
  openTab: async () => ({
    channel: state.channel,
    targetId: 'test-target',
    debugBase: 'http://127.0.0.1:1',
    close: async () => {},
  }),
}))

vi.mock('./login.js', () => ({
  requireLogin: async () => ({ loggedIn: true, uname: 'tester', mid: 1, level: 6 }),
}))

vi.mock('../state/run-record.js', () => ({
  writeRunRecord: () => '/tmp/opsdeck-reply-test',
}))

state.channel = {
  evaluate: async () => state.rows,
  close: () => {},
} as unknown as ConsoleChannel

beforeEach(() => {
  state.rows = Array.from({ length: 20 }, (_, index) =>
    index === 14 ? state.targetFragment : `第${index + 1}条评论正文`,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('runReply', () => {
  it('评论超过 12 条时仍能定位目标并验证回复出现', async () => {
    expect(state.rows[14]).toBe(state.targetFragment)

    vi.spyOn(CommentBox.prototype, 'open').mockResolvedValue()
    vi.spyOn(CommentBox.prototype, 'scrollToList').mockResolvedValue()
    vi.spyOn(CommentBox.prototype, 'reply').mockImplementation(async (_contains, text) => {
      state.rows = [...state.rows, `回复：${text}`]
      return { ok: true, text, rpid: 1, toast: null, needCaptcha: false }
    })

    const record = await runReply({
      bvid: 'BV1xx411c7mD',
      match: state.targetFragment,
      text: state.replyText,
    })

    expect(record.ok).toBe(true)
    expect(record.appeared).toBe(true)
    // 全量列表：20 条原文加 1 条回读到的回复，不被默认的 12 条截断。
    expect(record.before).toHaveLength(20)
    expect(record.before).toContain(state.targetFragment)
    expect(record.after).toHaveLength(21)
  })
})
