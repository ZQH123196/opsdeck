/**
 * 评论目标解析。
 *
 * 在流程图和页面模型之间：给定全量评论列表（含 rpid）与选择条件，
 * 返回唯一目标。零条与多条都不猜，多条退 2 并列出候选与 rpid。
 */

import { OpsdeckError } from '../errors.js'
import type { CommentEntry } from '../page/comment-box.js'

export interface CommentSelector {
  /** 正文片段匹配。与 rpid 互斥。 */
  readonly match?: string | undefined
  /** 精确 rpid。与片段匹配互斥。 */
  readonly rpid?: number | undefined
}

export interface ResolveContext {
  /** 失败阶段，例如 pin / delete / reply-post。 */
  readonly stage: string
  /** 目标名称，用于错误消息里的「评论」或「回复对象」。 */
  readonly subject?: string
}

/** 候选片段：压成单行并截断，避免错误消息过长。 */
export function commentSnippet(text: string, max = 80): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= max) return singleLine
  return `${singleLine.slice(0, max)}…`
}

export function resolveCommentTarget(
  entries: readonly CommentEntry[],
  selector: CommentSelector,
  context: ResolveContext,
): CommentEntry {
  const subject = context.subject ?? '评论'
  const base = { failedStage: context.stage, mayHaveSiteSideEffect: false }

  if (selector.match !== undefined && selector.rpid !== undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '片段匹配与 --rpid 不能同时使用。', 2)
  }

  if (selector.rpid !== undefined) {
    if (!Number.isInteger(selector.rpid) || selector.rpid <= 0) {
      throw new OpsdeckError('CONFIG_INVALID', `--rpid 必须是正整数，收到 ${JSON.stringify(selector.rpid)}。`, 2)
    }
    const hits = entries.filter((entry) => entry.rpid === selector.rpid)
    if (hits.length === 0) {
      throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', `全量评论列表里没有 rpid=${selector.rpid} 的${subject}。`, 2, {
        ...base,
        hint: '用 opsdeck comments <bvid> 或 --read 核对 rpid 后重试。',
      })
    }
    if (hits.length > 1) {
      const candidates = hits.map((entry) => ({
        rpid: entry.rpid,
        snippet: commentSnippet(entry.text),
      }))
      throw ambiguousError(subject, `rpid=${selector.rpid}`, candidates, {
        ...base,
        hint: '同一 rpid 命中多条评论，先人工核对评论列表。',
      })
    }
    return hits[0] as CommentEntry
  }

  const match = selector.match?.trim() ?? ''
  if (match === '') {
    throw new OpsdeckError('CONFIG_INVALID', '按片段匹配时必须给非空片段。', 2)
  }
  const hits = entries.filter((entry) => entry.text.includes(match))
  if (hits.length === 0) {
    throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', `全量评论列表里没有正文含「${match}」的${subject}。`, 2, {
      ...base,
      hint: '用 opsdeck comments <bvid> 或 --read 核对评论后重试。',
    })
  }
  if (hits.length > 1) {
    const candidates = hits.map((entry) => ({
      rpid: entry.rpid,
      snippet: commentSnippet(entry.text),
    }))
    throw ambiguousError(subject, `含「${match}」`, candidates, {
      ...base,
      hint: '用 --rpid <id> 精确指定目标评论后重试；不要盲选第一条。',
    })
  }
  return hits[0] as CommentEntry
}

function ambiguousError(
  subject: string,
  condition: string,
  candidates: ReadonlyArray<{ rpid: number | null; snippet: string }>,
  context: { failedStage: string; mayHaveSiteSideEffect: boolean; hint: string },
): OpsdeckError {
  const lines = candidates
    .map((candidate, index) => `${index + 1}. rpid=${candidate.rpid ?? '未知'} 「${candidate.snippet}」`)
    .join('；')
  return new OpsdeckError(
    'COMMENT_TARGET_AMBIGUOUS',
    `${subject}命中 ${candidates.length} 条（${condition}），拒绝盲选。候选：${lines}`,
    2,
    {
      ...context,
      details: { candidates },
    },
  )
}
