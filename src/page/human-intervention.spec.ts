import { describe, expect, it } from 'vitest'

import type { ConsoleChannel } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'
import { assertNoHumanIntervention, detectHumanIntervention } from './human-intervention.js'

function fakeChannel(answer: unknown): ConsoleChannel {
  return {
    evaluate: async () => answer,
  } as unknown as ConsoleChannel
}

describe('human-intervention', () => {
  it('页面没有验证或风控提示时返回 null 并放行', async () => {
    expect(await detectHumanIntervention(fakeChannel(null))).toBeNull()
    await expect(assertNoHumanIntervention(fakeChannel(null), 'upload', true)).resolves.toBeUndefined()
  })

  it('命中提示时返回原因并抛结构化 HUMAN_REQUIRED，退 2', async () => {
    expect(await detectHumanIntervention(fakeChannel('页面出现提示：滑动验证'))).toBe('页面出现提示：滑动验证')
    let caught: unknown
    try {
      await assertNoHumanIntervention(fakeChannel('页面出现提示：滑动验证'), 'submit', true)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({
      code: 'HUMAN_REQUIRED',
      exitCode: 2,
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
    })
  })

  it('空白字符串不视为命中', async () => {
    expect(await detectHumanIntervention(fakeChannel('   '))).toBeNull()
  })
})
