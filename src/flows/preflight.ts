/** 投稿与编辑前置硬拦截。全部在打开浏览器或改动站点之前执行。 */

import type { PublishConfig, Visibility } from '../config/publish-config.js'
import { assertCoverVerified, type CoverVerificationResult } from '../cover/verify-cover.js'
import { withErrorContext } from '../errors.js'
import { assertPublishTextAllowed } from '../policy/content-policy.js'

export interface PublishPreflightResult {
  coverVerification: CoverVerificationResult | null
}

export function scenarioForVisibility(visibility: Visibility): 'public' | 'self-test' {
  return visibility === 'public' ? 'public' : 'self-test'
}

/** 在动浏览器前校验投稿配置的文字与封面。 */
export function assertPublishPreflight(config: PublishConfig): PublishPreflightResult {
  const scenario = scenarioForVisibility(config.visibility)
  assertPublishTextAllowed(config.title, scenario, 'form.title')
  assertPublishTextAllowed(config.description, scenario, 'form.description')
  config.tags.forEach((tag, index) => {
    assertPublishTextAllowed(tag, scenario, `form.tags[${index}]`)
  })
  if (config.cover === null) {
    return { coverVerification: null }
  }
  try {
    const coverVerification = assertCoverVerified(config.cover)
    return { coverVerification }
  } catch (error) {
    throw withErrorContext(error, { failedStage: 'preflight', mayHaveSiteSideEffect: false })
  }
}
