import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loginRequiredError } from '../errors.js'

const { requireLoginMock, openTabMock } = vi.hoisted(() => ({
  requireLoginMock: vi.fn(),
  openTabMock: vi.fn(),
}))

vi.mock('./login.js', () => ({ requireLogin: requireLoginMock }))
vi.mock('../console/tabs.js', () => ({ openTab: openTabMock }))
vi.mock('../console/chrome.js', () => ({ readChromeVersion: vi.fn() }))

import { serveMcp } from './serve-mcp.js'

let workDir = ''

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'opsdeck-mcp-'))
  requireLoginMock.mockReset()
  openTabMock.mockReset()
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('serveMcp 未登录快退', () => {
  it('用 requireLogin 快速退 2，不打开标签页，并在 control.json 留下一致的 failedStage', async () => {
    requireLoginMock.mockRejectedValue(loginRequiredError('没有登录态'))
    await expect(serveMcp({ account: 'main', workDir })).rejects.toMatchObject({
      code: 'LOGIN_REQUIRED',
      exitCode: 2,
      failedStage: 'login',
      mayHaveSiteSideEffect: false,
    })
    expect(requireLoginMock).toHaveBeenCalledWith('main')
    expect(openTabMock).not.toHaveBeenCalled()
    const control = JSON.parse(readFileSync(join(workDir, 'control.json'), 'utf8')) as Record<string, unknown>
    expect(control).toMatchObject({
      kind: 'mcp',
      operation: { ok: false, errorCode: 'LOGIN_REQUIRED' },
      params: {
        account: 'main',
        failedStage: 'login',
        mayHaveSiteSideEffect: false,
      },
    })
  })
})
