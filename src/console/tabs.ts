/**
 * 标签页与窗口。
 *
 * 写操作一律在新标签页里做：从脏表单导航会触发站点的离开确认，把渲染进程卡死。
 * 每次从空白页开始，就不会碰到别人的页面。
 *
 * 开标签页走 `Target.createTarget` 且置 `background: true`。
 * HTTP 的 `/json/new` 会把新标签页切到前台，连带把最小化的窗口还原到桌面。
 *
 * 本文件是会话层的内部件，知道浏览器协议。对外的端口在 `ports.ts`，
 * 页面层、流程层、读采集层只依赖那个端口。
 */

import { OpsdeckError } from '../errors.js'
import { sleep } from '../util/poll.js'
import { requestJson } from '../util/http.js'

import { createPlaywrightChannel } from './playwright-channel.js'
import type { ConsoleChannel } from './ports.js'

export interface PageTarget {
  id: string
  type: string
  url: string
  webSocketDebuggerUrl?: string
}

export interface Tab {
  /** 本次标签页的通道。页面层、流程层、读采集层只认它。 */
  channel: ConsoleChannel
  targetId: string
  /** 该标签页所在浏览器的调试根地址。改窗口状态要用它。 */
  debugBase: string
}

export async function listPages(debugBase: string): Promise<PageTarget[]> {
  const targets = await requestJson<PageTarget[]>(`${debugBase}/json/list`)
  return targets.filter((target) => target.type === 'page')
}

interface BrowserVersion {
  webSocketDebuggerUrl?: string
}

/** 浏览器级调试端点地址。开页、关页、改窗口状态要用它，不能用页面级地址。 */
async function browserWebSocketUrl(debugBase: string): Promise<string> {
  const info = await requestJson<BrowserVersion>(`${debugBase}/json/version`, { timeoutMs: 10_000 })
  const url = info.webSocketDebuggerUrl
  if (!url) {
    throw new OpsdeckError('CDP_UNREACHABLE', '调试端口没有给出浏览器级连接地址。')
  }
  return url
}

/**
 * 在浏览器级端点上发一条命令。
 *
 * 只用于开页、关页、改窗口状态：这些命令不落在页面里，页面对象管不到。
 * 连接用完即关：它们是一次性动作，不值得占一条常驻连接。
 */
async function sendBrowserCommand(
  debugBase: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const url = await browserWebSocketUrl(debugBase)
  const socket = new WebSocket(url)
  try {
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new OpsdeckError('CDP_UNREACHABLE', `浏览器命令超时：${method}`))
      }, timeoutMs)
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ id: 1, method, params }))
      })
      socket.addEventListener('message', (event) => {
        const text = typeof event.data === 'string' ? event.data : String(event.data)
        const frame = JSON.parse(text) as Record<string, unknown>
        if (typeof frame['id'] !== 'number') return
        clearTimeout(timer)
        const error = frame['error']
        if (error !== undefined) {
          reject(
            new OpsdeckError('CDP_UNREACHABLE', `浏览器命令失败：${method}（${JSON.stringify(error)}）`),
          )
          return
        }
        const result = frame['result']
        resolve(typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {})
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new OpsdeckError('CDP_UNREACHABLE', `浏览器命令连接失败：${method}`))
      })
    })
  } finally {
    socket.close()
  }
}

/** 把某个标签页包成通道。标签页不存在时抛错。 */
async function openTabChannel(debugBase: string, targetId: string): Promise<ConsoleChannel> {
  const pages = await listPages(debugBase)
  if (!pages.some((page) => page.id === targetId)) {
    throw new OpsdeckError('CDP_UNREACHABLE', `标签页不存在：${targetId}`)
  }
  return createPlaywrightChannel({
    browserUrl: await browserWebSocketUrl(debugBase),
    targetId,
  })
}

/** 新开一个后台标签页。窗口保持最小化，也不抢用户正在看的标签页。 */
export async function openTab(debugBase: string, url = 'about:blank'): Promise<Tab> {
  const created = await sendBrowserCommand(debugBase, 'Target.createTarget', { url, background: true })
  const targetId = created['targetId']
  if (typeof targetId !== 'string') {
    throw new OpsdeckError('CDP_UNREACHABLE', '新标签页没有返回 targetId。')
  }
  try {
    const channel = await openTabChannel(debugBase, targetId)
    return { channel, targetId, debugBase }
  } catch (error: unknown) {
    await closeTab(debugBase, targetId).catch(() => undefined)
    throw error
  }
}

/** 复用第一个已有页面。登录判定用：它需要在用户已经打开的窗口里看 cookie。 */
export async function openExistingPage(debugBase: string, homeUrl: string): Promise<Tab> {
  const [first] = await listPages(debugBase)
  if (first === undefined) {
    return await openTab(debugBase, homeUrl)
  }
  const channel = await openTabChannel(debugBase, first.id)
  return { channel, targetId: first.id, debugBase }
}

export async function closeTab(debugBase: string, targetId: string): Promise<void> {
  try {
    await sendBrowserCommand(debugBase, 'Target.closeTarget', { targetId }, 10_000)
  } catch {
    // 标签页已经没了，或者连接被带走，都算关掉了。
  }
}

/** 把最小化的窗口还原并置前。人要在这里扫码登录。 */
export async function restoreWindow(tab: Tab): Promise<void> {
  await setWindowState(tab, 'normal')
}

/** 操作结束后把窗口收回。不占用户桌面。 */
export async function minimizeWindow(tab: Tab): Promise<void> {
  await setWindowState(tab, 'minimized')
}

async function setWindowState(tab: Tab, windowState: 'normal' | 'minimized'): Promise<void> {
  const windowInfo = await sendBrowserCommand(tab.debugBase, 'Browser.getWindowForTarget', {
    targetId: tab.targetId,
  })
  const windowId = windowInfo['windowId']
  if (typeof windowId !== 'number') return
  await sendBrowserCommand(tab.debugBase, 'Browser.setWindowBounds', {
    windowId,
    bounds: { windowState },
  })
}
