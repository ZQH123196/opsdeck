/**
 * 本机状态目录。
 *
 * 工具不往源码目录写运行产物。状态默认落在 `~/.opsdeck/`，可用 `OPSDECK_HOME` 覆盖。
 * Chrome 的 profile 不在这里：它必须落在 Windows 本地盘，见 console/chrome.ts。
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const STATE_ROOT_ENV = 'OPSDECK_HOME'

/** 状态根目录。 */
export function stateRoot(): string {
  const override = process.env[STATE_ROOT_ENV]
  if (override && override.trim() !== '') {
    return override
  }
  return join(homedir(), '.opsdeck')
}

/**
 * 内嵌 Playwright MCP 的开关。默认关闭。
 *
 * 打开后进程会加载 MCP 的全部工具定义，agent 经它自行操作同一个专用 Chrome。
 * 它给 agent 一条灵活的路，同时多一份内存与依赖体积，所以默认不打开。
 */
export const MCP_ENV = 'OPSDECK_MCP'

export function mcpEnabled(): boolean {
  const raw = (process.env[MCP_ENV] ?? '').trim()
  if (raw === '') return false
  if (raw !== '1' && raw !== '0') {
    throw new Error(`OPSDECK_MCP 只接受 1 或 0，当前值：${raw}`)
  }
  return raw === '1'
}

/** 运行记录根目录。每次写操作一个子目录。 */
export function runsRoot(): string {
  return join(stateRoot(), 'runs')
}

/** 日志目录。 */
export function logsRoot(): string {
  return join(stateRoot(), 'logs')
}

export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true })
  return path
}
