/**
 * 构建产物入口冒烟。
 *
 * 仅在 dist 已构建时运行：干净检出没有 dist 就跳过，不让单测依赖构建步骤。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const mainPath = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url))
const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url))

describe.skipIf(!existsSync(mainPath))('构建产物入口', () => {
  it('--version 直接退出 0 并打印包版本', () => {
    const home = mkdtempSync(join(tmpdir(), 'opsdeck-entry-'))
    try {
      const expected = (JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }).version
      const result = spawnSync(process.execPath, [mainPath, '--version'], {
        encoding: 'utf8',
        env: { ...process.env, OPSDECK_HOME: home },
        timeout: 20_000,
      })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe(expected)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
