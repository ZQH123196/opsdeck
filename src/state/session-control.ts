/** MCP 会话级 control.json 的落盘输入与写出。 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { type ControlDeps, buildControlFile } from './control-file.js'
import { beijingNowIso } from '../util/time.js'

export interface McpSessionControlInput {
  workDir: string
  account: string
  readOnly: boolean
  startedAt: string
  startedAtMilliseconds: number
  finishedAt?: string
  finishedAtMilliseconds?: number
  ok: boolean
  error?: string | null
  errorCode?: string | null
  failedStage?: string | null
  mayHaveSiteSideEffect?: boolean | null
  chromeVersion?: string | null
}

/** 写 workDir/control.json。返回路径。不写 cookie/凭据。 */
export function writeMcpSessionControl(
  input: McpSessionControlInput,
  deps: ControlDeps = {},
): string {
  const workDir = resolve(input.workDir)
  mkdirSync(workDir, { recursive: true })
  const finishedMs = input.finishedAtMilliseconds ?? Date.now()
  const finishedAt = input.finishedAt ?? beijingNowIso(finishedMs)
  const seconds = Math.round((finishedMs - input.startedAtMilliseconds) / 10) / 100
  const document = buildControlFile(
    {
      kind: 'mcp',
      startedAt: input.startedAt,
      finishedAt,
      seconds,
      ok: input.ok,
      ...(input.error === undefined || input.error === null ? {} : { error: input.error }),
      ...(input.errorCode === undefined || input.errorCode === null ? {} : { errorCode: input.errorCode }),
    },
    {
      params: {
        account: input.account,
        workDir,
        readOnly: input.readOnly,
        callsLogPath: join(workDir, 'calls.jsonl'),
        failedStage: input.failedStage ?? null,
        mayHaveSiteSideEffect: input.mayHaveSiteSideEffect ?? false,
      },
      sources: [],
      chromeVersion: input.chromeVersion ?? null,
    },
    deps,
  )
  const path = join(workDir, 'control.json')
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  return path
}
