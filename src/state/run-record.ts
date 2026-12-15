/**
 * 运行记录与本地控制文件。
 *
 * 每次写操作落一份运行目录，里面两份文件：
 * - `record.json`：取值、各步耗时、站点响应与结果。
 * - `control.json`：溯源控制文件（操作时间、opsdeck commit、环境、脱敏参数、源产物摘要），
 *   不上传站点。没有运行记录的写操作视为没做完。
 * 控制文件写失败不盖业务错误，原因记在 `record.json` 的 `controlError`。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { runsRoot } from '../config/paths.js'
import { beijingNowText } from '../util/time.js'
import type { ControlDeps, ControlInput } from './control-file.js'
import { CONTROL_FILE_NAME, buildControlFile } from './control-file.js'

export type RunKind = 'publish' | 'edit' | 'comment' | 'reply'

export interface RunRecord {
  kind: RunKind
  startedAt: string
  finishedAt: string
  seconds: number
  ok: boolean
  error?: string
  /** 失败时的错误码。记录里不只有一句人话。 */
  errorCode?: string
  /** 记录本身落盘失败时的原因。 */
  runDirError?: string | null
  /** 本次写操作的控制文件路径。 */
  controlFile?: string | null
  /** 控制文件落盘失败时的原因。 */
  controlError?: string | null
  [key: string]: unknown
}

export interface WriteRunRecordOptions {
  /** 控制文件生成所需的参数、源产物与浏览器版本。 */
  control?: ControlInput
  /** 仅供测试注入构建信息、环境与时间。 */
  controlDeps?: ControlDeps
}

/** 落盘并返回目录。目录名用北京时间加毫秒，同一秒两次运行不互相覆盖。 */
export function writeRunRecord(record: RunRecord, options: WriteRunRecordOptions = {}): string {
  const stamp = `${beijingNowText().replaceAll('-', '').replaceAll(':', '').replace(' ', '-')}-${String(Date.now() % 1000).padStart(3, '0')}`
  const directory = join(runsRoot(), record.kind, stamp)
  mkdirSync(directory, { recursive: true })
  if (options.control !== undefined) {
    try {
      const document = buildControlFile(record, options.control, options.controlDeps)
      const controlPath = join(directory, CONTROL_FILE_NAME)
      writeFileSync(controlPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
      record.controlFile = controlPath
      record.controlError = null
    } catch (error) {
      record.controlFile = null
      record.controlError = error instanceof Error ? error.message : String(error)
    }
  }
  writeFileSync(join(directory, 'record.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return directory
}
