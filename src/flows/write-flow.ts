/**
 * 写操作的公共生命周期。
 *
 * 四个写流程共有同一段骨架：登录态确认、接入专用 Chrome、读版本、开页、计时、
 * 失败时把错误写进运行记录，收尾时兜底落盘与关页。这里只承载这段骨架，
 * 各流程的业务步骤由调用方传入。
 *
 * 判据：落盘与关页各自兜住异常，任何一个失败都不能盖掉真正的业务错误。
 */

import { ensureChrome, readChromeVersion } from '../console/chrome.js'
import type { ConsoleChannel } from '../console/ports.js'
import { mcpLogDirFor, openTab } from '../console/tabs.js'
import { isOpsdeckError } from '../errors.js'
import { SITE_HOME_URL } from '../page/site.js'
import type { ControlDeps, ControlInput } from '../state/control-file.js'
import type { RunKind, RunRecord } from '../state/run-record.js'
import { writeRunRecord } from '../state/run-record.js'
import { beijingNowIso } from '../util/time.js'

import { requireLogin } from './login.js'

/** 仅供测试注入。缺省直连真实实现。 */
export interface WriteFlowDeps {
  requireLogin?: typeof requireLogin
  ensureChrome?: typeof ensureChrome
  readChromeVersion?: typeof readChromeVersion
  openTab?: typeof openTab
  writeRunRecord?: typeof writeRunRecord
  controlDeps?: ControlDeps
  now?: () => number
}

export interface WriteFlowContext<TRecord extends RunRecord> {
  readonly channel: ConsoleChannel
  readonly record: TRecord
}

export interface WriteFlowInput<TRecord extends RunRecord & { runDir: string | null }> {
  readonly kind: RunKind
  readonly account: string
  readonly keepPage: boolean
  readonly createRecord: (startedAt: string) => TRecord
  /** 控制文件输入；null 表示这次操作不落写操作 control.json（例如纯读诊断）。 */
  readonly control: ((chromeVersion: string | null) => ControlInput) | null
  readonly run: (context: WriteFlowContext<TRecord>) => Promise<void>
  readonly deps?: WriteFlowDeps | undefined
}

/** 从起点到现在的秒数，保留两位小数。 */
export function secondsSince(startedAtMilliseconds: number, now = Date.now()): number {
  return Math.round((now - startedAtMilliseconds) / 10) / 100
}

/**
 * 跑一次写操作。
 *
 * 前置步骤失败（登录态确认、接入专用 Chrome、读版本、开页）直接抛出，不落运行记录：
 * 那时流程还没开始，记录里没有可写的业务取值。
 */
export async function runWriteFlow<TRecord extends RunRecord & { runDir: string | null }>(
  input: WriteFlowInput<TRecord>,
): Promise<TRecord> {
  const deps = input.deps ?? {}
  const now = deps.now ?? Date.now
  const login = deps.requireLogin ?? requireLogin
  const chrome = deps.ensureChrome ?? ensureChrome
  const chromeVersion = deps.readChromeVersion ?? readChromeVersion
  const tabOpener = deps.openTab ?? openTab
  const persist = deps.writeRunRecord ?? writeRunRecord

  const startedAtMilliseconds = now()
  const startedAt = beijingNowIso(startedAtMilliseconds)

  // 没有登录态就退 2，别等到页面读不出来才报一个可重试的 1。
  await login(input.account)
  const handle = await chrome(input.account, SITE_HOME_URL)
  const version = await chromeVersion(handle.debugBase)
  const tab = await tabOpener(handle.debugBase, 'about:blank', mcpLogDirFor(input.kind))
  const record = input.createRecord(startedAt)

  try {
    await input.run({ channel: tab.channel, record })
    record.ok = true
  } catch (error) {
    record.ok = false
    record.error = error instanceof Error ? error.message : String(error)
    record.errorCode = isOpsdeckError(error) ? error.code : 'UNEXPECTED'
    throw error
  } finally {
    const finishedAtMilliseconds = now()
    record.finishedAt = beijingNowIso(finishedAtMilliseconds)
    record.seconds = secondsSince(startedAtMilliseconds, finishedAtMilliseconds)
    // 落记录与关标签页各自兜住异常：任何一个失败都不能盖掉真正的业务错误。
    try {
      const control = input.control === null ? null : input.control(version)
      if (control === null) {
        record.controlFile = null
        record.controlError = null
      }
      record.runDir = persist(record, {
        ...(control === null ? {} : { control }),
        ...(deps.controlDeps === undefined ? {} : { controlDeps: deps.controlDeps }),
      })
    } catch (error) {
      record.runDir = null
      record.runDirError = error instanceof Error ? error.message : String(error)
    }
    if (input.keepPage) {
      tab.channel.close()
    } else {
      try {
        await tab.close()
      } catch {
        // 标签页关不掉不影响运行记录。
      }
    }
  }
  return record
}
