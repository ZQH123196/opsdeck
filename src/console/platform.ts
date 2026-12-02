/**
 * 平台判定与路径翻译。
 *
 * 工具只支持 WSL2 加 Windows Chrome，以及 Windows 原生。
 * 原因：Chrome 的 user-data-dir 必须落 Windows 本地盘，文件输入要 Windows 路径。
 * 其他平台在启动期就报错，不做兜底。
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { platformError } from '../errors.js'

const WINDOWS_PATH_PATTERN = /^[a-zA-Z]:[\\/]/
const UNC_PATH_PATTERN = /^\\\\/

/** WSL 判定。不只看环境变量，老发行版不一定注入。 */
export function detectWsl(): boolean {
  if (process.platform !== 'linux') return false
  if (process.env.WSL_DISTRO_NAME) return true
  try {
    const release = readFileSync('/proc/sys/kernel/osrelease', 'utf8')
    return release.toLowerCase().includes('microsoft')
  } catch {
    return false
  }
}

export function isNativeWindows(): boolean {
  return process.platform === 'win32'
}

/**
 * 启动期平台校验。不满足直接退 2。
 * 只认 WSL2：文件暂存按 /mnt/<盘> 换算，原生 Windows 走不通这条路。
 */
export function assertSupportedPlatform(): void {
  if (detectWsl()) return
  throw platformError(`只支持 WSL2 加 Windows Chrome。当前平台：${process.platform}。`)
}

/** Windows 侧 %LOCALAPPDATA%。WSL 不注入这个变量，必须问 Windows。 */
export function windowsLocalAppData(): string {
  if (isNativeWindows()) {
    const value = process.env.LOCALAPPDATA
    if (!value) {
      throw platformError('读不到 Windows 的 %LOCALAPPDATA%。')
    }
    return value
  }
  const value = runPowershellCommandLine('cmd.exe', ['/c', 'echo %LOCALAPPDATA%'])
  if (!value) {
    throw platformError('读不到 Windows 的 %LOCALAPPDATA%。')
  }
  return value
}

/** WSL 路径翻译成 Windows 路径。已是 Windows 形式时原样返回。 */
export function toWindowsPath(path: string): string {
  if (isNativeWindows() || WINDOWS_PATH_PATTERN.test(path) || UNC_PATH_PATTERN.test(path)) {
    return path
  }
  const translated = runPowershellCommandLine('wslpath', ['-w', path], '/mnt/c')
  if (!translated) {
    throw platformError(`wslpath 没有返回 Windows 路径：${path}`)
  }
  return translated
}

/** `C:\...` 换成 `/mnt/c/...`，供 WSL 侧检查目录。 */
export function toWslPath(path: string): string {
  const match = /^([a-zA-Z]):[\\/](.*)$/.exec(path)
  if (!match) return path
  const drive = match[1] ?? ''
  const rest = (match[2] ?? '').replaceAll('\\', '/')
  return `/mnt/${drive.toLowerCase()}/${rest}`
}

function runPowershellCommandLine(executable: string, args: string[], cwd?: string): string {
  const output = execFileSync(executable, args, {
    ...(cwd === undefined ? {} : { cwd }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })
  return output.replaceAll('\r', '').trim()
}
