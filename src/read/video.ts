/**
 * 作品详情。把标签页导航到详情接口读 JSON，不需要签名。
 */

import type { CdpChannel } from '../console/cdp-channel.js'
import { OpsdeckError } from '../errors.js'

import { readJsonByNavigation } from './raw.js'

const VIEW_ENDPOINT = 'https://api.bilibili.com/x/web-interface/view?bvid='

export interface VideoStat {
  view: number
  like: number
  coin: number
  favorite: number
  reply: number
  danmaku: number
  share: number
}

export interface VideoDetail {
  bvid: string
  aid: number
  title: string
  state: number
  pubdate: number
  duration: number
  desc: string
  stat: VideoStat
}

interface ViewPayload {
  code: number
  message: string
  data?: Record<string, unknown>
}

/** 读作品详情。接口返回非 0 时抛错。 */
export async function readVideo(channel: CdpChannel, bvid: string): Promise<VideoDetail> {
  const payload = await readJsonByNavigation<ViewPayload>(channel, `${VIEW_ENDPOINT}${bvid}`)
  if (payload.code !== 0) {
    throw new OpsdeckError('READ_FAILED', `作品 ${bvid} 读不到：code=${payload.code} ${payload.message}`)
  }
  return toDetail(payload.data ?? {}, bvid)
}

/** 探一次作品能不能访问。轮询用，不抛错。 */
export async function probeVideo(
  channel: CdpChannel,
  bvid: string,
): Promise<{ ok: boolean; code: number; detail: VideoDetail | null }> {
  const payload = await readJsonByNavigation<ViewPayload>(channel, `${VIEW_ENDPOINT}${bvid}`)
  if (payload.code !== 0) {
    return { ok: false, code: payload.code, detail: null }
  }
  return { ok: true, code: 0, detail: toDetail(payload.data ?? {}, bvid) }
}

function toDetail(data: Record<string, unknown>, fallbackBvid: string): VideoDetail {
  const stat = (data['stat'] ?? {}) as Record<string, unknown>
  return {
    bvid: typeof data['bvid'] === 'string' ? data['bvid'] : fallbackBvid,
    aid: typeof data['aid'] === 'number' ? data['aid'] : 0,
    title: typeof data['title'] === 'string' ? data['title'] : '',
    state: typeof data['state'] === 'number' ? data['state'] : 0,
    pubdate: typeof data['pubdate'] === 'number' ? data['pubdate'] : 0,
    duration: typeof data['duration'] === 'number' ? data['duration'] : 0,
    desc: typeof data['desc'] === 'string' ? data['desc'] : '',
    stat: {
      view: numberOr0(stat['view']),
      like: numberOr0(stat['like']),
      coin: numberOr0(stat['coin']),
      favorite: numberOr0(stat['favorite']),
      reply: numberOr0(stat['reply']),
      danmaku: numberOr0(stat['danmaku']),
      share: numberOr0(stat['share']),
    },
  }
}

function numberOr0(value: unknown): number {
  return typeof value === 'number' ? value : 0
}
