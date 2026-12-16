import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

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

  it('损坏的 build-info.json 直接抛错，不静默降级', () => {
    const directory = makeTempDir()
    const file = join(directory, 'build-info.json')
    writeFileSync(file, '{ broken json')
    expect(() => loadBuildInfo(file)).toThrow()
  })
})

describe('write-build-info 脚本', () => {
  const sourceScript = fileURLToPath(new URL('../scripts/write-build-info.mjs', import.meta.url))

  it('没有 git 仓库时如实写 null，不编造 commit', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'scripts'))
    copyFileSync(sourceScript, join(root, 'scripts', 'write-build-info.mjs'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }))
    execFileSync(process.execPath, [join(root, 'scripts', 'write-build-info.mjs')], { cwd: root, stdio: 'pipe' })
    const info = JSON.parse(readFileSync(join(root, 'dist', 'build-info.json'), 'utf8')) as Record<string, unknown>
    expect(info).toMatchObject({ version: '9.9.9', commit: null, commitTime: null, dirty: null })
    expect(typeof info['builtAt']).toBe('string')
  })

  it('有 git 仓库时写完整 SHA、提交时间与 dirty 标记', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'scripts'))
    copyFileSync(sourceScript, join(root, 'scripts', 'write-build-info.mjs'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }))
    writeFileSync(join(root, '.gitignore'), 'dist/\n')
    const git = (args: string[]): string =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git(['init', '-q'])
    git(['config', 'user.name', 'test'])
    git(['config', 'user.email', 'test@example.com'])
    git(['add', '.'])
    git(['commit', '-q', '-m', 'init'])
    const commit = git(['rev-parse', 'HEAD'])

    execFileSync(process.execPath, [join(root, 'scripts', 'write-build-info.mjs')], { cwd: root, stdio: 'pipe' })
    const clean = JSON.parse(readFileSync(join(root, 'dist', 'build-info.json'), 'utf8')) as Record<string, unknown>
    expect(clean).toMatchObject({ version: '9.9.9', commit, dirty: false })
    expect(clean['commitTime']).toBeTruthy()
    expect(String(clean['builtAt'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/)

    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '9.9.9', changed: true }))
    execFileSync(process.execPath, [join(root, 'scripts', 'write-build-info.mjs')], { cwd: root, stdio: 'pipe' })
    const dirty = JSON.parse(readFileSync(join(root, 'dist', 'build-info.json'), 'utf8')) as Record<string, unknown>
    expect(dirty).toMatchObject({ commit, dirty: true })
  })
})
