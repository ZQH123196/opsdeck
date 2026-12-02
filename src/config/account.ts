/**
 * 账号标识。
 *
 * 账号名决定专用 Chrome 的 profile 目录与 CDP 端口，格式只能有一份定义。
 */

export const DEFAULT_ACCOUNT = 'main'

const ACCOUNT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

export function validateAccountName(account: string): string {
  if (!ACCOUNT_PATTERN.test(account)) {
    throw new Error(`账号名只允许小写字母、数字、下划线与连字符：${JSON.stringify(account)}`)
  }
  return account
}

export function isAccountName(account: string): boolean {
  return ACCOUNT_PATTERN.test(account)
}
