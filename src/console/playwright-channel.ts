/**
 * 浏览器通道：Playwright over CDP。
 *
 * 三条站点事实决定了本文件的形状：
 *
 * 1. 点击必须走真实鼠标事件。自定义组件只认 pointer 与 mouse 事件，不认 `el.click()`。
 * 2. 富文本编辑器只认真实输入与真实按键：改 `value` 不会更新站点状态。
 * 3. 文件输入只收浏览器所在平台的绝对路径。这里只负责把路径交给浏览器。
 *
 * 关于自动等待：本文件不用 `locator.click()`。它的「元素稳定」判据靠连续两帧几何比对，
 * 帧由 `requestAnimationFrame` 驱动。专用 Chrome 的窗口全程最小化，Chromium 会按后台标签
 * 处理、停止派帧，判据不返回。所以点击由调用方给坐标，本文件只负责发事件。
 *
 * 关于抓报文：Playwright 的应答等待必须在动作之前注册。端口把这件事包成
 * `captureResponse`：调用方先登记，再触发动作，最后取应答。
 */

import { chromium } from 'playwright'
import type { Browser, BrowserContext, CDPSession, Page, Response } from 'playwright'
import { OpsdeckError } from '../errors.js'
import { pollUntil } from '../util/poll.js'
import type {
  ConsoleChannel,
  PageCookie,
  PagePoint,
  ResponseCapture,
  ResponseMatcher,
  ResponseWaiter,
} from './ports.js'

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000
const DEFAULT_CAPTURE_TIMEOUT_MS = 30_000
const WAIT_READY_POLL_MS = 200
const CDP_CONNECT_TIMEOUT_MS = 20_000

/** 一条连接：浏览器、页面、CDP 会话。 */
interface Connection {
  readonly browser: Browser
  readonly context: BrowserContext
  readonly page: Page
  readonly session: CDPSession
}

/**
 * 会话层内部子接口：能交出 Playwright 上下文的通道。
 *
 * 只有装内嵌 MCP 时才用 `context()`。它不走公共端口，页面层、流程层、读采集层看不到它。
 */
export interface PlaywrightBackedChannel extends ConsoleChannel {
  context(): Promise<BrowserContext>
}

export interface PlaywrightChannelOptions {
  /** 浏览器级 CDP 地址，形如 `ws://127.0.0.1:9333/devtools/browser/<id>`。 */
  readonly browserUrl: string
  /** 本通道要驱动的页面标签标识。 */
  readonly targetId: string
  readonly navigationTimeoutMs?: number
}

/**
 * 建通道。首次调用任一动作时才连接：构造通道本身不碰网络。
 */
export function createPlaywrightChannel(options: PlaywrightChannelOptions): PlaywrightBackedChannel {
  return new PlaywrightConsoleChannel(options)
}

class PlaywrightConsoleChannel implements PlaywrightBackedChannel {
  private readonly options: PlaywrightChannelOptions
  private connection: Connection | undefined
  private connecting: Promise<Connection> | undefined
  private closed = false

  constructor(options: PlaywrightChannelOptions) {
    this.options = options
  }

  async evaluate(expression: string, awaitPromise = true): Promise<unknown> {
    const connection = await this.connect()
    try {
      // `awaitPromise` 为假时走 CDP 直发：Playwright 的 evaluate 一定等 Promise 落地。
      if (awaitPromise) {
        return await connection.page.evaluate(expression)
      }
      const response = await connection.session.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: false,
      })
      return readEvaluateValue(response)
    } catch (error: unknown) {
      if (isDisconnected(error)) {
        this.connection = undefined
        throw new OpsdeckError('CDP_UNREACHABLE', `页面已断开：${describeCause(error)}`)
      }
      throw new OpsdeckError('PAGE_NOT_READY', `页面脚本报错：${describeCause(error)}`)
    }
  }

  async waitReady(timeoutMs = 30_000): Promise<boolean> {
    if (timeoutMs <= 0) return false
    const outcome = await pollUntil({
      timeoutMs,
      intervalMs: WAIT_READY_POLL_MS,
      check: async () => {
        let state: unknown
        try {
          state = await this.evaluate('document.readyState', false)
        } catch (error: unknown) {
          // 只吞导航期执行上下文被销毁这一类：它不是失败，是还没就绪。
          if (!isExecutionContextGone(error)) throw error
          state = undefined
        }
        return state === 'complete' ? true : undefined
      },
    })
    return outcome.status === 'matched'
  }

  async navigate(url: string, timeoutMs = 30_000): Promise<void> {
    const connection = await this.connect()
    await connection.page.goto(url, {
      timeout: timeoutMs || DEFAULT_NAVIGATION_TIMEOUT_MS,
      waitUntil: 'load',
    })
    await this.waitReady(timeoutMs)
  }

  async cookies(url: string): Promise<PageCookie[]> {
    const connection = await this.connect()
    const cookies = await connection.context.cookies(url)
    return cookies.map((cookie) => ({ name: cookie.name, value: cookie.value }))
  }

  async rectOf(selector: string): Promise<PagePoint | null> {
    const point = await this.evaluate(BUILD_RECT_SCRIPT(selector))
    return parsePoint(point)
  }

  async click(selector: string): Promise<boolean> {
    const point = await this.rectOf(selector)
    if (point === null) return false
    await this.clickPoint(point)
    return true
  }

  async clickText(text: string): Promise<boolean> {
    const point = await this.evaluate(BUILD_CLICK_TEXT_SCRIPT(text))
    const parsed = parsePoint(point)
    if (parsed === null) return false
    await this.clickPoint(parsed)
    return true
  }

  /** 在坐标上点一下。给页面层与「按文本找控件」的路径共用。 */
  async clickPoint(point: PagePoint): Promise<void> {
    const connection = await this.connect()
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'] as const) {
      await connection.session.send('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      })
    }
  }

  /** 把鼠标移到坐标上。只发移动事件，不按任何键。 */
  async hoverPoint(point: PagePoint): Promise<void> {
    const connection = await this.connect()
    await connection.session.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: point.x,
      y: point.y,
      button: 'none',
      clickCount: 0,
    })
  }

  async setValue(selector: string, value: string): Promise<boolean> {
    const created = await this.evaluate(BUILD_SET_VALUE_SCRIPT(selector, value))
    return created === true
  }

  async setFileInput(selector: string, paths: string[]): Promise<boolean> {
    const connection = await this.connect()
    // 文件路径是浏览器所在平台（Windows）的路径。Playwright 的 setInputFiles 在
    // WSL 侧先 stat 本地路径，再用同一路径发给浏览器，跨平台时行不通。这里直发
    // DOM.setFileInputFiles，把浏览器路径原样交给 CDP。
    const found = await connection.session.send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
    })
    const objectId = found.result.objectId
    if (typeof objectId !== 'string') return false
    await connection.session.send('DOM.setFileInputFiles', { objectId, files: paths })
    return true
  }

  async insertText(text: string): Promise<void> {
    if (text === '') return
    const connection = await this.connect()
    await connection.session.send('Input.insertText', { text })
  }

  async pressKey(key: string, code: string, virtualKeyCode: number, modifiers = 0): Promise<void> {
    const connection = await this.connect()
    for (const type of ['keyDown', 'keyUp'] as const) {
      await connection.session.send('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
        modifiers,
      })
    }
  }

  captureResponse(matcher: ResponseMatcher, timeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS): ResponseWaiter {
    const controller = new AbortController()
    let settled = false
    let rejectOuter: ((error: unknown) => void) | undefined
    const answer = new Promise<ResponseCapture>((resolve, reject) => {
      rejectOuter = reject
      // 登记即挂上处理函数：失败不会变成无人领取的异常，登记也不会晚于动作。
      void this.waitForResponse(matcher, timeoutMs, controller.signal).then(
        (capture) => {
          if (settled) return
          settled = true
          resolve(capture)
        },
        (error: unknown) => {
          if (settled) return
          settled = true
          reject(error)
        },
      )
    })
    return {
      answer,
      cancel: () => {
        if (settled) return
        settled = true
        // 中止底层等待：不给被取消的分支留悬空监听。
        controller.abort()
        rejectOuter?.(new OpsdeckError('PAGE_NOT_READY', '应答等待已取消'))
      },
    }
  }

  /**
   * 交出已接好的浏览器上下文。内嵌 MCP 用它。
   *
   * 判据：MCP 必须与命令面是同一条连接上的同一个上下文。
   * 另开一条连接去取上下文，关它的时候会把上下文一起清掉。
   */
  async context(): Promise<BrowserContext> {
    const connection = await this.connect()
    return connection.context
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const connection = this.connection
    this.connection = undefined
    void connection?.browser.close().catch(() => undefined)
  }

  /**
   * 等一条匹配的应答，并把它对应的请求体一起读回来。
   *
   * 运行记录要留提交报文：请求体只能从请求取，应答体只能从应答取。
   * 应答对象自己持有对应的请求，所以单等应答就够，不用再并行等一条独立的请求事件。
   * 超时与取消走同一个信号，底层等待会随之中止，不留悬空监听。
   */
  private async waitForResponse(
    matcher: ResponseMatcher,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<ResponseCapture> {
    const connection = await this.connect()
    let response: Response
    try {
      response = await connection.page.waitForResponse(
        (candidate) => matcher(candidate.url(), candidate.request().method()),
        { timeout: timeoutMs, signal },
      )
    } catch (error: unknown) {
      if (error instanceof OpsdeckError) throw error
      if (isWaitInterrupted(error)) {
        throw new OpsdeckError(
          'PAGE_NOT_READY',
          signal.aborted ? '应答等待已取消' : `等不到匹配的应答（${timeoutMs}ms）`,
        )
      }
      throw error
    }
    let text = ''
    try {
      text = await response.text()
    } catch (error: unknown) {
      // 应答体读不到就是读不到。返回空串会让调用方把「没应答」与「应答读不懂」混起来。
      throw new OpsdeckError(
        'PAGE_NOT_READY',
        `拿不到应答体：${response.url()}（${describeCause(error)}）`,
      )
    }
    return {
      url: response.url(),
      status: response.status(),
      requestBody: response.request().postData() ?? '',
      text,
    }
  }

  /** 每次动作前确认页面仍是本次会话绑定的那一页。 */
  private async assertPageIdentity(connection: Connection): Promise<void> {
    // 复用常驻 CDP 会话：每次动作都建拆临时会话纯属往返。
    const actual = await readSessionTargetId(connection.session)
    if (actual !== this.options.targetId) {
      throw new OpsdeckError(
        'PAGE_NOT_READY',
        `当前页面已不是本次会话的页面：期望标签 ${this.options.targetId}，实际 ${actual ?? '读不到'}。不恢复，直接报错。`,
      )
    }
  }

  /**
   * 拿一条可用连接，并确认页面仍是本次会话绑定的那一页。
   *
   * 判据：每次动作前比对。MCP 把页面换掉时，命令必须立刻停。
   */
  private async connect(): Promise<Connection> {
    if (this.closed) {
      throw new OpsdeckError('CDP_UNREACHABLE', '调试连接已关闭')
    }
    const existing = this.connection
    if (existing !== undefined && existing.browser.isConnected() && !existing.page.isClosed()) {
      await this.assertPageIdentity(existing)
      return existing
    }
    const connecting = this.connecting
    if (connecting !== undefined) return await connecting
    const promise = this.openConnection()
    this.connecting = promise
    try {
      return await promise
    } finally {
      this.connecting = undefined
    }
  }

  private async openConnection(): Promise<Connection> {
    const browser = await chromium.connectOverCDP(this.options.browserUrl, {
      timeout: CDP_CONNECT_TIMEOUT_MS,
    })
    try {
      const page = await this.findPage(browser)
      const session = await page.context().newCDPSession(page)
      const connection: Connection = { browser, context: page.context(), page, session }
      this.connection = connection
      return connection
    } catch (error: unknown) {
      await browser.close().catch(() => undefined)
      throw new OpsdeckError(
        'CDP_UNREACHABLE',
        `接入标签页失败：${describeCause(error)}`,
      )
    }
  }

  /** 按标签标识找本次要驱动的页面。找不到就是找不到，不退回别的页面。 */
  private async findPage(browser: Browser): Promise<Page> {
    const [context] = browser.contexts()
    if (context === undefined) {
      throw new Error('连接的浏览器没有任何上下文')
    }
    for (const page of context.pages()) {
      if ((await readTargetId(context, page)) === this.options.targetId) {
        return page
      }
    }
    throw new Error(
      `浏览器里找不到本次会话的页面：期望标签 ${this.options.targetId}`,
    )
  }
}

/** 元素中心的视口坐标。元素不存在或不可见时返回 null。 */
function BUILD_RECT_SCRIPT(selector: string): string {
  return `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`
}

/** 按可见文本找最小匹配元素的中心。先精确匹配，再包含匹配。 */
function BUILD_CLICK_TEXT_SCRIPT(text: string): string {
  return `(() => {
  const target = ${JSON.stringify(text)};
  const nodes = [...document.querySelectorAll('li,div,span,button,a,p')];
  let best = null;
  for (const exact of [true, false]) {
    for (const el of nodes) {
      const value = (el.innerText || '').trim();
      if (exact ? value !== target : !value.includes(target)) continue;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (best === null || r.width * r.height < best.w * best.h) {
        best = { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
      }
    }
    if (best !== null) break;
  }
  return best;
})()`
}

/** 写输入框。受控组件必须走原生 setter 再派发事件。 */
function BUILD_SET_VALUE_SCRIPT(selector: string, value: string): string {
  return `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`
}

function readEvaluateValue(response: Record<string, unknown>): unknown {
  const exception = response['exceptionDetails']
  if (exception !== undefined) {
    throw new OpsdeckError('PAGE_NOT_READY', `页面脚本报错：${JSON.stringify(exception)}`)
  }
  const remote = response['result'] as Record<string, unknown> | undefined
  return remote?.['value']
}

function parsePoint(value: unknown): PagePoint | null {
  if (value === null || typeof value !== 'object') return null
  const { x, y } = value as { x?: unknown; y?: unknown }
  if (typeof x !== 'number' || typeof y !== 'number') return null
  return { x, y }
}

function isDisconnected(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    message.includes('Target closed') ||
    message.includes('has been closed') ||
    message.includes('Browser closed')
  )
}

/**
 * 失败是否只是「导航把执行上下文销毁了」。
 *
 * 这只发生在导航过程中，它不是失败，是还没就绪。
 * 其它错误一律不吞：把「页面断了」当成「还没就绪」，会让上层无限等下去。
 */
function isExecutionContextGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    message.includes('Execution context was destroyed') ||
    message.includes('Cannot find context with specified id')
  )
}

function describeCause(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 读某个常驻 CDP 会话所绑定页面的标签标识。读不到返回 undefined，不猜。 */
async function readSessionTargetId(session: CDPSession): Promise<string | undefined> {
  try {
    const info = (await session.send('Target.getTargetInfo')) as {
      readonly targetInfo?: { readonly targetId?: unknown }
    }
    const id = info.targetInfo?.targetId
    return typeof id === 'string' ? id : undefined
  } catch {
    return undefined
  }
}

/** 遍历多页时找某一页的标签标识。只在这里建一条短期会话，用完即卸。 */
async function readTargetId(context: BrowserContext, page: Page): Promise<string | undefined> {
  let session: CDPSession | undefined
  try {
    session = await context.newCDPSession(page)
    return await readSessionTargetId(session)
  } catch {
    return undefined
  } finally {
    await session?.detach().catch(() => undefined)
  }
}

/** 等待被超时或信号中止打断。 */
function isWaitInterrupted(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    message.includes('Timeout') ||
    message.includes('aborted') ||
    message.includes('Target closed')
  )
}
