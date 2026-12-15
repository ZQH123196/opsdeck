/**
 * 评论流程：发、读、置顶、删除。
 *
 * 每次写操作后重新打开作品页读一次列表。评论区不会就地刷新，
 * 不重新加载就看不到真实结果。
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

/** 评论写操作的控制文件输入：目标作品与操作参数（无源产物文件）。 */
export function commentControlInput(
  input: {
    bvid: string
    account: string
    text?: string
    readOnly?: boolean
    pin?: boolean
    pinMatch?: string
    deleteMatch?: string
  },
  chromeVersion: string | null,
): ControlInput {
  return {
    params: {
      bvid: input.bvid,
      account: input.account,
      text: input.text ?? null,
      readOnly: input.readOnly ?? false,
      pin: input.pin ?? false,
      pinMatch: input.pinMatch ?? null,
      deleteMatch: input.deleteMatch ?? null,
    },
    chromeVersion,
  }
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
  const { bvid, account = DEFAULT_ACCOUNT, text, readOnly = false, pin = false, pinMatch, deleteMatch, keepPage = false } = options
  if (!readOnly && deleteMatch === undefined && pinMatch === undefined && (text === undefined || text.trim() === '')) {
    throw new OpsdeckError('CONFIG_INVALID', '发评论要给 --text。', 2)
  }
  if (text !== undefined && text.trim() !== '') {
    assertPublicTextAllowed(text)
  }

  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  await requireLogin(account)
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const chromeVersion = await readChromeVersion(handle.debugBase)
  const tab = await openTab(handle.debugBase, 'about:blank', mcpLogDirFor('comment'))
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
      const marker = firstLineOf(text)
      await box.pin(marker)
      record.pinned = marker
    }
    await box.open(bvid)
    await box.scrollToList()
    record.after = await box.listTexts()
    record.afterCount = await box.count()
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
        control: commentControlInput(
          {
            bvid,
            account,
            ...(text === undefined ? {} : { text }),
            readOnly,
            pin,
            ...(pinMatch === undefined ? {} : { pinMatch }),
            ...(deleteMatch === undefined ? {} : { deleteMatch }),
          },
          chromeVersion,
        ),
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
    await sleep(0)
  }
  return record
}
