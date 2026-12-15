import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadBuildInfo } from './build-info.js'

const temporaryDirectories: string[] = []

function makeTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'opsdeck-build-info-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('构建信息', () => {
  it('缺少 build-info.json 时标 unstamped 且 commit 为 null', () => {
    const directory = makeTempDir()
    const info = loadBuildInfo(join(directory, 'missing.json'))
    expect(info.source).toBe('unstamped')
    expect(info.commit).toBeNull()
    expect(info.commitTime).toBeNull()
    expect(info.builtAt).toBeNull()
    expect(info.version).toBeTruthy()
  })

  it('读取构建期固化的完整 commit SHA 与时间', () => {
    const directory = makeTempDir()
    const file = join(directory, 'build-info.json')
    writeFileSync(
      file,
      JSON.stringify({
        version: '0.1.0-dev.0',
        commit: 'ABCDEF'.repeat(6) + 'ABCD',
        commitTime: '2026-12-16T10:00:00+08:00',
        builtAt: '2026-12-16T11:00:00+08:00',
        dirty: false,
      }),
    )
    const info = loadBuildInfo(file)
    expect(info).toEqual({
      version: '0.1.0-dev.0',
      commit: 'abcdef'.repeat(6) + 'abcd',
      commitTime: '2026-12-16T10:00:00+08:00',
      builtAt: '2026-12-16T11:00:00+08:00',
      dirty: false,
      source: 'build',
    })
  })

  it('短 SHA 或非法 commit 不会被当成完整 SHA', () => {
    const directory = makeTempDir()
    const file = join(directory, 'build-info.json')
    writeFileSync(file, JSON.stringify({ commit: 'ee198d2', version: 'x' }))
    const info = loadBuildInfo(file)
    expect(info.commit).toBeNull()
    expect(info.source).toBe('build')
  })
})
