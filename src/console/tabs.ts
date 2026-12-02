/**
 * 标签页与窗口。
 *
 * 写操作一律在新标签页里做：从脏表单导航会触发站点的离开确认，把渲染进程卡死。
 * 每次从空白页开始，就不会碰到别人的页面。
 */

import { OpsdeckError } from '../errors.js'
import { requestJson, requestText } from '../util/http.js'

import { CdpChannel } from './cdp-channel.js'

export interface PageTarget {
  id: string
  type: string
  url: string
  webSocketDebuggerUrl?: string
}

export interface Tab {
  channel: CdpChannel
  targetId: string
}

export async function listPages(debugBase: string): Promise<PageTarget[]> {
  const targets = await requestJson<PageTarget[]>(`${debugBase}/json/list`)
  return targets.filter((target) => target.type === 'page')
}

/** 新开一个标签页，不碰用户已有的页面。 */
export async function openTab(debugBase: string, url = 'about:blank'): Promise<Tab> {
  const target = await requestJson<PageTarget>(`${debugBase}/json/new?${url}`, { method: 'PUT', timeoutMs: 15_000 })
  const webSocketDebuggerUrl = target.webSocketDebuggerUrl
  if (!webSocketDebuggerUrl) {
    throw new OpsdeckError('CDP_UNREACHABLE', '新标签页没有 webSocketDebuggerUrl。')
  }
  return { channel: await CdpChannel.connect(webSocketDebuggerUrl), targetId: target.id }
}

/** 复用第一个已有页面。登录判定用：它需要在用户已经打开的窗口里看 cookie。 */
export async function openExistingPage(debugBase: string, homeUrl: string): Promise<Tab> {
  const pages = await listPages(debugBase)
  const [first] = pages
  if (first !== undefined && first.webSocketDebuggerUrl) {
    return { channel: await CdpChannel.connect(first.webSocketDebuggerUrl), targetId: first.id }
  }
  return await openTab(debugBase, homeUrl)
}

export async function closeTab(debugBase: string, targetId: string): Promise<void> {
  await requestText(`${debugBase}/json/close/${targetId}`)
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
  const result = await tab.channel.send('Browser.getWindowForTarget', { targetId: tab.targetId })
  const windowId = result['windowId']
  if (typeof windowId !== 'number') return
  await tab.channel.send('Browser.setWindowBounds', { windowId, bounds: { windowState } })
}
