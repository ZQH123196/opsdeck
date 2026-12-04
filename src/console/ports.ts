/**
 * 会话层端口。
 *
 * 页面层、流程层、读采集层只依赖这里的接口，不依赖具体的浏览器实现。
 * 端口只暴露行为级方法：导航、求值、点击、写值、塞文件、按键、等就绪、读 cookie、读坐标。
 *
 * 刻意不暴露 `send(method, params)` 与 `waitEvent(method)`：
 * 那是浏览器协议的形状。抓报文这类需求要用「等某个应答」，不用「等某条事件」。
 */

import type { BrowserContext } from 'playwright'

export interface PagePoint {
  x: number
  y: number
}

export interface PageCookie {
  name: string
  value: string
}

/** 已登记的应答等待。 */
export interface ResponseWaiter {
  /** 匹配的应答落地后给出它。超时或取消时抛 `OpsdeckError`。 */
  readonly answer: Promise<ResponseCapture>
  /** 不再等。用于这次动作没有触发的路径。 */
  cancel(): void
}

/**
 * 一次动作的请求与应答。
 *
 * 抓提交报文要用到两边：请求体里有站点收到的内容，应答体里有站点的判定。
 */
export interface ResponseCapture {
  readonly url: string
  readonly status: number
  /** 对应的请求体。没有请求体时是空串。 */
  readonly requestBody: string
  /** 应答正文。读不到即抛错，不返回空串。 */
  readonly text: string
}

/** 等应答的条件：只给判据，不给协议。 */
export type ResponseMatcher = (url: string, method: string) => boolean

export interface ConsoleChannel {
  /**
   * 交出已接好的浏览器上下文。
   *
   * 只有内嵌 MCP 用它：MCP 与命令面必须是同一条连接上的同一个上下文。
   * 页面层、流程层、读采集层不调它。
   */
  context(): Promise<BrowserContext>
  /** 在页面里求值。`awaitPromise` 为假时不等 Promise 落地。 */
  evaluate(expression: string, awaitPromise?: boolean): Promise<unknown>
  /** 等到文档就绪。超时返回 false。 */
  waitReady(timeoutMs?: number): Promise<boolean>
  /** 导航到地址，并等到文档就绪。 */
  navigate(url: string, timeoutMs?: number): Promise<void>
  /** 读当前页面的 cookie。 */
  cookies(url: string): Promise<PageCookie[]>
  /** 元素中心的视口坐标。元素不存在或不可见时返回 null。 */
  rectOf(selector: string): Promise<PagePoint | null>
  /** 按真实鼠标事件点击。选择器匹配不到时返回 false。 */
  click(selector: string): Promise<boolean>
  /** 在视口坐标上点一下。部分控件只能按坐标点，选择器找不到它。 */
  clickPoint(point: PagePoint): Promise<void>
  /** 把鼠标移到视口坐标上。隐藏控件要先悬停才会显示。 */
  hoverPoint(point: PagePoint): Promise<void>
  /** 按可见文本点击最小匹配元素。用于没有稳定类名的控件。 */
  clickText(text: string): Promise<boolean>
  /** 写输入框。受控组件要能看到组件状态被更新。 */
  setValue(selector: string, value: string): Promise<boolean>
  /** 给文件输入框塞文件。路径必须是浏览器所在平台的绝对路径。 */
  setFileInput(selector: string, paths: string[]): Promise<boolean>
  /** 往当前焦点插入文本。富文本编辑器只认真实输入。 */
  insertText(text: string): Promise<void>
  /** 按键。`virtualKeyCode` 是 Windows 虚拟键码。 */
  pressKey(key: string, code: string, virtualKeyCode: number, modifiers?: number): Promise<void>
  /**
   * 在动作之前登记一个应答等待。
   *
   * 判据：注册必须在触发动作之前。事后注册会漏掉已经发生的应答。
   * 取消它用于「这次没触发这个动作」的路径：不取消就会留下一个无人 await 的等待。
   */
  captureResponse(matcher: ResponseMatcher, timeoutMs?: number): ResponseWaiter
  /** 关掉连接。不关浏览器。 */
  close(): void
}
