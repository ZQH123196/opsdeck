import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { ControlDeps } from './control-file.js'
import type { PublishRecord } from '../flows/publish.js'
import { writeRunRecord } from './run-record.js'

const temporaryDirectories: string[] = []
const originalHome = process.env.OPSDECK_HOME

function makeTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'opsdeck-run-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  if (originalHome === undefined) {
    delete process.env.OPSDECK_HOME
  } else {
    process.env.OPSDECK_HOME = originalHome
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function baseRecord(): PublishRecord {
  return {
    kind: 'publish',
    startedAt: '2026-12-16T12:00:00+08:00',
    finishedAt: '2026-12-16T12:00:05+08:00',
    seconds: 5,
    ok: true,
    config: {},
    failedStage: null,
    mayHaveSiteSideEffect: false,
    coverVerification: null,
    steps: [],
    upload: null,
    fillSeconds: 0,
    stateBeforeSubmit: null,
    submitCapture: null,
    submitResult: null,
    postCheck: null,
    bvid: 'BV1xx411c7mD',
    runDir: null,
  }
}

const CONTROL_DEPS: ControlDeps = {
  buildInfo: {
    version: '0.1.0-dev.0',
    commit: 'e'.repeat(40),
    commitTime: '2026-12-16T09:00:00+08:00',
    builtAt: '2026-12-16T09:30:00+08:00',
    dirty: false,
    source: 'build',
  },
  nowIso: '2026-12-16T12:00:05+08:00',
  environment: {
    platform: 'linux',
    arch: 'x64',
    osRelease: '6.6.0-wsl2',
    wsl: true,
    wslDistro: 'Ubuntu',
    node: 'v22.17.0',
    chrome: 'Chrome/158.0.0.0',
  },
}

describe('运行目录落盘', () => {
  it('同目录写 record.json 与 control.json，并在记录里指回控制文件', () => {
    const home = makeTempDir()
    process.env.OPSDECK_HOME = home
    const video = join(home, 'video.mp4')
    writeFileSync(video, 'video-bytes')

    const record = baseRecord()
    const directory = writeRunRecord(record, {
      control: {
        params: { title: '标题', cookie: 'SESSDATA=x' },
        sources: [{ role: 'video', path: video }],
        chromeVersion: 'Chrome/158.0.0.0',
      },
      controlDeps: CONTROL_DEPS,
    })
    record.runDir = directory

    const controlPath = join(directory, 'control.json')
    expect(record.controlFile).toBe(controlPath)
    expect(record.controlError).toBeNull()
    expect(existsSync(join(directory, 'record.json'))).toBe(true)
    expect(existsSync(controlPath)).toBe(true)

    const savedRecord = JSON.parse(readFileSync(join(directory, 'record.json'), 'utf8')) as Record<string, unknown>
    expect(savedRecord['controlFile']).toBe(controlPath)

    const control = JSON.parse(readFileSync(controlPath, 'utf8')) as Record<string, unknown>
    expect(control['kind']).toBe('publish')
    expect(control['params']).toEqual({ title: '标题', cookie: '***' })
    expect((control['producer'] as Record<string, unknown>)['commit']).toBe('e'.repeat(40))
    const sources = control['sources'] as Array<Record<string, unknown>>
    expect(sources).toHaveLength(1)
    expect(sources[0]?.['fileName']).toBe('video.mp4')
    expect(sources[0]?.['sha256']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('控制文件生成失败不阻断运行记录，原因写进 controlError', () => {
    const home = makeTempDir()
    process.env.OPSDECK_HOME = home
    const brokenDeps = {
      get buildInfo(): never {
        throw new Error('control boom')
      },
    } as ControlDeps
    const record = baseRecord()
    const directory = writeRunRecord(record, {
      control: { params: { bvid: 'BV1xx411c7mD' } },
      controlDeps: brokenDeps,
    })

    expect(record.runDir).toBeNull()
    expect(record.controlFile).toBeNull()
    expect(record.controlError).toBe('control boom')
    expect(existsSync(join(directory, 'control.json'))).toBe(false)
    const saved = JSON.parse(readFileSync(join(directory, 'record.json'), 'utf8')) as Record<string, unknown>
    expect(saved['controlError']).toBe('control boom')
    expect(saved['ok']).toBe(true)
  })
})
