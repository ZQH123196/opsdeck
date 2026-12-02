/**
 * 端到端授权闸门。
 *
 * 端到端测试会真实投递、真实发评论，不能误跑。
 * 三个环境变量缺一个就跳过全部端到端用例，退出码仍然是 0。
 *
 * OPSDECK_E2E=1                放行开关
 * OPSDECK_E2E_ACCOUNT=main     用哪个账号
 * OPSDECK_E2E_MAX_WRITES=2     本次允许的写操作次数上限
 */

export interface E2eGate {
  enabled: boolean
  account: string
  maxWrites: number
  reason: string
}

export function readGate(): E2eGate {
  const flag = process.env['OPSDECK_E2E']
  const account = process.env['OPSDECK_E2E_ACCOUNT']
  const maxWrites = Number(process.env['OPSDECK_E2E_MAX_WRITES'] ?? '0')
  if (flag !== '1') {
    return { enabled: false, account: account ?? 'main', maxWrites, reason: '没有设置 OPSDECK_E2E=1' }
  }
  if (account === undefined || account === '') {
    return { enabled: false, account: 'main', maxWrites, reason: '没有设置 OPSDECK_E2E_ACCOUNT' }
  }
  if (!Number.isInteger(maxWrites) || maxWrites < 1) {
    return { enabled: false, account, maxWrites, reason: 'OPSDECK_E2E_MAX_WRITES 必须是正整数' }
  }
  return { enabled: true, account, maxWrites, reason: '已授权' }
}

export const gate = readGate()

/** 写操作计数。超过上限直接抛错，防止一个用例跑出一串真实操作。 */
export class WriteBudget {
  private used = 0

  constructor(private readonly limit: number) {}

  take(what: string): void {
    this.used += 1
    if (this.used > this.limit) {
      throw new Error(`写操作次数超上限：${what}（上限 ${this.limit}）`)
    }
  }
}
