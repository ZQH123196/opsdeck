/**
 * 调试端点级命令的离线单测：假 WebSocket 与本地回环端口，不连真实调试端点。
 */

import { createServer } from 'node:http'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { browserWebSocketUrl, sendBrowserCommand } from './browser-cdp.js'

class FakeSocket {
  static instances: FakeSocket[] = []
  static mode: 'result' | 'error' | 'socket-error' | 'silent' = 'result'
  readonly url: string
  closed = false
  private readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>()

  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
    queueMicrotask(() => this.emit('open', {}))
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    const existing = this.listeners.get(type) ?? []
    existing.push(listener)
    this.listeners.set(type, existing)
  }

  send(payload: string): void {
    void payload
    if (FakeSocket.mode === 'result') {
      this.emit('message', { data: JSON.stringify({ id: 1, result: { ok: true } }) })
      return
    }
    if (FakeSocket.mode === 'error') {
      this.emit('message', { data: JSON.stringify({ id: 1, error: { code: -1, message: 'bad' } }) })
      return
    }
    if (FakeSocket.mode === 'socket-error') {
      this.emit('error', {})
    }
  }

  close(): void {
    this.closed = true
  }

  private emit(type: string, event: { data?: unknown }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

async function withVersionBody<T>(body: unknown, run: (debugBase: string) => Promise<T>): Promise<T> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  try {
    return await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

beforeEach(() => {
  FakeSocket.instances = []
  FakeSocket.mode = 'result'
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('browserWebSocketUrl', () => {
  it('从调试端点读出连接地址', async () => {
    const url = await withVersionBody(
      { webSocketDebuggerUrl: 'ws://127.0.0.1:9357/devtools/browser/x' },
      (debugBase) => browserWebSocketUrl(debugBase),
    )
    expect(url).toBe('ws://127.0.0.1:9357/devtools/browser/x')
  })

  it('地址缺失时直接报 CDP_UNREACHABLE', async () => {
    await expect(
      withVersionBody({ Browser: 'Chrome/158' }, (debugBase) => browserWebSocketUrl(debugBase)),
    ).rejects.toMatchObject({ code: 'CDP_UNREACHABLE' })
  })
})

describe('sendBrowserCommand', () => {
  const directUrl = 'ws://127.0.0.1:9357/devtools/browser/x'

  it('交回命令返回值并在用完后关连接', async () => {
    const result = await sendBrowserCommand(directUrl, 'Target.createTarget', { url: 'about:blank' })
    expect(result).toEqual({ ok: true })
    expect(FakeSocket.instances[0]?.closed).toBe(true)
  })

  it('协议错误归到 CDP_UNREACHABLE', async () => {
    FakeSocket.mode = 'error'
    await expect(sendBrowserCommand(directUrl, 'Browser.close')).rejects.toMatchObject({
      code: 'CDP_UNREACHABLE',
    })
    expect(FakeSocket.instances[0]?.closed).toBe(true)
  })

  it('连接失败归到 CDP_UNREACHABLE', async () => {
    FakeSocket.mode = 'socket-error'
    await expect(sendBrowserCommand(directUrl, 'Browser.close')).rejects.toMatchObject({
      code: 'CDP_UNREACHABLE',
    })
  })

  it('超时归到 CDP_UNREACHABLE', async () => {
    FakeSocket.mode = 'silent'
    await expect(sendBrowserCommand(directUrl, 'Browser.close', {}, 20)).rejects.toMatchObject({
      code: 'CDP_UNREACHABLE',
    })
  })
})
