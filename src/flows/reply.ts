/**
 * 回复流程：在指定评论下回复一条内容。
 *
 * 回复挂在被回复的评论下面，不新增顶层条目，所以核对要看同一条评论的正文。
 */

import { assertPublicTextAllowed } from '../policy/content-policy.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import type { PostedComment } from '../page/comment-box.js'
import { CommentBox, firstLineOf } from '../page/comment-box.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'

import { runWriteFlow, type WriteFlowDeps } from './write-flow.js'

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
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

export async function runReply(options: ReplyOptions): Promise<ReplyRecord> {
  const { bvid, match, text, account = DEFAULT_ACCOUNT, keepPage = false, deps } = options
  if (text.trim() === '') {
    throw new OpsdeckError('CONFIG_INVALID', '回复内容不能为空。', 2)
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
      match,
      before: [],
      posted: null,
      after: [],
      appeared: false,
      runDir: null,
    }),
    control: (chromeVersion) => replyControlInput({ bvid, account, match, text }, chromeVersion),
    run: async ({ channel, record }) => {
      const box = new CommentBox(channel)
      let currentStage = 'open'
      let sideEffect = false
      try {
        await box.open(bvid)
        await box.scrollToList()
        record.before = await box.allTexts()
        if (!record.before.some((row) => row.includes(match))) {
          throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', `列表里没有正文含「${match}」的评论。`)
        }
        currentStage = 'reply-post'
        sideEffect = true
        record.posted = await box.reply(match, text)
        currentStage = 'post-check'
        await box.open(bvid)
        await box.scrollToList()
        record.after = await box.allTexts()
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
