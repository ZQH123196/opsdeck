import { describe, expect, it } from 'vitest'

import { isBilibiliOrigin } from './read-json.js'

describe('isBilibiliOrigin', () => {
  it('接受 B 站子域', () => {
    expect(isBilibiliOrigin('https://www.bilibili.com')).toBe(true)
    expect(isBilibiliOrigin('https://member.bilibili.com')).toBe(true)
    expect(isBilibiliOrigin('https://passport.bilibili.com')).toBe(true)
  })

  it('拒绝伪装域名', () => {
    expect(isBilibiliOrigin('https://bilibili.com.evil.com')).toBe(false)
    expect(isBilibiliOrigin('https://evilbilibili.com')).toBe(false)
  })

  it('拒绝空 origin 与非页面地址', () => {
    expect(isBilibiliOrigin('')).toBe(false)
    expect(isBilibiliOrigin(null)).toBe(false)
    expect(isBilibiliOrigin('about:blank')).toBe(false)
  })

  it('拒绝明文 http 上的 B 站域名', () => {
    expect(isBilibiliOrigin('http://www.bilibili.com')).toBe(false)
  })
})
