/**
 * 页面级人机验证 / 风控提示检测。
 *
 * 只识别并让人处理，不尝试绕过。命中后统一抛 HUMAN_REQUIRED（退 2），
 * 带 failedStage、mayHaveSiteSideEffect 与可操作提示。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { humanRequiredError } from '../errors.js'

const RISK_PATTERNS = [
  '请完成安全验证',
  '滑动验证',
  '拖动滑块',
  '点击进行验证',
  '完成安全验证',
  '操作过于频繁',
  '访问过于频繁',
  '账号存在风险',
  '当前环境异常',
  '检测到异常',
]

const JS_DETECT_RISK = `(() => {
  const url = location.href || '';
  if (/passport\\.bilibili\\.com\\/login|\\/captcha|geetest/i.test(url)) {
    return '页面跳转到登录或人机验证地址：' + url;
  }
  const patterns = ${JSON.stringify(RISK_PATTERNS)};
  const text = document.body ? document.body.innerText : '';
  const hit = patterns.find(pattern => text.includes(pattern));
  if (hit) return '页面出现提示：' + hit;
  const node = document.querySelector('.geetest_panel, .geetest_holder, #geetest, .bili-captcha, .captcha-modal');
  if (node) return '页面出现验证码控件';
  return null;
})()`

/** 读当前页面是否需要人工验证。返回原因；不需要时返回 null。 */
export async function detectHumanIntervention(channel: ConsoleChannel): Promise<string | null> {
  const raw = await channel.evaluate(JS_DETECT_RISK)
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
}

/** 命中人机验证或风控提示时立即退 2，禁止循环重试。 */
export async function assertNoHumanIntervention(
  channel: ConsoleChannel,
  failedStage: string,
  mayHaveSiteSideEffect: boolean,
): Promise<void> {
  const reason = await detectHumanIntervention(channel)
  if (reason === null) return
  throw humanRequiredError(`需要人工处理：${reason}`, {
    failedStage,
    mayHaveSiteSideEffect,
    hint: '由人在专用 Chrome 完成验证或登录后再重试；本工具不绕过人机验证，也不自动循环重试。',
  })
}
