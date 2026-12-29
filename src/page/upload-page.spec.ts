/**
 * 投稿页模型的单测：假通道，不连专用 Chrome。
 *
 * 覆盖快照的字段容错、可见范围单选框回读，以及写后不一致时的拦截。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../util/poll.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../util/poll.js')>()
  return { ...actual, sleep: async () => undefined }
})

import type { ConsoleChannel, PagePoint, ResponseWaiter } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'

import { UploadPage } from './upload-page.js'

interface ScriptedState {
  snapshot: unknown
  evaluateOverride?: (expression: string) => unknown
  setValueResult: boolean
  clicked: string[]
}

function createChannel(state: ScriptedState): ConsoleChannel {
  return {
    evaluate: async (expression: string) => {
      if (state.evaluateOverride !== undefined) {
        const overridden = state.evaluateOverride(expression)
        if (overridden !== undefined) return overridden
      }
      return state.snapshot
    },
    waitReady: async () => true,
    navigate: async () => undefined,
    cookies: async () => [],
    rectOf: async (): Promise<PagePoint | null> => null,
    click: async () => true,
    clickPoint: async () => undefined,
    hoverPoint: async () => undefined,
    clickText: async () => true,
    setValue: async (selector: string, value: string) => {
      state.clicked.push(`setValue:${selector}=${value}`)
      return state.setValueResult
    },
    setFileInput: async () => true,
    insertText: async () => undefined,
    pressKey: async () => undefined,
    captureResponse: (): ResponseWaiter => {
      throw new Error('投稿页不登记应答等待')
    },
    close: () => undefined,
  }
}

function fullSnapshot(): Record<string, unknown> {
  return {
    title: '标题',
    description: '简介',
    tags: ['标签一', '标签二'],
    partition: '知识',
    partitionId: 1010,
    declaration: '含AI生成内容',
    visibility: 'self',
    scheduledAt: null,
    scheduleText: '定时 2026-12-28 12:00',
    coverUrl: 'https://example.invalid/cover.jpg',
    videoFiles: ['demo.mp4'],
    submittedPartition: 21,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('投稿页快照', () => {
  it('合法取值原样读出', async () => {
    const channel = createChannel({ snapshot: fullSnapshot(), setValueResult: true, clicked: [] })
    const page = new UploadPage(channel)
    await expect(page.snapshot()).resolves.toEqual(fullSnapshot())
  })

  it('字段类型不对时按空值或 null 容错，不抛错', async () => {
    const channel = createChannel({
      snapshot: {
        title: 123,
        description: null,
        tags: ['标签一', 2, null, '标签二'],
        partition: 5,
        partitionId: '1010',
        declaration: {},
        visibility: 'unknown',
        scheduledAt: 7,
        scheduleText: false,
        coverUrl: [],
        videoFiles: 'not-array',
        submittedPartition: '21',
      },
      setValueResult: true,
      clicked: [],
    })
    const page = new UploadPage(channel)
    await expect(page.snapshot()).resolves.toEqual({
      title: '',
      description: '',
      tags: ['标签一', '标签二'],
      partition: null,
      partitionId: null,
      declaration: null,
      visibility: null,
      scheduledAt: null,
      scheduleText: '',
      coverUrl: null,
      videoFiles: [],
      submittedPartition: null,
    })
  })

  it('表单没有挂载时报页面未就绪', async () => {
    const channel = createChannel({ snapshot: null, setValueResult: true, clicked: [] })
    const page = new UploadPage(channel)
    await expect(page.snapshot()).rejects.toBeInstanceOf(OpsdeckError)
    await expect(page.snapshot()).rejects.toMatchObject({ code: 'PAGE_NOT_READY' })
  })

  it('可见范围只认两个合法取值', async () => {
    for (const [raw, expected] of [
      ['self', 'self'],
      ['public', 'public'],
      ['both', null],
      [null, null],
    ] as const) {
      const channel = createChannel({
        snapshot: { ...fullSnapshot(), visibility: raw },
        setValueResult: true,
        clicked: [],
      })
      const page = new UploadPage(channel)
      expect((await page.snapshot()).visibility).toBe(expected)
    }
  })
})

describe('可见范围写后回读', () => {
  it('回读一致即通过，不重复点', async () => {
    const state: ScriptedState = { snapshot: fullSnapshot(), setValueResult: true, clicked: [] }
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await page.setVisibility('self')
    expect(state.clicked).toHaveLength(0)
  })

  it('点完回读仍是旧值时抛字段写入失败', async () => {
    const state: ScriptedState = {
      snapshot: { ...fullSnapshot(), visibility: 'public' },
      setValueResult: true,
      clicked: [],
    }
    state.evaluateOverride = (expression) => {
      if (expression.includes('startsWith(target)')) return true
      return undefined
    }
    // 点完后快照始终读回旧值，三次重试后仍不一致，必须拦下。
    let calls = 0
    const channel = createChannel(state)
    const originalEvaluate = channel.evaluate.bind(channel)
    channel.evaluate = async (expression: string, awaitPromise?: boolean) => {
      const value = await originalEvaluate(expression, awaitPromise)
      if (expression.includes('domVisibility') || expression.includes('check-radio-v2-box-checked')) {
        calls += 1
      }
      return value
    }
    const page = new UploadPage(channel)
    await expect(page.setVisibility('self')).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
    expect(calls).toBeGreaterThanOrEqual(4)
  })

  it('页面找不到可见范围选项时直接拦下', async () => {
    const state: ScriptedState = {
      snapshot: { ...fullSnapshot(), visibility: 'public' },
      setValueResult: true,
      clicked: [],
    }
    state.evaluateOverride = (expression) => (expression.includes('startsWith(target)') ? false : undefined)
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await expect(page.setVisibility('self')).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
  })
})

describe('字段写后回读不一致拦截', () => {
  it('标题写后回读不一致即抛错', async () => {
    const state: ScriptedState = {
      snapshot: { ...fullSnapshot(), title: '页面上的旧标题' },
      setValueResult: true,
      clicked: [],
    }
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await expect(page.setTitle('期望的标题')).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
  })

  it('找不到标题输入框时抛错', async () => {
    const state: ScriptedState = { snapshot: fullSnapshot(), setValueResult: false, clicked: [] }
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await expect(page.setTitle('期望的标题')).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
  })

  it('分区不在页面选项里时不点选并抛错', async () => {
    const state: ScriptedState = { snapshot: fullSnapshot(), setValueResult: true, clicked: [] }
    state.evaluateOverride = (expression) => (expression.includes('humanTypeList') ? ['知识', '娱乐'] : undefined)
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await expect(page.setPartition('美食')).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
  })

  it('标签删不干净时抛错', async () => {
    const state: ScriptedState = {
      snapshot: { ...fullSnapshot(), tags: ['标签一', '推荐标签'] },
      setValueResult: true,
      clicked: [],
    }
    state.evaluateOverride = (expression) => (expression.includes('deleteTag') ? false : undefined)
    const channel = createChannel(state)
    const page = new UploadPage(channel)
    await expect(page.setTags(['标签一'])).rejects.toMatchObject({ code: 'FIELD_WRITE_FAILED' })
  })
})
