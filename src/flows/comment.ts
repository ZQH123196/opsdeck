/**
 * 评论流程：发、读、置顶、删除。
 *
 * 每次写操作后重新打开作品页读一次列表。评论区不会就地刷新，
 * 不重新加载就看不到真实结果。
 *
 * 匹配目标一律基于全量评论列表：命中多条退 2 并列出候选与 rpid，
 * 或用 --rpid 精确指定。纯读 --read 不落写操作 control.json。
 */

import { assertPublicTextAllowed } from '../policy/content-policy.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import type { CommentEntry, CommentTarget, PostedComment } from '../page/comment-box.js'
import { CommentBox, firstLineOf } from '../page/comment-box.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'

import { resolveCommentTarget } from './comment-target.js'
import { runWriteFlow, type WriteFlowDeps } from './write-flow.js'

export interface CommentRecord extends RunRecord {
  bvid: string
  before: string[]
  beforeCount: number | null
  /** 本次操作目标评论的 rpid；按片段匹配且页面读不到 rpid 时为 null。 */
  targetRpid: number | null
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
    delete?: boolean
    deleteMatch?: string
    rpid?: number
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
      delete: input.delete ?? false,
      deleteMatch: input.deleteMatch ?? null,
      rpid: input.rpid ?? null,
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
  delete?: boolean
  deleteMatch?: string
  rpid?: number
  keepPage?: boolean
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

function validateOptions(options: CommentOptions): void {
  const { text, readOnly = false, pin = false, pinMatch, delete: deleteAction = false, deleteMatch, rpid } = options
  const hasText = text !== undefined && text.trim() !== ''

  if (readOnly) {
    if (
      text !== undefined ||
      pin ||
      pinMatch !== undefined ||
      deleteAction ||
      deleteMatch !== undefined ||
      rpid !== undefined
    ) {
      throw new OpsdeckError('CONFIG_INVALID', '--read 只读诊断不能与 --text、置顶、删除或 --rpid 同时使用。', 2)
    }
    return
  }

  if (pinMatch !== undefined && deleteMatch !== undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '--pin-match 与 --delete-match 只能选一个。', 2)
  }
  if (rpid !== undefined) {
    if (pinMatch !== undefined || deleteMatch !== undefined) {
      throw new OpsdeckError('CONFIG_INVALID', '--rpid 与片段匹配（--pin-match / --delete-match）互斥。', 2)
    }
    if (hasText) {
      throw new OpsdeckError('CONFIG_INVALID', '--rpid 不能与 --text 同时使用。', 2)
    }
    if (pin && deleteAction) {
      throw new OpsdeckError('CONFIG_INVALID', '--pin 与 --delete 只能选一个。', 2)
    }
    if (!pin && !deleteAction) {
      throw new OpsdeckError('CONFIG_INVALID', '用 --rpid 时必须搭配 --pin 或 --delete。', 2)
    }
    if (!Number.isInteger(rpid) || rpid <= 0) {
      throw new OpsdeckError('CONFIG_INVALID', `--rpid 必须是正整数，收到 ${JSON.stringify(rpid)}。`, 2)
    }
    return
  }
  if (deleteAction) {
    throw new OpsdeckError('CONFIG_INVALID', '--delete 需要搭配 --rpid <id>。', 2)
  }
  if (pinMatch !== undefined) {
    if (hasText) {
      throw new OpsdeckError('CONFIG_INVALID', '--pin-match 不能与 --text 同时使用。', 2)
    }
    return
  }
  if (deleteMatch !== undefined) {
    if (hasText) {
      throw new OpsdeckError('CONFIG_INVALID', '--delete-match 不能与 --text 同时使用。', 2)
    }
    if (pin) {
      throw new OpsdeckError('CONFIG_INVALID', '--delete-match 不能与 --pin 同时使用。', 2)
    }
    return
  }
  if (!hasText) {
    throw new OpsdeckError(
      'CONFIG_INVALID',
      '发评论要给 --text；置顶给 --pin-match <片段> 或 --rpid <id> --pin；删除给 --delete-match <片段> 或 --rpid <id> --delete。',
      2,
    )
  }
}

function recordTexts(entries: readonly CommentEntry[]): string[] {
  return entries.map((entry) => entry.text.slice(0, 240))
}

export async function runComment(options: CommentOptions): Promise<CommentRecord> {
  validateOptions(options)
  const {
    bvid,
    account = DEFAULT_ACCOUNT,
    text,
    readOnly = false,
    pin = false,
    pinMatch,
    delete: deleteAction = false,
    deleteMatch,
    rpid,
    keepPage = false,
    deps,
  } = options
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
      targetRpid: null,
      posted: null,
      pinned: null,
      deleted: null,
      after: [],
      afterCount: null,
      runDir: null,
    }),
    control: readOnly
      ? null
      : (chromeVersion) =>
          commentControlInput(
            {
              bvid,
              account,
              ...(text === undefined ? {} : { text }),
              readOnly,
              pin,
              ...(pinMatch === undefined ? {} : { pinMatch }),
              ...(deleteAction ? { delete: true } : {}),
              ...(deleteMatch === undefined ? {} : { deleteMatch }),
              ...(rpid === undefined ? {} : { rpid }),
            },
            chromeVersion,
          ),
    run: async ({ channel, record }) => {
      const box = new CommentBox(channel)
      let currentStage = 'open'
      let sideEffect = false
      const targetOf = (entry: CommentEntry): CommentTarget => ({ rpid: entry.rpid, text: entry.text })
      try {
        await box.open(bvid)
        await box.scrollToList()
        const entries = await box.listEntries()
        const resolve = (selector: { match?: string; rpid?: number }, stage: string): CommentEntry =>
          resolveCommentTarget(entries, selector, { stage, subject: '评论' })
        record.before = recordTexts(entries)
        record.beforeCount = await box.count()

        if (readOnly) {
          record.after = record.before
          record.afterCount = record.beforeCount
          return
        }

        const reload = async (): Promise<CommentEntry[]> => {
          if (box.bvid === null) throw new OpsdeckError('PAGE_NOT_READY', '没有记录作品 BV 号。')
          await box.open(bvid)
          await box.scrollToList()
          return await box.listEntries()
        }

        if (rpid !== undefined) {
          const deleting = deleteAction
          currentStage = deleting ? 'delete' : 'pin'
          const selected = resolve({ rpid }, currentStage)
          record.targetRpid = selected.rpid
          sideEffect = true
          if (deleting) {
            const result = await box.delete(targetOf(selected))
            record.deleted = result.deleted
            const afterEntries = await box.listEntries()
            record.after = recordTexts(afterEntries)
            record.afterCount = await box.count()
            return
          }
          await box.pin(targetOf(selected))
          record.pinned = selected.text
          const afterEntries = await reload()
          record.after = recordTexts(afterEntries)
          record.afterCount = await box.count()
          return
        }

        if (pinMatch !== undefined) {
          currentStage = 'pin'
          const selected = resolve({ match: pinMatch }, currentStage)
          record.targetRpid = selected.rpid
          sideEffect = true
          await box.pin(targetOf(selected))
          record.pinned = selected.text
          const afterEntries = await reload()
          record.after = recordTexts(afterEntries)
          record.afterCount = await box.count()
          return
        }

        if (deleteMatch !== undefined) {
          currentStage = 'delete'
          const selected = resolve({ match: deleteMatch }, currentStage)
          record.targetRpid = selected.rpid
          sideEffect = true
          const result = await box.delete(targetOf(selected))
          record.deleted = result.deleted
          const afterEntries = await box.listEntries()
          record.after = recordTexts(afterEntries)
          record.afterCount = await box.count()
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
          const afterPost = await reload()
          const postedRpid = record.posted.rpid
          let selected =
            postedRpid === null
              ? undefined
              : afterPost.find((entry) => entry.rpid === postedRpid)
          if (selected === undefined) {
            selected = resolveCommentTarget(afterPost, { match: firstLineOf(text) }, { stage: 'pin', subject: '评论' })
          }
          record.targetRpid = selected.rpid
          await box.pin(targetOf(selected))
          record.pinned = selected.text
        }
        const afterEntries = await reload()
        record.after = recordTexts(afterEntries)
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
