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

export type RunKind = 'publish' | 'edit' | 'comment'

export interface RunRecord {
  kind: RunKind
  startedAt: string
  finishedAt: string
  seconds: number
  ok: boolean
  error?: string
  [key: string]: unknown
}

/** 落盘并返回目录。目录名用北京时间，便于事后按时间翻。 */
export function writeRunRecord(record: RunRecord): string {
  const stamp = beijingNowText().replaceAll('-', '').replaceAll(':', '').replace(' ', '-')
  const directory = join(runsRoot(), record.kind, stamp)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'record.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return directory
}
