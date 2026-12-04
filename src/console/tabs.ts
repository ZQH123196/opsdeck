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

import { join } from 'node:path'
import { mcpEnabled, stateRoot } from '../config/paths.js'
import { OpsdeckError } from '../errors.js'
import { beijingNowText } from '../util/time.js'
import { sleep } from '../util/poll.js'
import { requestJson } from '../util/http.js'

import { chromium } from 'playwright'
import { createEmbeddedMcp, type EmbeddedMcp } from './mcp-embed.js'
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
  /** 内嵌 MCP。只有打开开关时才存在。 */
  mcp?: EmbeddedMcp
  /** 关掉标签页通道与内嵌 MCP，再关标签页。写操作收尾都走它。 */
  close(): Promise<void>
}

/** 开页时可选挂上内嵌 MCP。给了目录才挂：MCP 的调用记录与自动命名产物落这里。 */
export interface OpenTabOptions {
  readonly mcpLogDir?: string
}

/**
 * 本次写操作的 MCP 目录。
 *
 * 判据：MCP 调用是这一次写操作的一部分，记录不该跨运行聚合。
 * 目录按「哪类操作 + 启动时刻」命名，与运行记录的目录风格一致，便于对照。
 */
export function mcpLogDirFor(kind: string): { readonly mcpLogDir?: string } {
  if (!mcpEnabled()) return {}
  const stamp = beijingNowText().replaceAll('-', '').replaceAll(':', '').replace(' ', '-')
  return { mcpLogDir: join(stateRoot(), 'mcp', kind, stamp) }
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
export async function openTab(
  debugBase: string,
  url = 'about:blank',
  options: OpenTabOptions = {},
): Promise<Tab> {
  const created = await sendBrowserCommand(debugBase, 'Target.createTarget', { url, background: true })
  const targetId = created['targetId']
  if (typeof targetId !== 'string') {
    throw new OpsdeckError('CDP_UNREACHABLE', '新标签页没有返回 targetId。')
  }
  try {
    const channel = await openTabChannel(debugBase, targetId)
    return await finishTab(debugBase, targetId, channel, options)
  } catch (error: unknown) {
    // 开页失败时顺手关掉半成品标签页。关不掉只补一句日志，不盖掉原来的错误。
    await closeTab(debugBase, targetId).catch((closeError: unknown) => {
      process.stderr.write(
        `[opsdeck] 开页失败后关标签页也失败：${targetId}（${closeError instanceof Error ? closeError.message : String(closeError)}）\n`,
      )
    })
    throw error
  }
}

/**
 * 组装标签页：按需挂上内嵌 MCP，并把收尾动作绑成一个方法。
 *
 * 判据：MCP 与命令面共享同一个浏览器上下文，agent 看到的现场就是命令正在用的现场。
 * 记录落调用方给的目录，不混进运行记录主文件。
 */
async function finishTab(
  debugBase: string,
  targetId: string,
  channel: ConsoleChannel,
  options: OpenTabOptions,
): Promise<Tab> {
  const mcp =
    options.mcpLogDir === undefined
      ? undefined
      : await createEmbeddedMcp({
          contextProvider: async () => await contextOf(debugBase, targetId),
          callLogPath: join(options.mcpLogDir, 'calls.jsonl'),
          outputDir: options.mcpLogDir,
        })
  return {
    channel,
    targetId,
    debugBase,
    ...(mcp === undefined ? {} : { mcp }),
    close: async () => {
      channel.close()
      await mcp?.close()
      await closeTab(debugBase, targetId)
    },
  }
}

/**
 * 连一个浏览器级 CDP 连接。
 *
 * 内嵌 MCP 需要上下文对象，而上下文只能从连接里取。这里的连接用完即关：
 * MCP 拿到的上下文仍然跟着浏览器活着，不依赖这条连接。
 */
async function connectBrowser(browserUrl: string) {
  return await chromium.connectOverCDP(browserUrl)
}

/** 取某个标签页所在的浏览器上下文。MCP 要用它。 */
async function contextOf(debugBase: string, targetId: string) {
  const browserUrl = await browserWebSocketUrl(debugBase)
  const browser = await connectBrowser(browserUrl)
  try {
    const [context] = browser.contexts()
    if (context === undefined) {
      throw new OpsdeckError('CDP_UNREACHABLE', '连接的浏览器没有任何上下文')
    }
    return context
  } finally {
    // 断开这条临时连接。上下文本身仍跟着浏览器活着，断不开不影响 MCP 使用。
    await browser.close().catch((error: unknown) => {
      process.stderr.write(
        `[opsdeck] 断开临时浏览器连接失败：${error instanceof Error ? error.message : String(error)}\n`,
      )
    })
  }
}

/** 复用第一个已有页面。登录判定用：它需要在用户已经打开的窗口里看 cookie。 */
export async function openExistingPage(debugBase: string, homeUrl: string): Promise<Tab> {
  const [first] = await listPages(debugBase)
  if (first === undefined) {
    return await openTab(debugBase, homeUrl)
  }
  const channel = await openTabChannel(debugBase, first.id)
  return {
    channel,
    targetId: first.id,
    debugBase,
    // 复用已有页面时只关通道，不关页面：那一页是人的。
    close: async () => {
      channel.close()
    },
  }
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
