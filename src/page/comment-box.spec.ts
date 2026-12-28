/** 锁死编辑器回读的比对口径：排版改写不算内容不一致。 */

import { describe, expect, it } from 'vitest'

import type { ConsoleChannel } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'
import { CommentBox, editorTextMatches, normalizeEditorText } from './comment-box.js'

describe('normalizeEditorText', () => {
  it('去掉空白与零宽字符', () => {
    expect(normalizeEditorText('a\n\u200b\nb')).toBe('ab')
    expect(normalizeEditorText(' 中 文 ')).toBe('中文')
  })
})

describe('editorTextMatches', () => {
  it('换行与零宽字符不影响判定', () => {
    const actual = '第一行\n\u200b\n第二行'
    expect(editorTextMatches(actual, '第一行\n\n第二行')).toBe(true)
  })

  it('内容少一段就不算匹配', () => {
    expect(editorTextMatches('第一行', '第一行\n第二行')).toBe(false)
  })

  it('空期望值不算匹配', () => {
    expect(editorTextMatches('任意', '')).toBe(false)
  })
})

/**
 * 给顶层评论流程造一条假 ConsoleChannel。
 * 输入框与提交按钮的坐标、输入框回读文字都在这里写死，应答体由调用方决定。
 */
function fakePostChannel(answerBody: string): { channel: ConsoleChannel; typed: string[] } {
  const typed: string[] = []
  const channel = {
    context: () => {
      throw new Error('post 不应碰 context')
    },
    evaluate: async (expression: string) => {
      if (expression.includes('elementFromPoint')) return { tag: 'button', text: '发布' }
      if (expression.includes('"submit"')) return { x: 30, y: 40, disabled: false }
      if (expression.includes('"focus"')) return { x: 10, y: 20, typed: '这是一条测试评论' }
      throw new Error(`未预期的求值：${expression.slice(0, 40)}`)
    },
    waitReady: async () => true,
    navigate: async () => {},
    cookies: async () => [],
    rectOf: async () => null,
    click: async () => false,
    clickPoint: async () => {},
    hoverPoint: async () => {},
    clickText: async () => false,
    setValue: async () => false,
    setFileInput: async () => false,
    insertText: async (text: string) => {
      typed.push(text)
    },
    pressKey: async () => {},
    captureResponse: () => ({
      answer: Promise.resolve({
        url: 'https://api.bilibili.com/x/v2/reply/add',
        status: 200,
        requestBody: '',
        text: answerBody,
      }),
      cancel: () => {},
    }),
    close: () => {},
  }
  return { channel: channel as ConsoleChannel, typed }
}

describe('CommentBox.post', () => {
  it('站点要求验证码时抛 HUMAN_REQUIRED，退出码 2', async () => {
    const { channel } = fakePostChannel(
      JSON.stringify({ code: 0, message: '0', data: { need_captcha: true } }),
    )
    const box = new CommentBox(channel)
    let caught: unknown
    try {
      await box.post('这是一条测试评论')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ code: 'HUMAN_REQUIRED', exitCode: 2 })
  })
})
