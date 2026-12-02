/**
 * 作品列表。
 *
 * 在投稿管理页里用同源 fetch 取，鉴权走页面自己的 cookie。
 * 站点不给签名接口的读路径，一律这么办。
 */

import type { CdpChannel } from '../console/cdp-channel.js'
import { ensureChrome } from '../console/chrome.js'
import { closeTab, openTab } from '../console/tabs.js'
import { OpsdeckError } from '../errors.js'
import { ARCHIVE_MANAGER_URL, ARCHIVE_QUERY } from '../page/selectors.js'
import { SITE_HOME_URL } from '../page/site.js'
import { sleep } from '../util/poll.js'

export interface ArchiveRow {
  bvid: string | null
  aid: number | null
  title: string
  state: number
  stateDesc: string
  publishTime: number
  scheduleTime: number
  onlySelf: number
  topicId: number | null
  typeName: string
  view: number
}

const JS_ARCHIVES = `(async () => {
  const response = await fetch(${JSON.stringify(ARCHIVE_QUERY)}, { credentials: 'include' });
  const payload = await response.json();
  if (payload.code !== 0) return { code: payload.code, message: payload.message };
  const rows = ((payload.data || {}).arc_audits || []).map(item => {
    const arc = item.Archive || {};
    return {
      bvid: arc.bvid || null,
      aid: arc.aid || null,
      title: arc.title || '',
      state: arc.state,
      stateDesc: arc.state_desc || '',
      publishTime: arc.ptime || 0,
      scheduleTime: arc.dtime || 0,
      onlySelf: arc.is_only_self,
      topicId: arc.tid === undefined ? null : arc.tid,
      typeName: arc.tname || '',
      view: arc.stat && typeof arc.stat.view === 'number' ? arc.stat.view : 0,
    };
  });
  return { code: 0, rows };
})()`

interface ArchivePayload {
  code: number
  message?: string
  rows?: ArchiveRow[]
}

/** 读作品列表。要求调用方已经在投稿管理域下，或者这里自己导航一次。 */
export async function readArchives(channel: CdpChannel, options: { navigate?: boolean } = {}): Promise<ArchiveRow[]> {
  const { navigate = true } = options
  if (navigate) {
    await channel.navigate(ARCHIVE_MANAGER_URL, 45_000)
    await sleep(2_000)
  }
  const payload = (await channel.evaluate(JS_ARCHIVES)) as ArchivePayload | null
  if (payload === null || payload.code !== 0) {
    throw new OpsdeckError('READ_FAILED', `作品列表读取失败：${JSON.stringify(payload)}`)
  }
  return Array.isArray(payload.rows) ? payload.rows : []
}

/** 等到指定作品出现在列表里。投稿后列表有延迟，不能靠标题比对。 */
export async function awaitBvid(
  channel: CdpChannel,
  bvid: string,
  timeoutMs = 90_000,
): Promise<ArchiveRow | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const rows = await readArchives(channel)
    const found = rows.find((row) => row.bvid === bvid)
    if (found !== undefined) return found
    await sleep(5_000)
  }
  return null
}

/** 给只读命令用：自己开一个标签页读作品列表。 */
export async function readArchivesForAccount(account: string): Promise<ArchiveRow[]> {
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, SITE_HOME_URL)
  try {
    return await readArchives(tab.channel)
  } finally {
    tab.channel.close()
    await closeTab(handle.debugBase, tab.targetId)
  }
}
