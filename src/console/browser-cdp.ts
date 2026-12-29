/**
 * 调试端点级的 CDP 命令。
 *
 * 开页、关页、改窗口状态、关专用 Chrome、读进程表这类动作不落在页面里，
 * 页面通道管不到。这里统一承载两条能力：取调试端点的连接地址、发一条命令并交回返回值。
 * 连接用完即关：它们是一次性动作，不值得占一条常驻连接。
 */

import { requestJson } from '../util/http.js'
import { OpsdeckError } from '../errors.js'

interface BrowserVersion {
  webSocketDebuggerUrl?: string
}

/** 调试端点的连接地址。开页、关页、改窗口状态要用它，不能用页面级地址。 */
export async function browserWebSocketUrl(debugBase: string, timeoutMs = 10_000): Promise<string> {
  const info = await requestJson<BrowserVersion>(`${debugBase}/json/version`, { timeoutMs })
  const url = info.webSocketDebuggerUrl
  if (!url) {
    throw new OpsdeckError('CDP_UNREACHABLE', '调试端口没有给出浏览器级连接地址。')
  }
  return url
}

/**
 * 在调试端点级连接上发一条命令并交回返回值。
 *
 * 只用于会话层的装配动作：这些命令不落在页面里，页面通道管不到。
 */
export async function sendBrowserCommand(
  debugBaseOrUrl: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const webSocketDebuggerUrl = debugBaseOrUrl.startsWith('ws')
    ? debugBaseOrUrl
    : await browserWebSocketUrl(debugBaseOrUrl, timeoutMs)
  const socket = new WebSocket(webSocketDebuggerUrl)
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
          reject(new OpsdeckError('CDP_UNREACHABLE', `浏览器命令失败：${method}（${JSON.stringify(error)}）`))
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
