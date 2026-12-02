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
