import { describe, expect, it } from 'vitest'

import { parseSubmitAnswer } from './publish.js'

/**
 * 投稿应答的解析口径。
 *
 * 判据：读不懂就是读不懂。返回 null 让调用方把「没有应答」与「应答读不懂」分开处理，
 * 不要猜一个默认 code 出来。
 */

describe('parseSubmitAnswer', () => {
  it('读得出作品号与 code', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: 0, data: { bvid: 'BV1xx411c7mD' } }))
    expect(answer).toEqual({ bvid: 'BV1xx411c7mD', code: 0, message: null })
  })

  it('作品号另一个字段名也认', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: 0, data: { bvidstr: 'BV1yy411c7mE' } }))
    expect(answer?.bvid).toBe('BV1yy411c7mE')
  })

  it('站点拒绝时带上 code 与提示语', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: -400, message: '稿件标题不合法' }))
    expect(answer).toEqual({ bvid: null, code: -400, message: '稿件标题不合法' })
  })

  it('应答体不是 JSON 时返回 null，不猜', () => {
    expect(parseSubmitAnswer('<html>502</html>')).toBeNull()
  })

  it('应答体是空串时返回 null', () => {
    expect(parseSubmitAnswer('')).toBeNull()
  })

  it('缺 data 时作品号是 null，code 照原样读', () => {
    expect(parseSubmitAnswer(JSON.stringify({ code: 0 }))).toEqual({
      bvid: null,
      code: 0,
      message: null,
    })
  })
})
