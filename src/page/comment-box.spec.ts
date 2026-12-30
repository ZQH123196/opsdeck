/**
 * 评论区页面模型的单测：假通道，不连专用 Chrome。
 *
 * 覆盖打开、发送回读、置顶幂等、删除后全量列表核对与回读失败分支。
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('../util/poll.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../util/poll.js')>()
  return { ...actual, sleep: async () => undefined }
})

import type { ConsoleChannel, PagePoint, ResponseWaiter } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'

import { CommentBox, editorTextMatches, normalizeEditorText, parsePoint } from './comment-box.js'

interface ScriptedReply {
  readonly text: string
}

function createChannel(options: {
  evaluate: (expression: string) => unknown
  navigate?: (url: string) => void
  clicks?: PagePoint[]
  response?: ScriptedReply
  responseError?: Error
}): ConsoleChannel {
  return {
    evaluate: async (expression: string) => options.evaluate(expression),
    waitReady: async () => true,
    navigate: async (url: string) => {
      options.navigate?.(url)
    },
    cookies: async () => [],
    rectOf: async (): Promise<PagePoint | null> => null,
    click: async () => true,
    clickPoint: async (point: PagePoint) => {
      options.clicks?.push(point)
    },
    hoverPoint: async () => undefined,
    clickText: async () => true,
    setValue: async () => true,
    setFileInput: async () => true,
    insertText: async () => undefined,
    pressKey: async () => undefined,
    captureResponse: (): ResponseWaiter => ({
      answer:
        options.responseError === undefined
          ? Promise.resolve({
              url: 'https://api.bilibili.com/x/v2/reply/add',
              status: 200,
              requestBody: '',
              text: options.response?.text ?? '{"code":0,"data":{"rpid":9001}}',
            })
          : Promise.reject(options.responseError),
      cancel: () => undefined,
    }),
    close: () => undefined,
  }
}

function scriptedEvaluator(handlers: {
  ready?: boolean
  count?: number | null
  list?: string[]
  focus?: Record<string, unknown>
  submit?: Record<string, unknown>
  landed?: { tag: string; text: string } | null
  action?: Record<string, unknown>
  anchor?: Record<string, unknown>
  point?: Record<string, unknown>
  typed?: string
}): (expression: string) => unknown {
  return (expression: string) => {
    if (expression.includes("const area = findTag") || expression.includes("const area = find(")) {
      return expression.includes('"submit" ===')
        ? (handlers.submit ?? { x: 10, y: 20, disabled: false })
        : (handlers.focus ?? { x: 10, y: 20, typed: '评论正文' })
    }
    if (expression.includes('bili-comment-rich-textarea')) return handlers.ready ?? true
    if (expression.includes('bili-comments-header-renderer')) return handlers.count ?? null
    if (expression.includes('return threads.map')) return handlers.list ?? []
    if (expression.includes('elementFromPoint')) return handlers.landed === undefined ? { tag: 'button', text: '发布' } : handlers.landed
    if (expression.includes('collect(document')) return handlers.point ?? null
    if (expression.includes('bili-comment-action-buttons-renderer')) return handlers.anchor ?? { x: 5, y: 6 }
    if (expression.includes('const editables')) {
      return expression.includes('return editor ? (editor.innerText')
        ? (handlers.typed ?? '回复正文')
        : (handlers.point ?? { x: 7, y: 8 })
    }
    if (expression.includes('const buttons = collect')) return handlers.point ?? { x: 9, y: 10 }
    if (expression.includes('actionNode.click()')) return handlers.action ?? { ok: true, tag: 'span' }
    if (expression.includes('bili-comment-thread-renderer')) return handlers.list ?? []
    return undefined
  }
}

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

describe('parsePoint', () => {
  it('两个数字才算坐标', () => {
    expect(parsePoint({ x: 1, y: 2 })).toEqual({ x: 1, y: 2 })
    expect(parsePoint({ x: 1 })).toBeNull()
    expect(parsePoint({ x: '1', y: 2 })).toBeNull()
    expect(parsePoint({ error: 'no-thread' })).toBeNull()
    expect(parsePoint(null)).toBeNull()
  })
})

describe('全量列表与 rpid', () => {
  it('listEntries 读出 rpid 与完整文本，容错非法条目', async () => {
    const channel = createChannel({
      evaluate: (expression) => {
        if (!expression.includes('rpid: rpidOf(thread)')) return []
        return [
          { rpid: 123, text: '目标评论' },
          { rpid: 'bad', text: '无编号评论' },
          { rpid: 456, text: '' },
          '纯文本兜底',
        ]
      },
    })
    const box = new CommentBox(channel)
    await expect(box.listEntries()).resolves.toEqual([
      { rpid: 123, text: '目标评论' },
      { rpid: null, text: '无编号评论' },
      { rpid: null, text: '纯文本兜底' },
    ])
  })

  it('按 rpid 置顶时把 rpid 带进页面卡片定位脚本，不按片段盲选', async () => {
    let pinned = false
    const expressions: string[] = []
    const channel = createChannel({
      evaluate: (expression) => {
        expressions.push(expression)
        if (expression.includes('rpid: rpidOf(thread)')) {
          return [{ rpid: 123, text: pinned ? '目标评论 取消置顶' : '目标评论' }]
        }
        if (expression.includes('actionNode.click()')) {
          pinned = true
          return { ok: true, tag: 'span' }
        }
        if (expression.includes('const box = findTag')) return true
        if (expression.includes('collect(document')) return null
        return undefined
      },
    })
    const box = new CommentBox(channel)
    box.bvid = 'BV1xx411c7mD'
    await box.pin({ rpid: 123, text: '目标评论' })
    expect(pinned).toBe(true)
    const actionExpression = expressions.find((expression) => expression.includes('actionNode.click()')) ?? ''
    expect(actionExpression).toContain('"rpid":123')
  })
})

describe('打开评论区', () => {
  it('打开后记录作品号并等评论区就绪', async () => {
    const navigated: string[] = []
    const channel = createChannel({
      navigate: (url) => navigated.push(url),
      evaluate: scriptedEvaluator({ ready: true }),
    })
    const box = new CommentBox(channel)
    await box.open('BV1xx411c7mD', 500)
    expect(box.bvid).toBe('BV1xx411c7mD')
    expect(navigated).toEqual(['https://www.bilibili.com/video/BV1xx411c7mD'])
  })

  it('评论区一直不就绪时报页面未就绪', async () => {
    const channel = createChannel({ evaluate: scriptedEvaluator({ ready: false }) })
    const box = new CommentBox(channel)
    await expect(box.open('BV1xx411c7mD', 30)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' })
  })
})

describe('发送评论', () => {
  it('应答 code 0 时交回发送记录', async () => {
    const clicks: PagePoint[] = []
    const channel = createChannel({
      clicks,
      evaluate: scriptedEvaluator({ focus: { x: 10, y: 20, typed: '评论正文' } }),
      response: { text: '{"code":0,"data":{"rpid":9001,"success_toast":"发送成功"}}' },
    })
    const box = new CommentBox(channel)
    const posted = await box.post('评论正文')
    expect(posted).toEqual({
      ok: true,
      text: '评论正文',
      rpid: 9001,
      toast: '发送成功',
      needCaptcha: false,
    })
    expect(clicks.length).toBeGreaterThanOrEqual(2)
  })

  it('站点要求验证码时抛 HUMAN_REQUIRED，退出码 2', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ focus: { x: 1, y: 2, typed: '评论正文' } }),
      response: { text: '{"code":0,"data":{"need_captcha":true}}' },
    })
    const box = new CommentBox(channel)
    let caught: unknown
    try {
      await box.post('评论正文')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ code: 'HUMAN_REQUIRED', exitCode: 2 })
  })

  it('输入框没落字时不点提交按钮并报错', async () => {
    const clicks: PagePoint[] = []
    const channel = createChannel({
      clicks,
      evaluate: scriptedEvaluator({ focus: { x: 1, y: 2, typed: '别的内容' } }),
    })
    const box = new CommentBox(channel)
    await expect(box.post('评论正文')).rejects.toMatchObject({ code: 'COMMENT_POST_FAILED' })
    expect(clicks).toEqual([{ x: 1, y: 2 }])
  })

  it('找不到输入框时报页面未就绪', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ focus: { error: 'no-editor' } }),
    })
    const box = new CommentBox(channel)
    await expect(box.post('评论正文')).rejects.toMatchObject({ code: 'PAGE_NOT_READY' })
  })

  it('应答 code 非 0 时按站点拒绝报错', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ focus: { x: 1, y: 2, typed: '评论正文' } }),
      response: { text: '{"code":-400,"message":"评论被拒绝"}' },
    })
    const box = new CommentBox(channel)
    await expect(box.post('评论正文')).rejects.toMatchObject({ code: 'COMMENT_POST_FAILED' })
  })

  it('提交按钮是禁用状态时直接报错', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({
        focus: { x: 1, y: 2, typed: '评论正文' },
        submit: { x: 1, y: 2, disabled: true },
      }),
    })
    const box = new CommentBox(channel)
    await expect(box.post('评论正文')).rejects.toMatchObject({ code: 'COMMENT_POST_FAILED' })
  })

  it('提交按钮坐标下不是目标按钮时重试后超时报错', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ focus: { x: 1, y: 2, typed: '评论正文' }, landed: { tag: 'span', text: '别的' } }),
    })
    const box = new CommentBox(channel)
    await expect(box.post('评论正文')).rejects.toMatchObject({ code: 'COMMENT_POST_FAILED' })
  })
})

describe('置顶', () => {
  it('已经置顶时直接返回，不再点菜单', async () => {
    const clicks: PagePoint[] = []
    const channel = createChannel({
      clicks,
      evaluate: scriptedEvaluator({ list: ['评论正文 取消置顶'] }),
    })
    const box = new CommentBox(channel)
    box.bvid = 'BV1xx411c7mD'
    await box.pin('评论正文')
    expect(clicks).toEqual([])
  })

  it('未置顶时点菜单并在重开页面后回读确认', async () => {
    let pinned = false
    const list = () => (pinned ? ['评论正文 取消置顶'] : ['评论正文'])
    const channel = createChannel({
      evaluate: (expression) => {
        if (expression.includes('actionNode.click()')) {
          pinned = true
          return { ok: true, tag: 'span' }
        }
        if (expression.includes('return threads.map')) return list()
        if (expression.includes('const box = findTag')) return true
        if (expression.includes('bili-comment-thread-renderer')) return list()
        if (expression.includes('collect(document')) return null
        return undefined
      },
    })
    const box = new CommentBox(channel)
    box.bvid = 'BV1xx411c7mD'
    await box.pin('评论正文')
    expect(await box.isPinned('评论正文')).toBe(true)
  })

  it('置顶后回读仍没有置顶标记时报需要人工', async () => {
    const channel = createChannel({
      evaluate: (expression) => {
        if (expression.includes('actionNode.click()')) return { ok: true, tag: 'span' }
        if (expression.includes('return threads.map')) return ['评论正文']
        if (expression.includes('const box = findTag')) return true
        if (expression.includes('bili-comment-thread-renderer')) return ['评论正文']
        if (expression.includes('collect(document')) return null
        return undefined
      },
    })
    const box = new CommentBox(channel)
    box.bvid = 'BV1xx411c7mD'
    await expect(box.pin('评论正文')).rejects.toMatchObject({ code: 'HUMAN_REQUIRED', exitCode: 2 })
  })
})

describe('删除', () => {
  function deleteChannel(remaining: string[]): ConsoleChannel {
    return createChannel({
      evaluate: (expression) => {
        if (expression.includes('const box = findTag')) return true
        if (expression.includes('bili-comment-action-buttons-renderer')) return { x: 5, y: 6 }
        if (expression.includes('collect(document')) return { x: 3, y: 4 }
        if (expression.includes('return threads.map')) return remaining
        if (expression.includes('bili-comments-header-renderer')) return remaining.length
        if (expression.includes('bili-comment-thread-renderer')) return remaining
        return undefined
      },
    })
  }

  it('删除后全量列表里没有该评论即成功', async () => {
    const box = new CommentBox(deleteChannel(['保留的评论']))
    box.bvid = 'BV1xx411c7mD'
    const result = await box.delete('已删的评论')
    expect(result).toEqual({ deleted: '已删的评论', count: 1 })
  })

  it('删除后全量列表里仍有该评论时抛错，不截断列表', async () => {
    const remaining = Array.from({ length: 20 }, (_, index) => `第${index}条`)
    remaining.push('已删的评论')
    const box = new CommentBox(deleteChannel(remaining))
    box.bvid = 'BV1xx411c7mD'
    await expect(box.delete('已删的评论')).rejects.toMatchObject({ code: 'COMMENT_DELETE_FAILED' })
  })

  it('没有作品号时拒绝删除', async () => {
    const box = new CommentBox(deleteChannel([]))
    await expect(box.delete('已删的评论')).rejects.toMatchObject({ code: 'COMMENT_DELETE_FAILED' })
  })
})

describe('删除后回读为空分支', () => {
  it('回读列表为空数组时按未删掉处理', async () => {
    const channel = createChannel({
      evaluate: (expression) => {
        if (expression.includes('const box = findTag')) return true
        if (expression.includes('return threads.map')) return []
        if (expression.includes('bili-comment-action-buttons-renderer')) return { x: 5, y: 6 }
        if (expression.includes('collect(document')) return { x: 3, y: 4 }
        return undefined
      },
    })
    const box = new CommentBox(channel)
    box.bvid = 'BV1xx411c7mD'
    const result = await box.delete('评论正文')
    expect(result).toEqual({ deleted: '评论正文', count: null })
  })
})

describe('回复', () => {
  it('回复落字并拿到 code 0 应答才算成功', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ typed: '回复正文', point: { x: 1, y: 2 } }),
      response: { text: '{"code":0,"data":{"rpid":9002}}' },
    })
    const box = new CommentBox(channel)
    const posted = await box.reply('目标评论', '回复正文')
    expect(posted.rpid).toBe(9002)
    expect(posted.needCaptcha).toBe(false)
  })

  it('回复没落字时不点提交按钮并报错', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ typed: '别的内容', point: { x: 1, y: 2 } }),
    })
    const box = new CommentBox(channel)
    await expect(box.reply('目标评论', '回复正文')).rejects.toMatchObject({ code: 'REPLY_POST_FAILED' })
  })

  it('应答要求验证码时按需要人工报错', async () => {
    const channel = createChannel({
      evaluate: scriptedEvaluator({ typed: '回复正文', point: { x: 1, y: 2 } }),
      response: { text: '{"code":0,"data":{"need_captcha":true}}' },
    })
    const box = new CommentBox(channel)
    await expect(box.reply('目标评论', '回复正文')).rejects.toBeInstanceOf(OpsdeckError)
  })
})
