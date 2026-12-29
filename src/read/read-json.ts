/**
 * 读接口 JSON。
 *
 * fetch 由页面发出：cookie 与 Referer 都由浏览器带，不需要签名。
 * 标签页只停真实页面，不导航到接口地址，人不会看到裸 JSON。
 * 前提是当前页已经在 B 站域名下，否则没有可用的 cookie 上下文。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'
import { pollUntil } from '../util/poll.js'

/** B 站主域。各子域的接口对 B 站子域回 CORS 头，页面内 fetch 才能带 cookie。 */
const BILIBILI_DOMAIN = 'bilibili.com'

/** 判断 origin 是不是 B 站页面。伪装域名与空 origin 一律拒绝。 */
export function isBilibiliOrigin(origin: unknown): boolean {
  if (typeof origin !== 'string' || origin === '') return false
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  return parsed.hostname === BILIBILI_DOMAIN || parsed.hostname.endsWith(`.${BILIBILI_DOMAIN}`)
}

/** 读当前页面 origin。页面还没加载完时返回空串。 */
export async function readPageOrigin(channel: ConsoleChannel): Promise<string> {
  const origin = await channel.evaluate('location.origin', false)
  return typeof origin === 'string' ? origin : ''
}

/**
 * 等到标签页进入 B 站页面。
 * 新建标签页先到 about:blank，导航目标是稍后才加载的，不能只看一次。
 */
export async function waitForBilibiliPage(channel: ConsoleChannel, timeoutMs = 15_000): Promise<void> {
  let origin = ''
  const outcome = await pollUntil({
    timeoutMs,
    intervalMs: 200,
    check: async () => {
      origin = await readPageOrigin(channel)
      return isBilibiliOrigin(origin) ? true : undefined
    },
  })
  if (outcome.status === 'matched') return
  throw new OpsdeckError(
    'READ_FAILED',
    `当前标签页不在 B 站页面（origin=${origin === '' ? '空' : origin}），读不了接口。`,
  )
}

interface FetchOutcome {
  status: number
  text: string
  error?: string
}

/**
 * 在页面里 fetch 一个接口，读回 JSON。
 * 调用方必须先让标签页停在 B 站页面上。
 */
export async function readJsonInPage<T>(channel: ConsoleChannel, url: string): Promise<T> {
  await waitForBilibiliPage(channel)
  const outcome = (await channel.evaluate(
    '(async () => {' +
      '  try {' +
      `    const response = await fetch(${JSON.stringify(url)}, { credentials: 'include' });` +
      '    return { status: response.status, text: await response.text() };' +
      '  } catch (error) {' +
      "    return { status: 0, text: '', error: String(error) };" +
      '  }' +
      '})()',
  )) as FetchOutcome | null
  if (outcome === null) {
    throw new OpsdeckError('READ_FAILED', `接口没有返回结果：${url}`)
  }
  if (typeof outcome.error === 'string') {
    throw new OpsdeckError('READ_FAILED', `接口请求失败：${url} -> ${outcome.error}`)
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new OpsdeckError('READ_FAILED', `接口返回 HTTP ${outcome.status}：${url}`)
  }
  try {
    return JSON.parse(outcome.text) as T
  } catch {
    throw new OpsdeckError('READ_FAILED', `接口没有返回 JSON：${url} -> ${outcome.text.slice(0, 200)}`)
  }
}
