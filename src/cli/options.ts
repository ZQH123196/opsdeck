/** 全局选项。所有命令都从 program 的同一份 opts 读。 */

import { OpsdeckError } from '../errors.js'

export interface GlobalOptions {
  account?: string
  json?: boolean
}

export { DEFAULT_ACCOUNT } from '../config/account.js'

/** 数字参数校验。命令行输入一律先过这里，非法值不走业务。 */
export function parseCount(value: string, name: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new OpsdeckError('CONFIG_INVALID', `${name} 必须是正整数，收到 ${JSON.stringify(value)}。`, 2)
  }
  return parsed
}

const BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/

export function parseBvid(value: string): string {
  if (!BVID_PATTERN.test(value)) {
    throw new OpsdeckError('CONFIG_INVALID', `BV 号格式不对：${JSON.stringify(value)}。`, 2)
  }
  return value
}
