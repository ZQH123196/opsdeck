/**
 * 真实评论：发、置顶、删除、回复。
 * 需要 OPSDECK_E2E_VIDEO 指向一个自己能访问的作品。
 *
 * 用例自己收拾现场：先发一条临时评论，回复它，再把临时评论删掉。
 * 删根评论会连带删掉它的回复。
 */

import { describe, expect, it } from 'vitest'

import { runComment } from '../src/flows/comment.js'
import { runReply } from '../src/flows/reply.js'

import { gate, WriteBudget } from './gate.js'

const video = process.env['OPSDECK_E2E_VIDEO']
const marker = `端到端测试 ${new Date().toISOString().slice(11, 19)}`

describe.skipIf(!gate.enabled || video === undefined)('真实评论', () => {
  it('发、置顶、回复、删除各一次', async () => {
    const budget = new WriteBudget(gate.maxWrites)
    const bvid = video as string

    budget.take('post')
    const posted = await runComment({ bvid, text: marker, pin: true })
    expect(posted.posted?.ok).toBe(true)
    expect(posted.pinned).not.toBeNull()

    budget.take('reply')
    const replied = await runReply({ bvid, match: marker, text: `${marker} 的回复` })
    expect(replied.appeared).toBe(true)

    budget.take('delete')
    const deleted = await runComment({ bvid, deleteMatch: marker })
    expect(deleted.deleted).toBe(marker)
    expect(deleted.after.some((row) => row.includes(marker))).toBe(false)
  }, 15 * 60 * 1000)
})
