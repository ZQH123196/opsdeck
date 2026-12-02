/** 轮询与等待。页面操作都靠它，不写死固定次数。 */

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export interface WaitOptions {
  timeoutMs?: number
  intervalMs?: number
}

/** 反复取一个值直到满足条件，超时返回 null。不吞异常：取不到就抛。 */
export async function waitUntil<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  options: WaitOptions = {},
): Promise<T | null> {
  const { timeoutMs = 30_000, intervalMs = 500 } = options
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await read()
    if (accept(value)) return value
    await sleep(intervalMs)
  }
  return null
}
