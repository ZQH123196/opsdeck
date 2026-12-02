/**
 * 标签页与窗口。
 *
 * 写操作一律在新标签页里做：从脏表单导航会触发站点的离开确认，把渲染进程卡死。
 * 每次从空白页开始，就不会碰到别人的页面。
 *
 * 开标签页走 Target.createTarget 且置 background=true。
 * HTTP 的 /json/new 会把新标签页切到前台，连带把最小化的窗口还原到桌面。
 */

import { OpsdeckError } from '../errors.js'
import { sleep } from '../util/poll.js'
import { requestJson } from '../util/http.js'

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

interface BrowserVersion {
  webSocketDebuggerUrl?: string
}

/** 连浏览器级调试端点。开标签页、关标签页要用它，不能用页面级端点。 */
async function connectBrowser(debugBase: string): Promise<CdpChannel> {
  const info = await requestJson<BrowserVersion>(`${debugBase}/json/version`, { timeoutMs: 10_000 })
  const webSocketDebuggerUrl = info.webSocketDebuggerUrl
  if (!webSocketDebuggerUrl) {
    throw new OpsdeckError('CDP_UNREACHABLE', '调试端口没有给出浏览器级连接地址。')
  }
  return await CdpChannel.connect(webSocketDebuggerUrl)
}

/** 新开一个后台标签页。窗口保持最小化，也不抢用户正在看的标签页。 */
export async function openTab(debugBase: string, url = 'about:blank'): Promise<Tab> {
  const browser = await connectBrowser(debugBase)
  try {
    const created = await browser.send('Target.createTarget', { url, background: true }, 15_000)
    const targetId = created['targetId']
    if (typeof targetId !== 'string') {
      throw new OpsdeckError('CDP_UNREACHABLE', '新标签页没有返回 targetId。')
    }
    const target = await findTarget(debugBase, targetId)
    const webSocketDebuggerUrl = target?.webSocketDebuggerUrl
    if (webSocketDebuggerUrl === undefined) {
      await closeTab(debugBase, targetId)
      throw new OpsdeckError('CDP_UNREACHABLE', '新标签页没有 webSocketDebuggerUrl。')
    }
    return { channel: await CdpChannel.connect(webSocketDebuggerUrl), targetId }
  } finally {
    browser.close()
  }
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
  const browser = await connectBrowser(debugBase)
  try {
    await browser.send('Target.closeTarget', { targetId }, 10_000)
  } catch {
    // 标签页已经没了，或者连接被带走，都算关掉了。
  } finally {
    browser.close()
  }
}

/** 按 id 找标签页。新建的标签页要等它出现在列表里才有调试地址。 */
async function findTarget(debugBase: string, targetId: string, timeoutMs = 10_000): Promise<PageTarget | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const target = (await listPages(debugBase)).find((item) => item.id === targetId)
    if (target !== undefined) return target
    await sleep(100)
  }
  return null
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
