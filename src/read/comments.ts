/**
 * 评论列表。
 *
 * 在作品页里用同源 fetch 取：cookie 由浏览器带，不需要签名。
 * 先读作品详情拿 aid，评论接口要的是 aid 不是 BV 号。
 */

import type { CdpChannel } from '../console/cdp-channel.js'
import { OpsdeckError } from '../errors.js'

import { readJsonByNavigation } from './raw.js'
import { readVideo } from './video.js'

const REPLY_ENDPOINT = 'https://api.bilibili.com/x/v2/reply?type=1&sort=2&ps='

export interface CommentRow {
  rpid: number
  user: string
  mid: number | null
  like: number
  ctime: number
  message: string
  child: number
}

interface ReplyPayload {
  code: number
  message: string
  data?: {
    replies?: Array<Record<string, unknown>>
  }
}

export async function readComments(channel: CdpChannel, bvid: string, limit = 20): Promise<CommentRow[]> {
  const video = await readVideo(channel, bvid)
  if (video.aid === 0) {
    throw new OpsdeckError('READ_FAILED', `作品 ${bvid} 没有 aid，读不了评论。`)
  }
  // 评论接口直接导航读 JSON：cookie 由浏览器带，不需要签名。
  const payload = await readJsonByNavigation<ReplyPayload>(
    channel,
    `${REPLY_ENDPOINT}${limit}&oid=${video.aid}`,
  )
  if (payload.code !== 0) {
    throw new OpsdeckError('READ_FAILED', `评论读取失败：code=${payload.code} ${payload.message}`)
  }
  const replies = payload.data?.replies ?? []
  return replies.slice(0, limit).map((reply) => {
    const member = (reply['member'] ?? {}) as Record<string, unknown>
    const content = (reply['content'] ?? {}) as Record<string, unknown>
    const children = reply['replies']
    return {
      rpid: typeof reply['rpid'] === 'number' ? reply['rpid'] : 0,
      user: typeof member['uname'] === 'string' ? member['uname'] : '',
      mid: typeof member['mid'] === 'number' ? member['mid'] : null,
      like: typeof reply['like'] === 'number' ? reply['like'] : 0,
      ctime: typeof reply['ctime'] === 'number' ? reply['ctime'] : 0,
      message: typeof content['message'] === 'string' ? content['message'] : '',
      child: Array.isArray(children) ? children.length : 0,
    }
  })
}
