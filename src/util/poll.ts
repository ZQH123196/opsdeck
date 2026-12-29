/** 轮询与等待。页面操作都靠它，不写死固定次数。 */

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export interface PollClock {
  /** 当前毫秒时间戳。 */
  now(): number
  /** 等若干毫秒。 */
  sleep(milliseconds: number): Promise<void>
}

export interface PollUntilOptions<T> {
  /** 最长等待毫秒数。 */
  timeoutMs: number
  /** 两次探测之间的间隔毫秒数。 */
  intervalMs: number
  /** 探测一次。返回 undefined 表示还没到目标状态。 */
  check: () => Promise<T | undefined>
  /** 注入时钟。默认用真实时钟。 */
  clock?: PollClock
}

export type PollOutcome<T> =
  | { readonly status: 'matched'; readonly value: T }
  | { readonly status: 'timeout' }

/** 假时钟：单测里推进时间，不做真实等待。 */
export function createFakeClock(start = 0): PollClock & { advance(milliseconds: number): void } {
  let current = start
  return {
    now: () => current,
    sleep: async (milliseconds: number) => {
      current += milliseconds
    },
    advance: (milliseconds: number) => {
      current += milliseconds
    },
  }
}

/**
 * 轮询到探测命中为止。超时是业务事实，不在这里抛错：交回 timeout 由调用方裁决。
 *
 * 判据：每轮探测前先看时间，还没到截止时刻才继续；等待不超过剩余预算。
 */
export async function pollUntil<T>(options: PollUntilOptions<T>): Promise<PollOutcome<T>> {
  const { timeoutMs, intervalMs, check } = options
  if (timeoutMs <= 0) {
    throw new RangeError(`轮询超时必须为正：${timeoutMs}ms`)
  }
  if (intervalMs <= 0) {
    throw new RangeError(`轮询间隔必须为正：${intervalMs}ms`)
  }
  const clock = options.clock ?? { now: Date.now, sleep }
  const deadline = clock.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value !== undefined) {
      return { status: 'matched', value }
    }
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      return { status: 'timeout' }
    }
    await clock.sleep(Math.min(intervalMs, remaining))
  }
}
