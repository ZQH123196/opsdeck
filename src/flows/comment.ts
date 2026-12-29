/**
 * 评论流程：发、读、置顶、删除。
 *
 * 每次写操作后重新打开作品页读一次列表。评论区不会就地刷新，
 * 不重新加载就看不到真实结果。
 */

import { assertPublicTextAllowed } from '../policy/content-policy.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import type { PostedComment } from '../page/comment-box.js'
import { CommentBox, firstLineOf } from '../page/comment-box.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'

import { runWriteFlow, type WriteFlowDeps } from './write-flow.js'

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
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

export async function runComment(options: CommentOptions): Promise<CommentRecord> {
  const {
    bvid,
    account = DEFAULT_ACCOUNT,
    text,
    readOnly = false,
    pin = false,
    pinMatch,
    deleteMatch,
    keepPage = false,
    deps,
  } = options
  if (!readOnly && deleteMatch === undefined && pinMatch === undefined && (text === undefined || text.trim() === '')) {
    throw new OpsdeckError('CONFIG_INVALID', '发评论要给 --text。', 2)
  }
  if (text !== undefined && text.trim() !== '') {
    assertPublicTextAllowed(text)
  }

  return await runWriteFlow<CommentRecord>({
    kind: 'comment',
    account,
    keepPage,
    deps,
    createRecord: (startedAt) => ({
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
    }),
    control: (chromeVersion) =>
      commentControlInput(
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
    run: async ({ channel, record }) => {
      const box = new CommentBox(channel)
      let currentStage = 'open'
      let sideEffect = false
      try {
        await box.open(bvid)
        await box.scrollToList()
        record.before = await box.listTexts()
        record.beforeCount = await box.count()

        if (pinMatch !== undefined && (text === undefined || text.trim() === '')) {
          currentStage = 'pin'
          sideEffect = true
          await box.pin(pinMatch)
          record.pinned = pinMatch
          await box.open(bvid)
          await box.scrollToList()
          record.after = await box.listTexts()
          record.afterCount = await box.count()
          return
        }

        if (deleteMatch !== undefined) {
          currentStage = 'delete'
          sideEffect = true
          const result = await box.delete(deleteMatch)
          record.deleted = result.deleted
          record.after = await box.listTexts()
          record.afterCount = await box.count()
          return
        }

        if (readOnly) {
          record.after = record.before
          record.afterCount = record.beforeCount
          return
        }

        if (text === undefined) {
          throw new OpsdeckError('CONFIG_INVALID', '发评论要给 --text。', 2)
        }
        currentStage = 'comment-post'
        sideEffect = true
        record.posted = await box.post(text)
        currentStage = 'post-check'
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
      } catch (error) {
        throw withErrorContext(error, {
          failedStage: isOpsdeckError(error) && error.failedStage !== undefined ? error.failedStage : currentStage,
          mayHaveSiteSideEffect:
            isOpsdeckError(error) && error.mayHaveSiteSideEffect !== undefined ? error.mayHaveSiteSideEffect : sideEffect,
        })
      }
    },
  })
}
