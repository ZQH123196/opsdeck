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
    scheduleActive: false,
    scheduleText: '定时 2026-12-28 12:00',
    coverUrl: 'https://example.invalid/cover.jpg',
    videoFiles: ['demo.mp4'],
    submittedPartition: 21,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

let draftPresent = false
let clickedDiscard = false

type TagFallbackMode = 'ok' | 'fail' | 'silent'

interface TagHarness {
  tags: string[]
  events: string[]
  fallbackOk: TagFallbackMode
  domFallback: boolean
  channel: ConsoleChannel
}

function makeTagHarness(initial: string[], fallbackOk: TagFallbackMode = 'ok', domFallback = false): TagHarness {
  const state: TagHarness = {
    tags: [...initial],
    events: [],
    fallbackOk,
    domFallback,
    channel: null as unknown as ConsoleChannel,
  }
  const channel = {
    evaluate: async (expression: string) => {
      if (expression.includes('未提交的视频')) {
        return { present: draftPresent, count: draftPresent ? 2 : null, text: draftPresent ? '本地浏览器存在 2 个未提交的视频' : '' }
      }
      if (expression.includes('安全验证')) return null
      if (expression.includes('submittedPartition')) {
        return {
          title: '',
          description: '',
          tags: [...state.tags],
          partition: null,
          partitionId: null,
          declaration: null,
          visibility: null,
          scheduledAt: null,
          scheduleActive: false,
          scheduleText: '',
          coverUrl: null,
          videoFiles: [],
          submittedPartition: null,
        }
      }
      const deleteMatch = /vm\.deleteTag\(("(?:[^"\\]|\\.)*")\)/.exec(expression)
      if (deleteMatch !== null) {
        const tag = JSON.parse(deleteMatch[1] ?? '""') as string
        state.events.push(`delete:${tag}`)
        state.tags = state.tags.filter((item) => item !== tag)
        return true
      }
      const addMatch = /vm\.setCustomTag\(("(?:[^"\\]|\\.)*")\)/.exec(expression)
      if (addMatch !== null) {
        const tag = JSON.parse(addMatch[1] ?? '""') as string
        state.events.push(`add:${tag}`)
        if (state.fallbackOk === 'fail') return { ok: false, reason: 'setCustomTag 返回 false' }
        if (state.fallbackOk === 'silent') return { ok: true }
        if (!state.tags.includes(tag)) state.tags.push(tag)
        return { ok: true }
      }
      const domMatch = /setter\.call\(input, ("(?:[^"\\]|\\.)*")\)/.exec(expression)
      if (domMatch !== null && expression.includes('KeyboardEvent')) {
        const tag = JSON.parse(domMatch[1] ?? '""') as string
        state.events.push(`dom-add:${tag}`)
        if (!state.domFallback) return { ok: false, reason: 'DOM 聚焦回车失败' }
        if (!state.tags.includes(tag)) state.tags.push(tag)
        return { ok: true }
      }
      return null
    },
    navigate: async () => {},
    clickText: async (text: string) => {
      if (text === '不用了' && draftPresent) {
        clickedDiscard = true
        draftPresent = false
        return true
      }
      return true
    },
    click: async () => true,
    setValue: async () => true,
    pressKey: async () => {},
    waitReady: async () => true,
    close: () => {},
  }
  state.channel = channel as unknown as ConsoleChannel
  return state
}

beforeEach(() => {
  draftPresent = false
  clickedDiscard = false
})

describe('setTags', () => {
  it('先清理平台推荐标签，再添加配置标签，最后回读一致', async () => {
    const harness = makeTagHarness(['推荐一', '推荐二'])
    const page = new UploadPage(harness.channel)
    await page.setTags(['配置A', '配置B'])
    expect(harness.tags.sort()).toEqual(['配置B', '配置A'].sort())
    const firstAdd = harness.events.findIndex((event) => event.startsWith('add:'))
    const lastDeleteBeforeAdd = harness.events
      .slice(0, firstAdd)
      .filter((event) => event.startsWith('delete:'))
    expect(lastDeleteBeforeAdd).toEqual(expect.arrayContaining(['delete:推荐一', 'delete:推荐二']))
    expect(harness.events.slice(0, firstAdd).every((event) => event.startsWith('delete:'))).toBe(true)
  })

  it('setCustomTag 返回失败时显式报错，不静默吞掉', async () => {
    const harness = makeTagHarness(['推荐一'], 'fail')
    const page = new UploadPage(harness.channel)
    let caught: unknown
    try {
      await page.setTags(['配置A'])
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ code: 'FIELD_WRITE_FAILED', exitCode: 1 })
    expect((caught as Error).message).toMatch(/setCustomTag 返回 false/)
  })

  it('setCustomTag 返回成功但没落标签时继续兜底，最终仍写不进去就明确报错', async () => {
    const harness = makeTagHarness(['推荐一'], 'silent')
    const page = new UploadPage(harness.channel)
    let caught: unknown
    try {
      await page.setTags(['配置A'])
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({ code: 'FIELD_WRITE_FAILED', exitCode: 1 })
    expect((caught as Error).message).toMatch(/setCustomTag 返回成功但回读不到/)
  })

  it('setCustomTag 不可用时退回 DOM 聚焦输入加回车并回读校验', async () => {
    const harness = makeTagHarness(['推荐一'], 'fail', true)
    const page = new UploadPage(harness.channel)
    await page.setTags(['配置A'])
    expect(harness.tags).toContain('配置A')
    expect(harness.events).toContain('dom-add:配置A')
  })
})

describe('UploadPage.open 草稿弹窗策略', () => {
  it('默认 abort：探测到本地未提交视频时退 2 并给出可操作提示', async () => {
    draftPresent = true
    const harness = makeTagHarness([])
    let caught: unknown
    try {
      await UploadPage.open(harness.channel)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({
      code: 'HUMAN_REQUIRED',
      exitCode: 2,
      failedStage: 'open',
      mayHaveSiteSideEffect: false,
    })
    expect((caught as Error).message).toMatch(/未提交的视频/)
    expect((caught as OpsdeckError).hint).toMatch(/--draft-policy discard/)
    expect(clickedDiscard).toBe(false)
  })

  it('显式 discard：点「不用了」清空草稿后继续', async () => {
    draftPresent = true
    const harness = makeTagHarness([])
    const page = await UploadPage.open(harness.channel, { draftPolicy: 'discard' })
    expect(page).toBeInstanceOf(UploadPage)
    expect(clickedDiscard).toBe(true)
    expect(draftPresent).toBe(false)
  })
})


describe('UploadPage.waitSubmitResult 未确认', () => {
  it('超时退 2，标明 submit 阶段与可能有站点副作用，提示先核对不要重投', async () => {
    const harness = makeTagHarness([])
    const page = new UploadPage(harness.channel)
    let caught: unknown
    try {
      await page.waitSubmitResult(0)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({
      code: 'PUBLISH_UNCONFIRMED',
      exitCode: 2,
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
    })
    expect((caught as OpsdeckError).hint).toMatch(/核对/)
    expect((caught as OpsdeckError).hint).toMatch(/不要直接重投/)
  })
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
      scheduleActive: null,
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
