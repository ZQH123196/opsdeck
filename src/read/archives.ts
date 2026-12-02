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
import { archiveListQuery, ARCHIVE_MANAGER_URL } from '../page/selectors.js'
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

const ARCHIVE_PAGE_SIZE = 50
const ARCHIVE_MAX_PAGES = 20

const JS_ARCHIVES = (query: string): string => `(async () => {
  const response = await fetch(${JSON.stringify(query)}, { credentials: 'include' });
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
export interface ReadArchivesOptions {
  /** 是否先导航到创作中心。调用方已经在该域下时传 false。 */
  navigate?: boolean
  /** 最多取多少条。默认取满全部分页。 */
  limit?: number
}

/**
 * 读作品列表。
 * 接口按页返回，一页写死 6 条会漏掉第 7 条以后的作品，所以这里翻页取全量。
 */
export async function readArchives(channel: CdpChannel, options: ReadArchivesOptions = {}): Promise<ArchiveRow[]> {
  const { navigate = true, limit } = options
  if (navigate) {
    await channel.navigate(ARCHIVE_MANAGER_URL, 45_000)
    await sleep(2_000)
  }
  const collected: ArchiveRow[] = []
  const wanted = limit ?? Number.POSITIVE_INFINITY
  for (let page = 1; page <= ARCHIVE_MAX_PAGES; page += 1) {
    const payload = (await channel.evaluate(JS_ARCHIVES(archiveListQuery(page, ARCHIVE_PAGE_SIZE)))) as ArchivePayload | null
    if (payload === null || payload.code !== 0) {
      if (page === 1) {
        throw new OpsdeckError('READ_FAILED', `作品列表读取失败：${JSON.stringify(payload)}`)
      }
      break
    }
    const rows = Array.isArray(payload.rows) ? payload.rows : []
    collected.push(...rows)
    if (rows.length < ARCHIVE_PAGE_SIZE || collected.length >= wanted) break
  }
  return collected.slice(0, wanted)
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
