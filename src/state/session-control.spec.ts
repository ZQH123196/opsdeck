import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { writeMcpSessionControl } from './session-control.js'

const dirs: string[] = []
const originalHome = process.env.OPSDECK_HOME
afterEach(() => {
  if (originalHome === undefined) delete process.env.OPSDECK_HOME
  else process.env.OPSDECK_HOME = originalHome
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('MCP 会话级 control.json', () => {
  it('写在 workDir，kind=mcp，参数含 readOnly 与调用日志路径', () => {
    const home = mkdtempSync(join(tmpdir(), 'opsdeck-mcp-control-home-'))
    const workDir = mkdtempSync(join(tmpdir(), 'opsdeck-mcp-control-work-'))
    dirs.push(home, workDir)
    process.env.OPSDECK_HOME = home
    const started = Date.now() - 5_000
    const path = writeMcpSessionControl({
      workDir,
      account: 'main',
      readOnly: true,
      startedAt: '2026-12-29T01:00:00+08:00',
      startedAtMilliseconds: started,
      finishedAt: '2026-12-29T01:00:05+08:00',
      finishedAtMilliseconds: started + 5_000,
      ok: true,
      failedStage: null,
      mayHaveSiteSideEffect: false,
      chromeVersion: 'Chrome/159.0.0.0',
    })
    expect(path).toBe(join(workDir, 'control.json'))
    const control = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(control['kind']).toBe('mcp')
    expect(control['operation']).toMatchObject({ ok: true, seconds: 5, error: null, errorCode: null })
    expect(control['params']).toMatchObject({
      account: 'main',
      workDir,
      readOnly: true,
      callsLogPath: join(workDir, 'calls.jsonl'),
    })
    expect((control['environment'] as Record<string, unknown>)['chrome']).toBe('Chrome/159.0.0.0')
    expect(control['sources']).toEqual([])
  })
})
