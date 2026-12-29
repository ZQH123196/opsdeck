import { describe, expect, it } from 'vitest'

import {
  buildDiagnostic,
  humanRequiredError,
  loginRequiredError,
  OpsdeckError,
  withErrorContext,
} from './errors.js'

describe('人机需要的结构化诊断', () => {
  it('登录未登录带阶段、副作用与提示', () => {
    const error = loginRequiredError('没有登录态', {
      failedStage: 'login',
      mayHaveSiteSideEffect: false,
      hint: '先运行 opsdeck login',
    })
    expect(buildDiagnostic(error)).toMatchObject({
      ok: false,
      humanRequired: true,
      code: 'LOGIN_REQUIRED',
      exitCode: 2,
      failedStage: 'login',
      reason: '没有登录态',
      mayHaveSiteSideEffect: false,
      hint: '先运行 opsdeck login',
    })
  })

  it('withErrorContext 只补缺失字段，不覆盖已有阶段与副作用', () => {
    const original = humanRequiredError('验证码', {
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
      hint: '人工处理',
    })
    const decorated = withErrorContext(original, {
      failedStage: 'open',
      mayHaveSiteSideEffect: false,
      details: { entryId: 'q-1' },
    }) as OpsdeckError
    expect(decorated).not.toBe(original)
    expect(buildDiagnostic(decorated)).toMatchObject({
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
      hint: '人工处理',
      details: { entryId: 'q-1' },
    })
  })

  it('非业务错误在补上下文时包装成 UNEXPECTED（退 1），提示仍生效', () => {
    const decorated = withErrorContext(new Error('页面脚本炸了'), {
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
      hint: '先核对站点状态再重试。',
    })
    expect(decorated).toBeInstanceOf(OpsdeckError)
    expect(decorated).toMatchObject({ code: 'UNEXPECTED', exitCode: 1, failedStage: 'submit', mayHaveSiteSideEffect: true })
    expect(buildDiagnostic(decorated)).toMatchObject({
      code: 'UNEXPECTED',
      exitCode: 1,
      humanRequired: false,
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
      hint: '先核对站点状态再重试。',
    })
  })

  it('PUBLISH_UNCONFIRMED 退 2 默认提示先核对再处理', () => {
    const error = new OpsdeckError('PUBLISH_UNCONFIRMED', '提交后没有等到结果。', 2, {
      failedStage: 'submit',
      mayHaveSiteSideEffect: true,
    })
    const diagnostic = buildDiagnostic(error)
    expect(diagnostic).toMatchObject({ exitCode: 2, humanRequired: true, failedStage: 'submit', mayHaveSiteSideEffect: true })
    expect(diagnostic.hint).toMatch(/核对/)
  })

  it('错误细节随诊断输出，不编写代码字段', () => {
    const error = new OpsdeckError('COVER_INVALID', '封面不对', 2, {
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
      details: { failures: ['格式不对'] },
    })
    expect(buildDiagnostic(error).details).toEqual({ failures: ['格式不对'] })
  })
})
