/**
 * 回复流程：在指定评论下回复一条内容。
 *
 * 回复挂在被回复的评论下面，不新增顶层条目，所以核对要看同一条评论的正文。
 * 目标匹配基于全量评论列表：命中多条退 2 并列出候选与 rpid，或用 --rpid 精确指定。
 */

import { assertPublicTextAllowed } from '../policy/content-policy.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import type { PostedComment } from '../page/comment-box.js'
import { CommentBox, firstLineOf } from '../page/comment-box.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'

import { resolveCommentTarget } from './comment-target.js'
import { runWriteFlow, type WriteFlowDeps } from './write-flow.js'

export interface ReplyRecord extends RunRecord {
  bvid: string
  match: string | null
  targetRpid: number | null
  before: string[]
  posted: PostedComment | null
  after: string[]
  appeared: boolean
  runDir: string | null
}

/** 回复写操作的控制文件输入：目标作品、被回复评论片段或 rpid 与回复正文。 */
export function replyControlInput(
  input: { bvid: string; account: string; match?: string; rpid?: number; text: string },
  chromeVersion: string | null,
): ControlInput {
  return {
    params: {
      bvid: input.bvid,
      account: input.account,
      match: input.match ?? null,
      rpid: input.rpid ?? null,
      text: input.text,
    },
    chromeVersion,
  }
}

export interface ReplyOptions {
  bvid: string
  match?: string
  rpid?: number
  text: string
  account?: string
  keepPage?: boolean
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

export async function runReply(options: ReplyOptions): Promise<ReplyRecord> {
  const { bvid, match, rpid, text, account = DEFAULT_ACCOUNT, keepPage = false, deps } = options
  if (text.trim() === '') {
    throw new OpsdeckError('CONFIG_INVALID', '回复内容不能为空。', 2)
  }
  if (match !== undefined && rpid !== undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '--match 与 --rpid 互斥，只能选一个。', 2)
  }
  if (match === undefined && rpid === undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '回复要给 --match <片段> 或 --rpid <id>。', 2)
  }
  if (match !== undefined && match.trim() === '') {
    throw new OpsdeckError('CONFIG_INVALID', '--match 不能为空。', 2)
  }
  if (rpid !== undefined && (!Number.isInteger(rpid) || rpid <= 0)) {
    throw new OpsdeckError('CONFIG_INVALID', `--rpid 必须是正整数，收到 ${JSON.stringify(rpid)}。`, 2)
  }
  assertPublicTextAllowed(text)
  return await runWriteFlow<ReplyRecord>({
    kind: 'reply',
    account,
    keepPage,
    deps,
    createRecord: (startedAt) => ({
      kind: 'reply',
      startedAt,
      finishedAt: startedAt,
      seconds: 0,
      ok: false,
      bvid,
      match: match ?? null,
      targetRpid: null,
      before: [],
      posted: null,
      after: [],
      appeared: false,
      runDir: null,
    }),
    control: (chromeVersion) =>
      replyControlInput(
        {
          bvid,
          account,
          ...(match === undefined ? {} : { match }),
          ...(rpid === undefined ? {} : { rpid }),
          text,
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
        const entries = await box.listEntries()
        record.before = entries.map((entry) => entry.text.slice(0, 240))
        const selected = resolveCommentTarget(
          entries,
          { ...(match === undefined ? {} : { match }), ...(rpid === undefined ? {} : { rpid }) },
          { stage: 'reply-post', subject: '目标评论' },
        )
        record.targetRpid = selected.rpid
        currentStage = 'reply-post'
        sideEffect = true
        record.posted = await box.reply({ rpid: selected.rpid, text: selected.text }, text)
        currentStage = 'post-check'
        await box.open(bvid)
        await box.scrollToList()
        const afterEntries = await box.listEntries()
        record.after = afterEntries.map((entry) => entry.text.slice(0, 240))
        record.appeared = record.after.some((row) => row.includes(firstLineOf(text)))
        if (!record.appeared) {
          throw new OpsdeckError('REPLY_POST_FAILED', '回复发出去之后没有在该评论下出现。')
        }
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
