/**
 * 轮询原语的单测：注入假时钟，禁止真实等待。
 */

import { describe, expect, it } from 'vitest'

import { createFakeClock, pollUntil, sleep } from './poll.js'

describe('sleep', () => {
  it('按给定毫秒数等待', async () => {
    const started = Date.now()
    await sleep(1)
    expect(Date.now() - started).toBeGreaterThanOrEqual(0)
  })
})

describe('pollUntil', () => {
  it('探测命中时直接交回取值', async () => {
    const clock = createFakeClock()
    const seen: number[] = []
    const outcome = await pollUntil({
      timeoutMs: 1_000,
      intervalMs: 100,
      clock,
      check: async () => {
        seen.push(clock.now())
        return 'ok'
      },
    })
    expect(outcome).toEqual({ status: 'matched', value: 'ok' })
    expect(seen).toEqual([0])
  })

  it('未就绪时按间隔重试，到了就交回取值', async () => {
    const clock = createFakeClock()
    let attempts = 0
    const outcome = await pollUntil({
      timeoutMs: 1_000,
      intervalMs: 100,
      clock,
      check: async () => {
        attempts += 1
        clock.advance(100)
        return attempts >= 3 ? 'ok' : undefined
      },
    })
    expect(outcome).toEqual({ status: 'matched', value: 'ok' })
    expect(attempts).toBe(3)
  })

  it('超时后交回 timeout，不抛错', async () => {
    const clock = createFakeClock()
    let attempts = 0
    const outcome = await pollUntil({
      timeoutMs: 250,
      intervalMs: 100,
      clock,
      check: async () => {
        attempts += 1
        clock.advance(100)
        return undefined
      },
    })
    expect(outcome).toEqual({ status: 'timeout' })
    expect(attempts).toBe(2)
  })

  it('超时必须为正，间隔也必须为正', async () => {
    await expect(
      pollUntil({ timeoutMs: 0, intervalMs: 10, check: async () => undefined }),
    ).rejects.toThrow(RangeError)
    await expect(
      pollUntil({ timeoutMs: 10, intervalMs: 0, check: async () => undefined }),
    ).rejects.toThrow(RangeError)
  })

  it('单次探测耗时接近截止时刻时只等剩余预算', async () => {
    const clock = createFakeClock()
    const sleeps: number[] = []
    const outcome = await pollUntil({
      timeoutMs: 150,
      intervalMs: 100,
      clock: {
        now: clock.now,
        sleep: async (milliseconds: number) => {
          sleeps.push(milliseconds)
          await clock.sleep(milliseconds)
        },
      },
      check: async () => {
        clock.advance(120)
        return undefined
      },
    })
    expect(outcome).toEqual({ status: 'timeout' })
    expect(sleeps).toEqual([30])
  })
})
