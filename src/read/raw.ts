/**
 * 把标签页直接导航到接口地址，读回 JSON。
 *
 * 这是只读采集最稳的一招：请求由浏览器发出，cookie 由浏览器带，
 * 不需要签名，也不依赖页面布局。
 */

import type { CdpChannel } from '../console/cdp-channel.js'
import { OpsdeckError } from '../errors.js'

export async function readJsonByNavigation<T>(
  channel: CdpChannel,
  url: string,
  timeoutMs = 30_000,
): Promise<T> {
  await channel.navigate(url, timeoutMs)
  const text = await channel.bodyText()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new OpsdeckError('READ_FAILED', `接口没有返回 JSON：${url} -> ${text.slice(0, 200)}`)
  }
}
