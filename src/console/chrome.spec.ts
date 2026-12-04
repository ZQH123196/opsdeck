/**
 * 锁死三条会话层约定：账号名格式、端口算法、启动参数。
 *
 * 端口值改动会让已经开着的专用 Chrome 失联，所以这里固定具体数值。
 */

import { describe, expect, it } from 'vitest'

import { OpsdeckError } from '../errors.js'

import { accountPort, buildLaunchArgs, validateAccount } from './chrome.js'

describe('validateAccount', () => {
  it('接受小写字母、数字、下划线与连字符', () => {
    expect(validateAccount('main')).toBe('main')
    expect(validateAccount('acct_2-x')).toBe('acct_2-x')
  })

  it('拒绝大写、点号与超长', () => {
    expect(() => validateAccount('Main')).toThrow(OpsdeckError)
    expect(() => validateAccount('a.b')).toThrow(OpsdeckError)
    expect(() => validateAccount('a'.repeat(33))).toThrow(OpsdeckError)
  })
})

describe('accountPort', () => {
  it('main 固定落在 9357', () => {
    expect(accountPort('main')).toBe(9357)
  })

  it('不同账号落在不同端口', () => {
    expect(accountPort('main')).not.toBe(accountPort('second'))
  })

  it('落在 9333 到 9429 之间', () => {
    for (const account of ['main', 'a', 'second', 'third']) {
      const port = accountPort(account)
      expect(port).toBeGreaterThanOrEqual(9333)
      expect(port).toBeLessThan(9430)
    }
  })
})

describe('buildLaunchArgs', () => {
  it('WSL 下 CDP 监听 0.0.0.0', () => {
    const args = buildLaunchArgs('C:\\profiles\\main', 9357, 'https://example.com/', true)
    expect(args).toContain('--remote-debugging-address=0.0.0.0')
    expect(args).toContain('--remote-debugging-port=9357')
    expect(args).toContain('--user-data-dir=C:\\profiles\\main')
    expect(args.at(-1)).toBe('https://example.com/')
  })

  it('Windows 原生监听回环', () => {
    const args = buildLaunchArgs('C:\\profiles\\main', 9357, 'https://example.com/', false)
    expect(args).toContain('--remote-debugging-address=127.0.0.1')
  })

  it('端口越界直接抛错', () => {
    expect(() => buildLaunchArgs('C:\\p', 0, 'about:blank', true)).toThrow()
    expect(() => buildLaunchArgs('C:\\p', 70000, 'about:blank', true)).toThrow()
  })

  it('带四个反节流开关：窗口最小化时页面仍要出帧', () => {
    const args = buildLaunchArgs('C:\\profiles\\main', 9357, 'https://example.com/', true)
    expect(args).toContain('--disable-background-timer-throttling')
    expect(args).toContain('--disable-backgrounding-occluded-windows')
    expect(args).toContain('--disable-renderer-backgrounding')
    expect(args).toContain('--disable-features=CalculateNativeWinOcclusion')
  })

  it('窗口创建在屏幕外：不占用户桌面', () => {
    const args = buildLaunchArgs('C:\\profiles\\main', 9357, 'https://example.com/', true)
    expect(args).toContain('--window-position=-32000,-32000')
    expect(args).toContain('--window-size=1280,900')
  })
})
