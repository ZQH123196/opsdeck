/**
 * 最小的 HTTP JSON 读取。
 *
 * 只用于连本机 Chrome 的调试端口，不走外网，也不带认证。
 */

import { request } from 'node:http'

export interface HttpJsonOptions {
  method?: 'GET' | 'PUT'
  timeoutMs?: number
}

export async function requestJson<T>(url: string, options: HttpJsonOptions = {}): Promise<T> {
  const { method = 'GET', timeoutMs = 10_000 } = options
  const body = await requestText(url, method, timeoutMs)
  try {
    return JSON.parse(body) as T
  } catch {
    throw new Error(`调试端口返回的不是 JSON：${url} -> ${body.slice(0, 200)}`)
  }
}

export async function requestText(url: string, method: 'GET' | 'PUT' = 'GET', timeoutMs = 10_000): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const outgoing = request(url, { method }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      response.on('error', reject)
    })
    outgoing.setTimeout(timeoutMs, () => {
      outgoing.destroy(new Error(`调试端口没有响应：${url}`))
    })
    outgoing.on('error', reject)
    outgoing.end()
  })
}
