/**
 * 锁死公开文字策略：只谈作品，不谈账号自己。
 */

import { describe, expect, it } from 'vitest'

import { OpsdeckError } from '../errors.js'

import { assertPublicTextAllowed, checkPublicText } from './content-policy.js'

// 已上线的那条书评，必须通过。
const REVIEW =
  '【8.5 分 · 玄幻】邪神流 + 领主种田 + 第四天灾\n\n' +
  '主角是贵族次子昆，开局一块王国边境的危险领地。\n' +
  '六角丰饶印记一角一角解锁：分享、肥沃、生长。\n' +
  '从拓荒、开垦、驯化魔兽到金色麦浪，越看越上头。\n\n' +
  '两个世界被第四天灾接在一起，前期慢热，熬过拓荒就顺了。\n' +
  '适合喜欢种田基建的读者。'

describe('作品向文字放行', () => {
  it('书评正文通过', () => {
    expect(checkPublicText(REVIEW).allowed).toBe(true)
  })

  it('只谈书的特点也通过', () => {
    expect(checkPublicText('补一句：这本主要是建设线，打斗篇幅少。').allowed).toBe(true)
  })
})

describe('自述文字拦下', () => {
  it('透露制作进度被拦', () => {
    const verdict = checkPublicText('这本已经在做有声书，做完会放到这个账号。')
    expect(verdict.allowed).toBe(false)
    expect(verdict.hits.length).toBeGreaterThan(0)
  })

  it('承诺未来动作被拦', () => {
    expect(checkPublicText('敬请期待，马上上线。').allowed).toBe(false)
  })

  it('暴露账号身份被拦', () => {
    expect(checkPublicText('本账号会持续更新。').allowed).toBe(false)
  })

  it('守卫直接抛退 2 的错误', () => {
    expect(() => assertPublicTextAllowed('我们在做配音')).toThrow(OpsdeckError)
    try {
      assertPublicTextAllowed('我们在做配音')
    } catch (error) {
      expect((error as OpsdeckError).exitCode).toBe(2)
    }
  })
})

describe('分场景词表', () => {
  it('评论与回复最严：内容形态词也拦下', () => {
    expect(checkPublicText('这是一本有声书', 'comment').allowed).toBe(false)
  })

  it('公开投稿允许描述内容形态，仍拦账号身份与运营词', () => {
    expect(checkPublicText('丰饶之主 有声书 男声演播', 'public').allowed).toBe(true)
    expect(checkPublicText('本账号计划更新', 'public').allowed).toBe(false)
  })

  it('仅自己可见测试稿允许测试进度，仍拦身份与承诺', () => {
    expect(checkPublicText('制作中的测试稿件', 'self-test').allowed).toBe(true)
    expect(checkPublicText('本账号制作中', 'self-test').allowed).toBe(false)
    expect(checkPublicText('敬请期待后续', 'self-test').allowed).toBe(false)
  })
})
