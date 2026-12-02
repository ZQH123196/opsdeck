/**
 * 锁死时间口径：一律北京时间，站点秒级时间戳进、人读文本出。
 */

import { describe, expect, it } from 'vitest'

import {
  beijingNowIso,
  beijingNowText,
  formatCount,
  formatDuration,
  formatEpochSeconds,
  parseBeijingText,
} from './time.js'

// 2026-12-02 12:00:00 +08:00
const NOON_20261202 = Date.UTC(2026, 11, 2, 4, 0, 0)

describe('北京时间输出', () => {
  it('按 +08:00 给出 ISO 时间', () => {
    expect(beijingNowIso(NOON_20261202)).toBe('2026-12-02T12:00:00+08:00')
  })

  it('按 +08:00 给出人读时间', () => {
    expect(beijingNowText(NOON_20261202)).toBe('2026-12-02 12:00:00')
  })

  it('UTC 前一日晚间在北京是次日凌晨', () => {
    const lateUtc = Date.UTC(2026, 11, 1, 16, 30, 0)
    expect(beijingNowText(lateUtc)).toBe('2026-12-02 00:30:00')
  })
})

describe('parseBeijingText', () => {
  it('解析到分钟', () => {
    expect(parseBeijingText('2026-12-02 12:00')).toBe(NOON_20261202 / 1000)
  })

  it('解析到秒', () => {
    expect(parseBeijingText('2026-12-02 12:00:30')).toBe(NOON_20261202 / 1000 + 30)
  })

  it('接受 T 分隔', () => {
    expect(parseBeijingText('2026-12-02T12:00')).toBe(NOON_20261202 / 1000)
  })

  it('格式不对直接抛错', () => {
    expect(() => parseBeijingText('2026/12/02 12:00')).toThrow()
    expect(() => parseBeijingText('明天中午')).toThrow()
  })
})

describe('formatEpochSeconds', () => {
  it('秒级时间戳转北京时间文本', () => {
    expect(formatEpochSeconds(NOON_20261202 / 1000)).toBe('2026-12-02 12:00')
  })

  it('取不到给横线', () => {
    expect(formatEpochSeconds(null)).toBe('-')
    expect(formatEpochSeconds(0)).toBe('-')
  })
})

describe('formatCount', () => {
  it('万与亿分档', () => {
    expect(formatCount(9999)).toBe('9999')
    expect(formatCount(12_345)).toBe('1.2万')
    expect(formatCount(123_456_789)).toBe('1.2亿')
  })
})

describe('formatDuration', () => {
  it('分秒与时分秒', () => {
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(3725)).toBe('1:02:05')
    expect(formatDuration(0)).toBe('-')
  })
})

describe('非法日期', () => {
  it('越界时间不许滚动到下一个小时', () => {
    expect(() => parseBeijingText('2026-12-02 25:00')).toThrow()
  })

  it('不存在的日期不许滚动到下一月', () => {
    expect(() => parseBeijingText('2026-02-30 12:00')).toThrow()
  })
})
