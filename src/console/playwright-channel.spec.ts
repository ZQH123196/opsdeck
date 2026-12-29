/**
 * 通道实现的针对性单测：假页面、假会话、假连接。
 *
 * 不连真实 Chrome、不发网络请求。只锁三类行为：错误分类、坐标解析、应答捕获与取消。
 */

import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  connectOverCDP: vi.fn(),
}))

vi.mock('playwright', () => ({
  chromium: {
    connectOverCDP: mockState.connectOverCDP,
  },
}))

import { OpsdeckError } from '../errors.js'

import { createPlaywrightChannel } from './playwright-channel.js'

class FakeCdpSession extends EventEmitter {
  readonly sent: { method: string; params: unknown }[] = []
  private readonly handlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>()
  detached = false

  onSend(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
    this.handlers.set(method, handler)
  }

  async send(method: string, params?: unknown): Promise<unknown> {
    this.sent.push({ method, params })
    const handler = this.handlers.get(method)
    if (handler === undefined) return {}
    return await handler(params)
  }

  async detach(): Promise<void> {
    this.detached = true
  }

  methods(): string[] {
    return this.sent.map((entry) => entry.method)
  }
}

interface FakeResponse {
  url(): string
  status(): number
  request(): { postData(): string | null; method(): string }
  text(): Promise<string>
}

interface FixtureOptions {
  /** 页面当前的标签标识。可变，用来模拟页面被换掉。 */
  readonly targetId?: { value: string }
  readonly evaluate?: (expression: string) => Promise<unknown>
  readonly waitForResponse?: (
    predicate: (response: FakeResponse) => boolean,
    options?: { timeout?: number; signal?: AbortSignal },
  ) => Promise<FakeResponse>
}

function createFixture(options: FixtureOptions = {}) {
  const target = options.targetId ?? { value: 'page-1' }
  const sessions: FakeCdpSession[] = []
  const page = {
    context: () => context,
    isClosed: () => false,
    evaluate: vi.fn(async (expression: string) =>
      options.evaluate === undefined ? undefined : await options.evaluate(expression),
    ),
    goto: vi.fn(async () => null),
    waitForResponse: vi.fn(
      async (
        predicate: (response: FakeResponse) => boolean,
        waitOptions?: { timeout?: number; signal?: AbortSignal },
      ) => {
        if (options.waitForResponse === undefined) {
          throw new Error('没有登记应答等待处理器')
        }
        return await options.waitForResponse(predicate, waitOptions)
      },
    ),
  }
  const context = {
    pages: () => [page],
    cookies: async () => [{ name: 'SESSDATA', value: 'x' }],
    newCDPSession: async () => {
      const session = new FakeCdpSession()
      session.onSend('Target.getTargetInfo', () => ({ targetInfo: { targetId: target.value } }))
      session.onSend('Runtime.evaluate', () => ({ result: { value: 'complete' } }))
      sessions.push(session)
      return session
    },
  }
  const browser = {
    isConnected: () => true,
    close: vi.fn(async () => undefined),
    contexts: () => [context],
  }
  mockState.connectOverCDP.mockResolvedValue(browser)
  const channel = createPlaywrightChannel({
    browserUrl: 'ws://127.0.0.1:9357/devtools/browser/x',
    targetId: 'page-1',
  })
  return {
    channel,
    page,
    browser,
    context,
    target,
    sessions,
    /** 常驻会话：连接建立后最后建的那条。 */
    persistent: () => sessions.at(-1),
  }
}

beforeEach(() => {
  mockState.connectOverCDP.mockReset()
})

describe('错误分类', () => {
  it('页面断开归到 CDP_UNREACHABLE', async () => {
    const fixture = createFixture({
      evaluate: async () => {
        throw new Error('Target closed')
      },
    })
    await expect(fixture.channel.evaluate('1')).rejects.toMatchObject({
      code: 'CDP_UNREACHABLE',
    })
  })

  it('页面脚本报错归到 PAGE_NOT_READY', async () => {
    const fixture = createFixture({
      evaluate: async () => {
        throw new Error('ReferenceError: foo is not defined')
      },
    })
    await expect(fixture.channel.evaluate('foo')).rejects.toMatchObject({
      code: 'PAGE_NOT_READY',
    })
  })

  it('CDP 求值异常归到 PAGE_NOT_READY', async () => {
    const fixture = createFixture()
    await fixture.channel.evaluate('1')
    fixture.persistent()?.onSend('Runtime.evaluate', () => ({ exceptionDetails: { text: 'boom' } }))
    await expect(fixture.channel.evaluate('throw 1', false)).rejects.toMatchObject({
      code: 'PAGE_NOT_READY',
    })
  })

  it('页面身份不符时动作前直接失败', async () => {
    const fixture = createFixture()
    await fixture.channel.evaluate('1')
    fixture.target.value = 'page-other'
    await expect(fixture.channel.evaluate('2')).rejects.toMatchObject({
      code: 'PAGE_NOT_READY',
    })
  })

  it('关闭后动作直接报错', async () => {
    const fixture = createFixture()
    fixture.channel.close()
    await expect(fixture.channel.evaluate('1')).rejects.toMatchObject({
      code: 'CDP_UNREACHABLE',
    })
  })
})

describe('坐标解析', () => {
  it('合法点原样通过', async () => {
    const fixture = createFixture({ evaluate: async () => ({ x: 12.5, y: 34 }) })
    await expect(fixture.channel.rectOf('#x')).resolves.toEqual({ x: 12.5, y: 34 })
  })

  it('缺字段或非数字不算坐标', async () => {
    for (const value of [null, undefined, 'x', { x: 1 }, { x: '1', y: 2 }]) {
      const fixture = createFixture({ evaluate: async () => value })
      await expect(fixture.channel.rectOf('#x')).resolves.toBeNull()
    }
  })

  it('点击文本没找到坐标时返回 false', async () => {
    const fixture = createFixture({ evaluate: async () => null })
    await expect(fixture.channel.clickText('提交')).resolves.toBe(false)
  })
})

describe('应答捕获', () => {
  it('应答落地后交回状态、请求体与正文', async () => {
    const fixture = createFixture({
      waitForResponse: async () => ({
        url: () => 'https://example.test/api/submit',
        status: () => 200,
        request: () => ({ postData: () => '{"a":1}', method: () => 'POST' }),
        text: async () => '{"code":0}',
      }),
    })
    const waiter = fixture.channel.captureResponse((url) => url.includes('/api/submit'))
    await expect(waiter.answer).resolves.toEqual({
      url: 'https://example.test/api/submit',
      status: 200,
      requestBody: '{"a":1}',
      text: '{"code":0}',
    })
    const [predicate, waitOptions] = fixture.page.waitForResponse.mock.calls[0] as [
      (response: FakeResponse) => boolean,
      { timeout?: number },
    ]
    expect(waitOptions.timeout).toBeGreaterThan(0)
    const match = predicate({
      url: () => 'https://example.test/api/submit',
      status: () => 200,
      request: () => ({ postData: () => '', method: () => 'POST' }),
      text: async () => '',
    })
    expect(match).toBe(true)
  })

  it('没有请求体时请求体是空串', async () => {
    const fixture = createFixture({
      waitForResponse: async () => ({
        url: () => 'https://example.test/api/ping',
        status: () => 204,
        request: () => ({ postData: () => null, method: () => 'GET' }),
        text: async () => '',
      }),
    })
    const waiter = fixture.channel.captureResponse(() => true)
    await expect(waiter.answer).resolves.toMatchObject({ requestBody: '' })
  })

  it('应答体读不到即报错，不返回空串', async () => {
    const fixture = createFixture({
      waitForResponse: async () => ({
        url: () => 'https://example.test/api/ping',
        status: () => 200,
        request: () => ({ postData: () => '', method: () => 'GET' }),
        text: async () => {
          throw new Error('Response body is unavailable')
        },
      }),
    })
    const waiter = fixture.channel.captureResponse(() => true)
    await expect(waiter.answer).rejects.toMatchObject({
      code: 'PAGE_NOT_READY',
    })
  })

  it('取消会中止底层等待并让等待对象报取消', async () => {
    let capturedSignal: AbortSignal | undefined
    const fixture = createFixture({
      waitForResponse: async (_predicate, options) => {
        capturedSignal = options?.signal
        return await new Promise<FakeResponse>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
      },
    })
    const waiter = fixture.channel.captureResponse(() => true)
    const answered = waiter.answer.catch((error: unknown) => error)
    await vi.waitFor(() => {
      expect(capturedSignal).toBeDefined()
    })
    waiter.cancel()
    expect(capturedSignal?.aborted).toBe(true)
    const error = await answered
    expect(error).toBeInstanceOf(OpsdeckError)
    expect((error as OpsdeckError).message).toContain('取消')
  })

  it('超时后等待对象报等不到应答', async () => {
    const fixture = createFixture({
      waitForResponse: async (_predicate, options) => {
        return await new Promise<FakeResponse>((_resolve, reject) => {
          const timer = setTimeout(() => {
            const error = new Error('page.waitForResponse: Timeout 30ms exceeded.')
            error.name = 'TimeoutError'
            reject(error)
          }, 30)
          options?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
          })
        })
      },
    })
    const waiter = fixture.channel.captureResponse(() => true, 30)
    await expect(waiter.answer).rejects.toMatchObject({
      code: 'PAGE_NOT_READY',
    })
  })
})

describe('页面身份核对', () => {
  it('动作复用常驻 CDP 会话，不再每动作建拆临时会话', async () => {
    const fixture = createFixture()
    await fixture.channel.evaluate('1')
    const persistent = fixture.persistent()
    expect(persistent).toBeDefined()
    const createdAfterConnect = fixture.sessions.length
    const tempDetached = fixture.sessions[0]?.detached
    expect(tempDetached).toBe(true)
    await fixture.channel.evaluate('2')
    await fixture.channel.evaluate('3')
    expect(fixture.sessions.length).toBe(createdAfterConnect)
    expect(persistent?.detached).toBe(false)
    expect(
      persistent?.methods().filter((method: string) => method === 'Target.getTargetInfo').length,
    ).toBe(2)
  })
})
