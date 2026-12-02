/**
 * 把文件搬到 Windows 本地盘。
 *
 * Chrome 读 `\\wsl.localhost` 不可靠，文件输入必须先落到 Windows 盘上。
 * 只搬一次：大小一致就沿用已有副本。
 */

import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'

import { windowsLocalAppData, toWslPath } from './platform.js'

const STAGING_LEAF = 'opsdeck\\upload'

/** 复制到 Windows 侧暂存目录，返回 Windows 绝对路径。 */
export function stageFileForBrowser(sourcePath: string): string {
  const targetWindows = `${windowsLocalAppData()}\\${STAGING_LEAF}\\${basename(sourcePath)}`
  const targetWsl = toWslPath(targetWindows)
  mkdirSync(dirname(targetWsl), { recursive: true })
  const sourceSize = statSync(sourcePath).size
  if (!existsSync(targetWsl) || statSync(targetWsl).size !== sourceSize) {
    copyFileSync(sourcePath, targetWsl)
  }
  return targetWindows
}
