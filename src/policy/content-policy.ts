/**
 * 文字内容策略。
 *
 * 分场景执行，词表都是硬约束，不接受「本次例外」：
 * - comment：评论与回复只谈作品本身，不透露身份、运营、制作进度、内容形态与承诺。
 * - public：公开投稿/公开编辑。标题、标签与简介允许描述内容形态，其他自述词仍拦下。
 * - self-test：仅自己可见的测试稿。允许内部测试与进度表述，仍拦账号身份与未来承诺。
 *
 * 违反策略的文字在动浏览器之前就拦下，退 2。
 */

import { humanRequiredError, OpsdeckError } from '../errors.js'

export type ContentScenario = 'comment' | 'public' | 'self-test'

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

/** 形态类：暴露内容在做什么形态。公开投稿元数据可以描述内容形态，评论与回复不行。 */
const FORMAT_TERMS = ['有声书', '配音', '朗读', '字幕', 'AI配音', 'AI 配音', '剪辑']

/** 承诺类：对未来行为的承诺。 */
const PROMISE_TERMS = ['敬请期待', '即将', '马上', '会放到', '会更新', '会出', '稍后']

interface TermGroup {
  name: string
  terms: readonly string[]
}

const GROUPS: Record<string, TermGroup> = {
  identity: { name: '账号身份', terms: IDENTITY_TERMS },
  operation: { name: '运营与进度', terms: OPERATION_TERMS },
  format: { name: '内容形态', terms: FORMAT_TERMS },
  promise: { name: '未来承诺', terms: PROMISE_TERMS },
}

const SCENARIOS: Record<ContentScenario, { label: string; groups: TermGroup[] }> = {
  comment: {
    label: '评论与回复',
    groups: [GROUPS.identity!, GROUPS.operation!, GROUPS.format!, GROUPS.promise!],
  },
  public: {
    label: '公开投稿',
    groups: [GROUPS.identity!, GROUPS.operation!, GROUPS.promise!],
  },
  'self-test': {
    label: '仅自己可见测试稿',
    groups: [GROUPS.identity!, GROUPS.promise!],
  },
}

export interface ContentVerdict {
  allowed: boolean
  /** 命中的禁用词。空数组表示通过。 */
  hits: string[]
  /** 人读的拒绝原因。 */
  reason: string | null
}

/** 检查一段准备发布的文字。缺省按评论/回复的最严词表。 */
export function checkPublicText(text: string, scenario: ContentScenario = 'comment'): ContentVerdict {
  const normalized = text.toLowerCase()
  const hits: string[] = []
  const policy = SCENARIOS[scenario]
  for (const group of policy.groups) {
    for (const term of group.terms) {
      if (normalized.includes(term.toLowerCase()) && !hits.includes(term)) {
        hits.push(term)
      }
    }
  }
  if (hits.length === 0) {
    return { allowed: true, hits: [], reason: null }
  }
  const rule =
    scenario === 'comment'
      ? '评论与回复只谈作品本身，不透露账号身份、运营计划、制作进度与承诺。'
      : `${policy.label}不得包含命中的自述词，见 docs/content-policy.md。`
  return {
    allowed: false,
    hits,
    reason: `内容命中了禁用的自述词：${hits.join('、')}。\n${rule}\n见 docs/content-policy.md。`,
  }
}

/** 评论/回复策略守卫。不通过直接退 2，不做「先发后提醒」。 */
export function assertPublicTextAllowed(text: string): void {
  const verdict = checkPublicText(text, 'comment')
  if (!verdict.allowed) {
    throw humanRequiredError(verdict.reason ?? '内容不符合公开文字策略。', {
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
      hint: '按 docs/content-policy.md 改写文字后重试；先去掉命中的自述词。',
    })
  }
}

/** 投稿/编辑文字策略守卫。按可见范围选择场景。 */
export function assertPublishTextAllowed(
  text: string,
  scenario: Exclude<ContentScenario, 'comment'>,
  fieldLabel?: string,
): void {
  const verdict = checkPublicText(text, scenario)
  if (!verdict.allowed) {
    const prefix = fieldLabel === undefined ? '' : `${fieldLabel}：`
    throw humanRequiredError(`${prefix}${verdict.reason ?? '内容不符合公开文字策略。'}`, {
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
      hint: '按 docs/content-policy.md 改写文字后重试；先去掉命中的自述词。',
    })
  }
}
