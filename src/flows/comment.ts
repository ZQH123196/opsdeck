/**
 * 评论流程：发、读、置顶、删除。
 *
 * 每次写操作后重新打开作品页读一次列表。评论区不会就地刷新，
 * 不重新加载就看不到真实结果。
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
import { sleep } from '../util/poll.js'

export interface CommentRecord extends RunRecord {
  bvid: string
  before: string[]
  beforeCount: number | null
  posted: PostedComment | null
  pinned: string | null
  deleted: string | null
  after: string[]
  afterCount: number | null
  runDir: string | null
}

export interface CommentOptions {
  bvid: string
  account?: string
  text?: string
  readOnly?: boolean
  pin?: boolean
  pinMatch?: string
  deleteMatch?: string
  keepPage?: boolean
}

export async function runComment(options: CommentOptions): Promise<CommentRecord> {
  const { bvid, account = 'main', text, readOnly = false, pin = false, pinMatch, deleteMatch, keepPage = false } = options
  if (!readOnly && deleteMatch === undefined && pinMatch === undefined && (text === undefined || text.trim() === '')) {
    throw new OpsdeckError('CONFIG_INVALID', '发评论要给 --text。', 2)
  }

  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, 'about:blank')
  const record: CommentRecord = {
    kind: 'comment',
    startedAt,
    finishedAt: startedAt,
    seconds: 0,
    ok: false,
    bvid,
    before: [],
    beforeCount: null,
    posted: null,
    pinned: null,
    deleted: null,
    after: [],
    afterCount: null,
    runDir: null,
  }
  const box = new CommentBox(tab.channel)

  try {
    await box.open(bvid)
    await box.scrollToList()
    record.before = await box.listTexts()
    record.beforeCount = await box.count()

    if (pinMatch !== undefined && (text === undefined || text.trim() === '')) {
      await box.pin(pinMatch)
      record.pinned = pinMatch
      await box.open(bvid)
      await box.scrollToList()
      record.after = await box.listTexts()
      record.afterCount = await box.count()
      record.ok = true
      return record
    }

    if (deleteMatch !== undefined) {
      const result = await box.delete(deleteMatch)
      record.deleted = result.deleted
      record.after = await box.listTexts()
      record.afterCount = await box.count()
      record.ok = true
      return record
    }

    if (readOnly) {
      record.after = record.before
      record.afterCount = record.beforeCount
      record.ok = true
      return record
    }

    if (text === undefined) {
      throw new OpsdeckError('CONFIG_INVALID', '发评论要给 --text。', 2)
    }
    record.posted = await box.post(text)
    if (pin) {
      await box.open(bvid)
      await box.scrollToList()
      await box.pin(text.slice(0, 12))
      record.pinned = text.slice(0, 12)
    }
    await box.open(bvid)
    await box.scrollToList()
    record.after = await box.listTexts()
    record.afterCount = await box.count()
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
    await sleep(0)
  }
  return record
}
