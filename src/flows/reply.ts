/**
 * 回复流程：在指定评论下回复一条内容。
 *
 * 回复挂在被回复的评论下面，不新增顶层条目，所以核对要看同一条评论的正文。
 */

import { ensureChrome } from '../console/chrome.js'
import { closeTab, openTab } from '../console/tabs.js'
import { OpsdeckError } from '../errors.js'
import type { PostedComment } from '../page/comment-box.js'
import { CommentBox } from '../page/comment-box.js'
import { SITE_HOME_URL } from '../page/site.js'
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

export interface ReplyOptions {
  bvid: string
  match: string
  text: string
  account?: string
  keepPage?: boolean
}

export async function runReply(options: ReplyOptions): Promise<ReplyRecord> {
  const { bvid, match, text, account = 'main', keepPage = false } = options
  if (text.trim() === '') {
    throw new OpsdeckError('CONFIG_INVALID', '回复内容不能为空。', 2)
  }
  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, 'about:blank')
  const record: ReplyRecord = {
    kind: 'comment',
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
    record.appeared = record.after.some((row) => row.includes(text.slice(0, 12)))
    if (!record.appeared) {
      throw new OpsdeckError('REPLY_POST_FAILED', '回复发出去之后没有在该评论下出现。')
    }
    record.ok = true
  } catch (error) {
    record.ok = false
    record.error = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    const finishedAtMilliseconds = Date.now()
    record.finishedAt = beijingNowIso(finishedAtMilliseconds)
    record.seconds = Math.round((finishedAtMilliseconds - startedAtMilliseconds) / 10) / 100
    record.runDir = writeRunRecord(record)
    tab.channel.close()
    if (!keepPage) {
      await closeTab(handle.debugBase, tab.targetId)
    }
  }
  return record
}
