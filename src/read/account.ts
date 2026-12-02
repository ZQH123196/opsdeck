/**
 * 账号信息。两个接口，都靠导航读 JSON，不需要签名。
 *
 * 导航接口给 UID、昵称、等级、硬币；关系统计接口给关注与粉丝。
 */

import { ensureChrome } from '../console/chrome.js'
import { closeTab, openTab } from '../console/tabs.js'
import { loginRequiredError, OpsdeckError } from '../errors.js'
import { NAV_ENDPOINT, SITE_HOME_URL } from '../page/site.js'

import { DEFAULT_ACCOUNT } from '../config/account.js'
import type { CdpChannel } from '../console/cdp-channel.js'
import { readJsonByNavigation } from './raw.js'

const RELATION_STAT_ENDPOINT = 'https://api.bilibili.com/x/relation/stat?vmid='

export interface AccountSummary {
  uid: number
  name: string
  level: number
  coins: number
  following: number
  follower: number
  vip: boolean
}

interface NavPayload {
  code: number
  message: string
  data: Record<string, unknown>
}

interface RelationPayload {
  code: number
  message: string
  data: Record<string, unknown>
}

export async function readAccount(account: string): Promise<AccountSummary> {
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, SITE_HOME_URL)
  try {
    await tab.channel.waitReady(30_000)
    return await readAccountOn(tab.channel, account)
  } finally {
    tab.channel.close()
    await closeTab(handle.debugBase, tab.targetId)
  }
}

/** 在已有标签页上读账号信息。命令里要复用一个标签页时用这个。 */
export async function readAccountOn(channel: CdpChannel, account = DEFAULT_ACCOUNT): Promise<AccountSummary> {
  const nav = await readJsonByNavigation<NavPayload>(channel, NAV_ENDPOINT)
  const data = nav.data ?? {}
  if (data['isLogin'] !== true) {
    throw loginRequiredError(`账号 ${account} 没有登录态。先运行：opsdeck login --account ${account}`)
  }
  const uid = data['mid']
  if (typeof uid !== 'number') {
    throw new OpsdeckError('READ_FAILED', '导航接口没有返回 UID。')
  }
  const relation = await readJsonByNavigation<RelationPayload>(channel, `${RELATION_STAT_ENDPOINT}${uid}`)
  const stats = relation.data ?? {}
  return {
    uid,
    name: typeof data['uname'] === 'string' ? data['uname'] : '',
    level: readNumber(data['level']),
    coins: readNumber(data['money']),
    following: readNumber(stats['following']),
    follower: readNumber(stats['follower']),
    vip: data['vipStatus'] === 1,
  }
}

function readNumber(value: unknown): number {
  return typeof value === 'number' ? value : 0
}
