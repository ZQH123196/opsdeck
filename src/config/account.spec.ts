/** 锁死账号名规则：它决定 Chrome profile 目录与 CDP 端口。 */

import { describe, expect, it } from 'vitest'

import { isAccountName, validateAccountName } from './account.js'

describe('账号名规则', () => {
  it('接受小写字母、数字、下划线与连字符', () => {
    expect(isAccountName('main')).toBe(true)
    expect(isAccountName('acct_2-x')).toBe(true)
    expect(isAccountName('a')).toBe(true)
  })

  it('拒绝大写、点号、空格、下划线开头与超长', () => {
    for (const value of ['Main', 'a.b', 'a b', '_x', '', 'a'.repeat(33)]) {
      expect(isAccountName(value)).toBe(false)
      expect(() => validateAccountName(value)).toThrow()
    }
  })

  it('最长 32 位可以通过', () => {
    expect(isAccountName('a'.repeat(32))).toBe(true)
  })
})
