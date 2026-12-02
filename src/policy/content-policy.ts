/**
 * 公开文字的内容策略。
 *
 * 评论与回复会挂在公开作品下面，等于对外发言。策略是硬约束：
 * 只谈作品本身，不透露账号自身的任何信息。
 *
 * 违反策略的文字在开浏览器之前就拦下，退 2。
 * 这条规则不接受参数开关：没有「本次例外」。
 */

import { OpsdeckError } from '../errors.js'

/** 身份类：指向运营方自己的说法。 */
const IDENTITY_TERMS = ['账号', '频道', 'UP主', 'up主', '本号', '官方', '我们', '本人']

/** 运营类：暴露计划、进度、动作的说法。 */
const OPERATION_TERMS = [
  '上线',
  '更新',
  '排期',
  '计划',
  '制作',
  '做完',
  '发布',
  '上传',
  '连载',
  '进度',
  '预告',
  '筹备',
]

/** 形态类：暴露账号在做什么形态的内容。 */
const FORMAT_TERMS = ['有声书', '配音', '朗读', '字幕', 'AI配音', 'AI 配音', '剪辑']

/** 承诺类：对未来行为的承诺。 */
const PROMISE_TERMS = ['敬请期待', '即将', '马上', '会放到', '会更新', '会出', '稍后']

export interface ContentVerdict {
  allowed: boolean
  /** 命中的禁用词。空数组表示通过。 */
  hits: string[]
  /** 人读的拒绝原因。 */
  reason: string | null
}

/** 检查一段准备公开发布的文字。 */
export function checkPublicText(text: string): ContentVerdict {
  const normalized = text.toLowerCase()
  const hits: string[] = []
  for (const group of [IDENTITY_TERMS, OPERATION_TERMS, FORMAT_TERMS, PROMISE_TERMS]) {
    for (const term of group) {
      if (normalized.includes(term.toLowerCase())) {
        hits.push(term)
      }
    }
  }
  if (hits.length === 0) {
    return { allowed: true, hits: [], reason: null }
  }
  return {
    allowed: false,
    hits,
    reason:
      `内容命中了禁用的自述词：${hits.join('、')}。\n` +
      '评论与回复只谈作品本身，不透露账号身份、运营计划、制作进度与承诺。\n' +
      '见 docs/content-policy.md。',
  }
}

/** 策略守卫。不通过直接退 2，不做「先发后提醒」。 */
export function assertPublicTextAllowed(text: string): void {
  const verdict = checkPublicText(text)
  if (!verdict.allowed) {
    throw new OpsdeckError('HUMAN_REQUIRED', verdict.reason ?? '内容不符合公开文字策略。', 2)
  }
}
