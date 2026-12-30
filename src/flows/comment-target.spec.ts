import { describe, expect, it } from 'vitest'

import type { CommentEntry } from '../page/comment-box.js'
import { OpsdeckError } from '../errors.js'

import { commentSnippet, resolveCommentTarget } from './comment-target.js'

const ENTRIES: CommentEntry[] = [
  { rpid: 101, text: '重复片段 第一条评论' },
  { rpid: 102, text: '重复片段 第二条评论' },
  { rpid: 203, text: '另一条评论' },
]

describe('resolveCommentTarget', () => {
  it('片段只命中一条时返回该条与 rpid', () => {
    expect(resolveCommentTarget(ENTRIES, { match: '另一条' }, { stage: 'pin' })).toEqual(ENTRIES[2])
  })

  it('片段命中多条时退 2 并列出候选片段与 rpid，拒绝盲选', () => {
    let caught: unknown
    try {
      resolveCommentTarget(ENTRIES, { match: '重复片段' }, { stage: 'pin', subject: '评论' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({
      code: 'COMMENT_TARGET_AMBIGUOUS',
      exitCode: 2,
      failedStage: 'pin',
      mayHaveSiteSideEffect: false,
    })
    const message = (caught as Error).message
    expect(message).toMatch(/命中 2 条/)
    expect(message).toMatch(/rpid=101/)
    expect(message).toMatch(/rpid=102/)
    expect(message).toMatch(/重复片段 第一条评论/)
    expect((caught as OpsdeckError).details).toEqual({
      candidates: [
        { rpid: 101, snippet: '重复片段 第一条评论' },
        { rpid: 102, snippet: '重复片段 第二条评论' },
      ],
    })
  })

  it('rpid 精确定位不受同文本重复影响', () => {
    expect(resolveCommentTarget(ENTRIES, { rpid: 102 }, { stage: 'delete' })).toEqual(ENTRIES[1])
  })

  it('rpid 不在全量列表里时退 2', () => {
    expect(() => resolveCommentTarget(ENTRIES, { rpid: 999 }, { stage: 'delete' })).toThrow(
      expect.objectContaining({ code: 'COMMENT_TARGET_NOT_FOUND', exitCode: 2 }),
    )
  })

  it('片段匹配不到时退 2', () => {
    expect(() => resolveCommentTarget(ENTRIES, { match: '找不到' }, { stage: 'pin' })).toThrow(
      expect.objectContaining({ code: 'COMMENT_TARGET_NOT_FOUND', exitCode: 2 }),
    )
  })

  it('片段与 rpid 互斥', () => {
    expect(() =>
      resolveCommentTarget(ENTRIES, { match: '另一条', rpid: 203 }, { stage: 'pin' }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', exitCode: 2 }))
  })

  it('候选片段按单行截断', () => {
    expect(commentSnippet('第一行\n第二行', 5)).toBe('第一行 第…')
  })
})
