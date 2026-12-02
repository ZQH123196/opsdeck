/**
 * 运行记录。
 *
 * 每次写操作落一份 JSON，含取值、各步耗时、站点响应与结果。
 * 没有运行记录的写操作视为没做完。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { runsRoot } from '../config/paths.js'
import { beijingNowText } from '../util/time.js'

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
  [key: string]: unknown
}

/** 落盘并返回目录。目录名用北京时间加毫秒，同一秒两次运行不互相覆盖。 */
export function writeRunRecord(record: RunRecord): string {
  const stamp = `${beijingNowText().replaceAll('-', '').replaceAll(':', '').replace(' ', '-')}-${String(Date.now() % 1000).padStart(3, '0')}`
  const directory = join(runsRoot(), record.kind, stamp)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'record.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return directory
}
