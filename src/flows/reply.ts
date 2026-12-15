/**
 * 回复流程：在指定评论下回复一条内容。
 *
 * 回复挂在被回复的评论下面，不新增顶层条目，所以核对要看同一条评论的正文。
 */

import { ensureChrome, readChromeVersion } from '../console/chrome.js'
import { mcpLogDirFor, openTab } from '../console/tabs.js'
import { assertPublicTextAllowed } from '../policy/content-policy.js'
import { requireLogin } from './login.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError } from '../errors.js'
import type { PostedComment } from '../page/comment-box.js'
import { CommentBox, firstLineOf } from '../page/comment-box.js'
import { SITE_HOME_URL } from '../page/site.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'
import { writeRunRecord } from '../state/run-record.js'
import { beijingNowIso } from '../util/time.js'

export interface ReplyRecord extends RunRecord {
  bvid: string
  match: string
  before: string[]
  posted: PostedComment | null
  after: string[]
  appeared: boolean
  runDir: string | null
}

/** 回复写操作的控制文件输入：目标作品、被回复评论片段与回复正文。 */
export function replyControlInput(
  input: { bvid: string; account: string; match: string; text: string },
  chromeVersion: string | null,
): ControlInput {
  return {
    params: {
      bvid: input.bvid,
      account: input.account,
      match: input.match,
      text: input.text,
    },
    chromeVersion,
  }
}

export interface ReplyOptions {
  bvid: string
  match: string
  text: string
  account?: string
  keepPage?: boolean
}

export async function runReply(options: ReplyOptions): Promise<ReplyRecord> {
  const { bvid, match, text, account = DEFAULT_ACCOUNT, keepPage = false } = options
  if (text.trim() === '') {
    throw new OpsdeckError('CONFIG_INVALID', '回复内容不能为空。', 2)
  }
  assertPublicTextAllowed(text)
  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  await requireLogin(account)
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const chromeVersion = await readChromeVersion(handle.debugBase)
  const tab = await openTab(handle.debugBase, 'about:blank', mcpLogDirFor('reply'))
  const record: ReplyRecord = {
    kind: 'reply',
    startedAt,
    finishedAt: startedAt,
    seconds: 0,
    ok: false,
    bvid,
    match,
    before: [],
    posted: null,
    after: [],
    appeared: false,
    runDir: null,
  }
  const box = new CommentBox(tab.channel)

  try {
    await box.open(bvid)
    await box.scrollToList()
    record.before = await box.listTexts()
    if (!record.before.some((row) => row.includes(match))) {
      throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', `列表里没有正文含「${match}」的评论。`)
    }
    record.posted = await box.reply(match, text)
    await box.open(bvid)
    await box.scrollToList()
    record.after = await box.listTexts()
    record.appeared = record.after.some((row) => row.includes(firstLineOf(text)))
    if (!record.appeared) {
      throw new OpsdeckError('REPLY_POST_FAILED', '回复发出去之后没有在该评论下出现。')
    }
    record.ok = true
  } catch (error) {
    record.ok = false
    record.error = error instanceof Error ? error.message : String(error)
    record.errorCode = isOpsdeckError(error) ? error.code : 'UNEXPECTED'
    throw error
  } finally {
    const finishedAtMilliseconds = Date.now()
    record.finishedAt = beijingNowIso(finishedAtMilliseconds)
    record.seconds = Math.round((finishedAtMilliseconds - startedAtMilliseconds) / 10) / 100
    // 落记录与关标签页各自兜住异常：任何一个失败都不能盖掉真正的业务错误。
    try {
      record.runDir = writeRunRecord(record, {
        control: replyControlInput({ bvid, account, match, text }, chromeVersion),
      })
    } catch (error) {
      record.runDir = null
      record.runDirError = error instanceof Error ? error.message : String(error)
    }
    if (keepPage) {
      tab.channel.close()
    } else {
      try {
        await tab.close()
      } catch {
        // 标签页关不掉不影响结果。
      }
    }
  }
  return record
}
