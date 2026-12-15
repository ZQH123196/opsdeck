/**
 * 专用 Chrome。
 *
 * 一个账号一个 user-data-dir，登录态只存在这个 profile 里。
 * 工具不导出 cookie 到磁盘，也不写任何凭据文件。
 *
 * 三条硬约束：
 * 1. profile 必须落 Windows 本地盘。WSL 盘上的 LevelDB 会加锁失败。
 * 2. WSL 调 Windows Chrome 时，CDP 只监听 0.0.0.0。
 * 3. 端口上已有实例时，先核对它的 user-data-dir，确认不是别人的浏览器。
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'

import { isAccountName } from '../config/account.js'
import { OpsdeckError } from '../errors.js'
import { requestJson } from '../util/http.js'

import { assertSupportedPlatform, detectWsl, isNativeWindows, toWindowsPath, windowsLocalAppData } from './platform.js'

const CHROME_CANDIDATES_WSL = [
  '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
  '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
]

const CHROME_CANDIDATES_WINDOWS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

/** 少了这几个开关，新 profile 会弹首次运行提示并抢前台。 */
const STABLE_FLAGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-session-crashed-bubble',
]

/**
 * 反节流开关。
 *
 * 真机实测（2026-12-05，Windows Chrome 158，WSL2）：最小化后 rAF 从每秒 60 帧降到每秒 2 帧。
 * 带与不带这四个开关，帧率相同、点击成功率相同、耗时分布相同。所以它们不是本项目的必需品。
 *
 * 仍然保留的理由有两条：
 *
 * 1. Playwright 自己启动浏览器时默认就带它们，说明官方视为通用保险。
 * 2. 零成本。不发帧与发帧的差别一旦出现，这四个开关是唯一不用改代码的退路。
 *
 * 判据：不要因为「看起来不需要」删掉它们。删掉不会立刻失败，出事却要回到这里。
 */
const ANTI_THROTTLING_FLAGS = [
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion',
]

/**
 * 窗口创建在屏幕外。
 *
 * Chrome 没有「启动即最小化」的参数。窗口由 STARTUPINFO 决定初始状态，
 * 而 Chrome 建好主窗口后会自己 Activate 一次，把最小化状态顶掉。
 * 因此先让窗口长在屏幕外，再用 SetWindowPlacement 一次性设成
 * 「最小化 + 屏幕内还原位置」：整个过程用户看不到窗口。
 */
const OFFSCREEN_POSITION = '--window-position=-32000,-32000'
const DEFAULT_WINDOW_SIZE = '--window-size=1280,900'

const PROFILE_ROOT_LEAF = 'opsdeck\\chrome-profiles'
const BASE_PORT = 9333
const PORT_SPAN = 97
const USER_DATA_DIR_PATTERN = /--user-data-dir=(?:"([^"]+)"|(\S+))/

const LAUNCH_SCRIPT = fileURLToPath(new URL('../../scripts/launch-chrome-minimized.ps1', import.meta.url))

export interface ChromeHandle {
  account: string
  port: number
  debugBase: string
  profileDir: string
  launched: boolean
}

export function validateAccount(account: string): string {
  if (!isAccountName(account)) {
    throw new OpsdeckError(
      'CONFIG_INVALID',
      `账号名只允许小写字母、数字、下划线与连字符：${JSON.stringify(account)}`,
      2,
    )
  }
  return account
}

/** 账号的 profile 目录。必须是 Windows 路径。 */
export function profileDir(account: string): string {
  validateAccount(account)
  return `${windowsLocalAppData()}\\${PROFILE_ROOT_LEAF}\\${account}`
}

/** 一个账号固定一个 CDP 端口，多账号可以同时开着。端口值改动会让已有实例失联。 */
export function accountPort(account: string): number {
  validateAccount(account)
  return BASE_PORT + (crc32(Buffer.from(account, 'utf8')) % PORT_SPAN)
}

export function buildLaunchArgs(profile: string, port: number, url: string, wsl = detectWsl()): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`CDP 端口必须是 1-65535 的整数，当前值：${port}`)
  }
  const address = wsl ? '0.0.0.0' : '127.0.0.1'
  return [
    `--remote-debugging-port=${port}`,
    `--remote-debugging-address=${address}`,
    `--user-data-dir=${profile}`,
    ...STABLE_FLAGS,
    ...ANTI_THROTTLING_FLAGS,
    OFFSCREEN_POSITION,
    DEFAULT_WINDOW_SIZE,
    url,
  ]
}

export function resolveChromeExecutable(): string {
  const candidates = isNativeWindows() ? CHROME_CANDIDATES_WINDOWS : CHROME_CANDIDATES_WSL
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new OpsdeckError('CHROME_NOT_FOUND', `找不到 Windows Chrome。已查找：\n${candidates.join('\n')}`, 2)
}

export async function probeCdp(debugBase: string): Promise<boolean> {
  try {
    await requestJson<Record<string, unknown>>(`${debugBase}/json/version`, { timeoutMs: 2_000 })
    return true
  } catch {
    return false
  }
}

/**
 * 保证本账号的专用 Chrome 在跑。窗口最小化，不抢前台。
 * 端口上已有实例时只核对 profile，不重启。
 */
export async function ensureChrome(account: string, startUrl: string): Promise<ChromeHandle> {
  assertSupportedPlatform()
  const expected = profileDir(account)
  const port = accountPort(account)
  const debugBase = `http://127.0.0.1:${port}`

  if (await probeCdp(debugBase)) {
    const verdict = await verifyProfile(debugBase, expected)
    if (verdict === false) {
      throw new OpsdeckError(
        'PORT_OCCUPIED_BY_OTHER',
        `端口 ${port} 上的 Chrome 不是账号 ${account} 的 profile。\n期望：${expected}\n先关掉那个 Chrome，或改用 --account 指定账号。`,
        2,
      )
    }
    if (verdict === null) {
      throw new OpsdeckError(
        'PORT_OCCUPIED_BY_OTHER',
        `端口 ${port} 上有 Chrome，但读不到它的 user-data-dir。\n为免动到别人的浏览器，拒绝接入。先关掉它再重试。`,
        2,
      )
    }
    return { account, port, debugBase, profileDir: expected, launched: false }
  }

  const executable = resolveChromeExecutable()
  launchMinimized(executable, buildLaunchArgs(expected, port, startUrl), port)
  return { account, port, debugBase, profileDir: expected, launched: true }
}

/** 读当前浏览器版本（CDP `/json/version` 的 `Browser` 字段）。读不到返回 null，不猜。 */
export async function readChromeVersion(debugBase: string): Promise<string | null> {
  try {
    const info = await requestJson<{ Browser?: unknown }>(`${debugBase}/json/version`, { timeoutMs: 3_000 })
    const browser = info.Browser
    return typeof browser === 'string' && browser.trim() !== '' ? browser.trim() : null
  } catch {
    return null
  }
}

export async function closeChrome(account: string): Promise<boolean> {
  const port = accountPort(account)
  const debugBase = `http://127.0.0.1:${port}`
  if (!(await probeCdp(debugBase))) return false
  const info = await requestJson<{ webSocketDebuggerUrl?: string }>(`${debugBase}/json/version`, { timeoutMs: 5_000 })
  const webSocketDebuggerUrl = info.webSocketDebuggerUrl
  if (!webSocketDebuggerUrl) return false
  try {
    await sendBrowserCommand(webSocketDebuggerUrl, 'Browser.close', 5_000)
  } catch {
    // 关闭动作会把连接一起带走，这里不看结果。
  }
  return true
}

/**
 * 在浏览器级 CDP 端点上发一条命令并读回结果。
 *
 * 只用于装配层：关浏览器、读进程表。这两件事不落在页面里，端口管不到，
 * 也不属于通道。连接用完即关。
 */
async function sendBrowserCommand(
  webSocketDebuggerUrl: string,
  method: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const socket = new WebSocket(webSocketDebuggerUrl)
  try {
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new OpsdeckError('CDP_UNREACHABLE', `浏览器命令超时：${method}`))
      }, timeoutMs)
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ id: 1, method, params: {} }))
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

/** 端口上的实例是不是本账号的 profile。读不到返回 null，不猜。 */
export async function verifyProfile(debugBase: string, expected: string): Promise<boolean | null> {
  const processId = await readBrowserPid(debugBase)
  if (processId === null) return null
  const commandLine = readProcessCommandLine(processId)
  if (commandLine === null) return null
  const actual = readUserDataDirFromCommandLine(commandLine)
  if (actual === null) return null
  return normalizeDir(actual) === normalizeDir(expected)
}

async function readBrowserPid(debugBase: string): Promise<number | null> {
  const info = await requestJson<{ webSocketDebuggerUrl?: string }>(`${debugBase}/json/version`, { timeoutMs: 5_000 })
  const webSocketDebuggerUrl = info.webSocketDebuggerUrl
  if (!webSocketDebuggerUrl) return null
  try {
    const result = await sendBrowserCommand(webSocketDebuggerUrl, 'SystemInfo.getProcessInfo', 5_000)
    const processInfo = result['processInfo']
    if (!Array.isArray(processInfo)) return null
    for (const entry of processInfo as Array<Record<string, unknown>>) {
      if (entry['type'] === 'browser' && typeof entry['id'] === 'number') {
        return entry['id']
      }
    }
    return null
  } catch {
    return null
  }
}

function readProcessCommandLine(processId: number): string | null {
  const script = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${processId}').CommandLine`
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    ...(isNativeWindows() ? {} : { cwd: '/mnt/c' }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  })
  const value = output.replaceAll('\r', '').trim()
  return value === '' ? null : value
}

function readUserDataDirFromCommandLine(commandLine: string): string | null {
  const match = USER_DATA_DIR_PATTERN.exec(commandLine)
  if (!match) return null
  const value = match[1] ?? match[2] ?? ''
  return value.replace(/\\+$/, '')
}

function normalizeDir(value: string): string {
  return value.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * 启动 Chrome，并等到 CDP 端口就绪。
 *
 * 窗口不可见由启动脚本保证：窗口创建在屏幕外，CDP 就绪后一次性设成
 * 「最小化 + 屏幕内还原位置」。脚本同时等 CDP 就绪，这里不再重复等待。
 */
function launchMinimized(executable: string, args: string[], port: number): void {
  const scriptPath = toWindowsPath(LAUNCH_SCRIPT)
  const argumentsJson = JSON.stringify(args)
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-ExecutablePath',
        toWindowsPath(executable),
        '-ArgumentListJson',
        argumentsJson,
        '-CdpPort',
        String(port),
      ],
      {
        ...(isNativeWindows() ? {} : { cwd: '/mnt/c' }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 90_000,
      },
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OpsdeckError('CHROME_START_FAILED', `Windows 侧启动 Chrome 失败：${detail}`, 2)
  }
}
