/**
 * 锁死状态目录口径：默认在用户主目录，可用 OPSDECK_HOME 覆盖。
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { STATE_ROOT_ENV, logsRoot, runsRoot, stateRoot } from './paths.js'

const original = process.env[STATE_ROOT_ENV]

afterEach(() => {
  if (original === undefined) {
    delete process.env[STATE_ROOT_ENV]
    return
  }
  process.env[STATE_ROOT_ENV] = original
})

describe('stateRoot', () => {
  it('没有覆盖时落在用户主目录', () => {
    delete process.env[STATE_ROOT_ENV]
    expect(stateRoot()).toBe(join(homedir(), '.opsdeck'))
  })

  it('有覆盖时用覆盖值', () => {
    process.env[STATE_ROOT_ENV] = '/tmp/opsdeck-home'
    expect(stateRoot()).toBe('/tmp/opsdeck-home')
  })

  it('覆盖值只有空白时按未设置处理', () => {
    process.env[STATE_ROOT_ENV] = '   '
    expect(stateRoot()).toBe(join(homedir(), '.opsdeck'))
  })
})

describe('派生目录', () => {
  it('运行记录与日志都在状态根下', () => {
    process.env[STATE_ROOT_ENV] = '/tmp/opsdeck-home'
    expect(runsRoot()).toBe('/tmp/opsdeck-home/runs')
    expect(logsRoot()).toBe('/tmp/opsdeck-home/logs')
  })
})
