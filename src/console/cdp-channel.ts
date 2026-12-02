/**
 * 一条 CDP WebSocket 连接。
 *
 * 请求按 id 配对，其余帧当事件留档。抓提交报文时要用事件。
 * 所有页面操作都落在这里：算坐标、点击、写值、插入文本、按键。
 */

import { OpsdeckError } from '../errors.js'

export interface CdpEventFrame {
  method: string
  params?: Record<string, unknown>
}

export interface CdpPoint {
  x: number
  y: number
}

export interface CdpCookie {
  name: string
  value: string
}

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface EventWaiter {
  method: string
  resolve: (frame: CdpEventFrame) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const EVENT_BUFFER_LIMIT = 500
const EVENT_BUFFER_TRIM = 100
const CLICK_SEQUENCE = ['mouseMoved', 'mousePressed', 'mouseReleased'] as const

export class CdpChannel {
  private readonly socket: WebSocket
  private readonly pending = new Map<number, PendingRequest>()
  private readonly waiters: EventWaiter[] = []
  private readonly events: CdpEventFrame[] = []
  private nextId = 0
  private closed = false

  private constructor(socket: WebSocket) {
    this.socket = socket
    socket.addEventListener('message', (event) => this.handleMessage(event.data))
    socket.addEventListener('close', () => this.handleClose())
    socket.addEventListener('error', () => this.handleClose())
  }

  static async connect(webSocketDebuggerUrl: string, timeoutMs = 10_000): Promise<CdpChannel> {
    const socket = new WebSocket(webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close()
        reject(new OpsdeckError('CDP_UNREACHABLE', `连不上调试端口：${webSocketDebuggerUrl}`))
      }, timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new OpsdeckError('CDP_UNREACHABLE', `连不上调试端口：${webSocketDebuggerUrl}`))
      })
    })
    return new CdpChannel(socket)
  }

  get recordedEvents(): readonly CdpEventFrame[] {
    return this.events
  }

  async send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    if (this.closed) {
      throw new OpsdeckError('CDP_UNREACHABLE', `调试连接已断开：${method}`)
    }
    this.nextId += 1
    const id = this.nextId
    const payload = JSON.stringify({ id, method, params })
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new OpsdeckError('CDP_UNREACHABLE', `CDP 超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
    this.socket.send(payload)
    return await promise
  }

  /** 等一条 CDP 事件。先查留档，再等新帧。 */
  async waitEvent(method: string, timeoutMs = 30_000): Promise<CdpEventFrame> {
    const index = this.events.findIndex((event) => event.method === method)
    if (index >= 0) {
      const [frame] = this.events.splice(index, 1)
      return frame as CdpEventFrame
    }
    return await new Promise<CdpEventFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const position = this.waiters.findIndex((waiter) => waiter.timer === timer)
        if (position >= 0) this.waiters.splice(position, 1)
        reject(new OpsdeckError('CDP_UNREACHABLE', `等不到 CDP 事件：${method}`))
      }, timeoutMs)
      this.waiters.push({ method, resolve, reject, timer })
    })
  }

  async evaluate(expression: string, awaitPromise = true): Promise<unknown> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    })
    const exception = result['exceptionDetails']
    if (exception !== undefined) {
      throw new OpsdeckError('PAGE_NOT_READY', `页面脚本报错：${JSON.stringify(exception)}`)
    }
    const remote = result['result'] as Record<string, unknown> | undefined
    return remote?.['value']
  }

  async waitReady(timeoutMs = 30_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      let state: unknown
      try {
        state = await this.evaluate('document.readyState', false)
      } catch {
        state = undefined
      }
      if (state === 'complete') return true
      await sleep(200)
    }
    return false
  }

  async navigate(url: string, timeoutMs = 30_000): Promise<void> {
    await this.send('Page.navigate', { url })
    await this.waitReady(timeoutMs)
  }

  async bodyText(): Promise<string> {
    const text = await this.evaluate("document.body ? document.body.innerText : ''")
    return typeof text === 'string' ? text : ''
  }

  async cookies(url: string): Promise<CdpCookie[]> {
    const result = await this.send('Network.getCookies', { urls: [url] })
    const cookies = result['cookies']
    return Array.isArray(cookies) ? (cookies as CdpCookie[]) : []
  }

  /** 元素中心的视口坐标。元素不存在或不可见时返回 null。 */
  async rectOf(selector: string): Promise<CdpPoint | null> {
    const point = await this.evaluate(
      '(() => {' +
        `  const el = document.querySelector(${JSON.stringify(selector)});` +
        '  if (!el) return null;' +
        "  el.scrollIntoView({ block: 'center', inline: 'center' });" +
        '  const r = el.getBoundingClientRect();' +
        '  if (r.width <= 0 || r.height <= 0) return null;' +
        '  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };' +
        '})()',
    )
    if (point === null || typeof point !== 'object') return null
    const { x, y } = point as { x?: unknown; y?: unknown }
    if (typeof x !== 'number' || typeof y !== 'number') return null
    return { x, y }
  }

  /** 按真实鼠标事件点击。自定义组件只认 pointer 与 mouse 事件，不认 el.click()。 */
  async click(selector: string): Promise<boolean> {
    const point = await this.rectOf(selector)
    if (point === null) return false
    await this.dispatchClick(point)
    return true
  }

  /** 按可见文本点击最小匹配元素。用于下拉选项这类没有稳定类名的控件。 */
  async clickText(text: string): Promise<boolean> {
    const point = await this.evaluate(
      '(() => {' +
        `  const target = ${JSON.stringify(text)};` +
        "  const nodes = [...document.querySelectorAll('li,div,span,button,a,p')];" +
        '  let best = null;' +
        '  for (const exact of [true, false]) {' +
        '    for (const el of nodes) {' +
        "      const value = (el.innerText || '').trim();" +
        '      if (exact ? value !== target : !value.includes(target)) continue;' +
        "      el.scrollIntoView({ block: 'center', inline: 'center' });" +
        '      const r = el.getBoundingClientRect();' +
        '      if (r.width <= 0 || r.height <= 0) continue;' +
        '      if (best === null || r.width * r.height < best.w * best.h) {' +
        '        best = { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };' +
        '      }' +
        '    }' +
        '    if (best !== null) break;' +
        '  }' +
        '  return best;' +
        '})()',
    )
    if (point === null || typeof point !== 'object') return false
    const { x, y } = point as { x?: unknown; y?: unknown }
    if (typeof x !== 'number' || typeof y !== 'number') return false
    await this.dispatchClick({ x, y })
    return true
  }

  /** 写输入框。受控组件必须走原生 setter 再派发事件。 */
  async setValue(selector: string, value: string): Promise<boolean> {
    const result = await this.evaluate(
      '(() => {' +
        `  const el = document.querySelector(${JSON.stringify(selector)});` +
        '  if (!el) return false;' +
        '  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;' +
        "  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;" +
        `  setter.call(el, ${JSON.stringify(value)});` +
        "  el.dispatchEvent(new Event('input', { bubbles: true }));" +
        "  el.dispatchEvent(new Event('change', { bubbles: true }));" +
        '  return true;' +
        '})()',
    )
    return result === true
  }

  /** 给页面上的文件输入框塞文件。Chrome 只收 Windows 侧绝对路径。 */
  async setFileInput(selector: string, windowsPaths: string[]): Promise<boolean> {
    const document = await this.send('DOM.getDocument', { depth: 1 })
    const root = document['root'] as Record<string, unknown> | undefined
    const rootNodeId = root?.['nodeId']
    if (typeof rootNodeId !== 'number') return false
    const found = await this.send('DOM.querySelector', { nodeId: rootNodeId, selector })
    const nodeId = found['nodeId']
    if (typeof nodeId !== 'number' || nodeId === 0) return false
    await this.send('DOM.setFileInputFiles', { nodeId, files: windowsPaths })
    return true
  }

  /** 往当前焦点写文本。富文本编辑器只认真实输入。 */
  async insertText(text: string): Promise<void> {
    if (text === '') return
    await this.send('Input.insertText', { text })
  }

  async pressKey(key: string, code: string, virtualKeyCode: number): Promise<void> {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
      })
    }
  }

  close(): void {
    this.closed = true
    this.socket.close()
    this.failAll(new OpsdeckError('CDP_UNREACHABLE', '调试连接已关闭'))
  }

  private async dispatchClick(point: CdpPoint): Promise<void> {
    for (const type of CLICK_SEQUENCE) {
      await this.send('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      })
    }
  }

  private handleMessage(raw: unknown): void {
    const text = typeof raw === 'string' ? raw : String(raw)
    const frame = JSON.parse(text) as Record<string, unknown>
    const id = frame['id']
    if (typeof id === 'number') {
      const pending = this.pending.get(id)
      if (pending === undefined) return
      this.pending.delete(id)
      clearTimeout(pending.timer)
      const error = frame['error']
      if (error !== undefined) {
        pending.reject(new OpsdeckError('PAGE_NOT_READY', `CDP 报错：${JSON.stringify(error)}`))
        return
      }
      const result = frame['result']
      pending.resolve(typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {})
      return
    }
    const method = frame['method']
    if (typeof method !== 'string') return
    const eventFrame: CdpEventFrame = { method }
    const params = frame['params']
    if (typeof params === 'object' && params !== null) {
      eventFrame.params = params as Record<string, unknown>
    }
    const waiterIndex = this.waiters.findIndex((waiter) => waiter.method === method)
    if (waiterIndex >= 0) {
      const [waiter] = this.waiters.splice(waiterIndex, 1)
      if (waiter !== undefined) {
        clearTimeout(waiter.timer)
        waiter.resolve(eventFrame)
      }
      return
    }
    this.events.push(eventFrame)
    if (this.events.length > EVENT_BUFFER_LIMIT) {
      this.events.splice(0, EVENT_BUFFER_TRIM)
    }
  }

  private handleClose(): void {
    if (this.closed) return
    this.closed = true
    this.failAll(new OpsdeckError('CDP_UNREACHABLE', '调试连接已断开'))
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
  }
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
