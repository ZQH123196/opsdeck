/**
 * 作品列表。
 *
 * 在投稿管理页里发 fetch 取，鉴权走页面自己的 cookie。
 * 站点不给签名接口的读路径，一律这么办。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { ensureChrome } from '../console/chrome.js'
import { closeTab, openTab } from '../console/tabs.js'
import { OpsdeckError } from '../errors.js'
import { archiveListQuery, ARCHIVE_MANAGER_URL } from '../page/selectors.js'
import { SITE_HOME_URL } from '../page/site.js'
import { numberOr0 } from '../util/number.js'
import { sleep } from '../util/poll.js'

import { readJsonInPage } from './read-json.js'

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

interface ArchiveListPayload {
  code: number
  message?: string
  data?: {
    arc_audits?: Array<Record<string, unknown>>
  }
}

export interface ReadArchivesOptions {
  /** 是否先导航到作品管理页。调用方已经在该页时传 false。 */
  navigate?: boolean
  /** 最多取多少条。默认取满全部分页。 */
  limit?: number
}

/**
 * 读作品列表。
 * 接口按页返回，一页写死 6 条会漏掉第 7 条以后的作品，所以这里翻页取全量。
 */
export async function readArchives(channel: ConsoleChannel, options: ReadArchivesOptions = {}): Promise<ArchiveRow[]> {
  const { navigate = true, limit } = options
  if (navigate) {
    await channel.navigate(ARCHIVE_MANAGER_URL, 45_000)
    await sleep(2_000)
  }
  const collected: ArchiveRow[] = []
  const wanted = limit ?? Number.POSITIVE_INFINITY
  for (let page = 1; page <= ARCHIVE_MAX_PAGES; page += 1) {
    const payload = await readJsonInPage<ArchiveListPayload>(channel, archiveListQuery(page, ARCHIVE_PAGE_SIZE))
    if (payload.code !== 0) {
      throw new OpsdeckError(
        'READ_FAILED',
        `作品列表第 ${page} 页读取失败：code=${payload.code} ${payload.message ?? ''}`,
      )
    }
    const audits = payload.data?.arc_audits
    const rows = Array.isArray(audits) ? audits.map(toArchiveRow) : []
    collected.push(...rows)
    if (rows.length < ARCHIVE_PAGE_SIZE || collected.length >= wanted) break
  }
  return collected.slice(0, wanted)
}

function toArchiveRow(item: Record<string, unknown>): ArchiveRow {
  const arc = (item['Archive'] ?? {}) as Record<string, unknown>
  const stat = (arc['stat'] ?? {}) as Record<string, unknown>
  const bvid = arc['bvid']
  const aid = arc['aid']
  const tid = arc['tid']
  return {
    bvid: typeof bvid === 'string' ? bvid : null,
    aid: typeof aid === 'number' ? aid : null,
    title: typeof arc['title'] === 'string' ? arc['title'] : '',
    state: numberOr0(arc['state']),
    stateDesc: typeof arc['state_desc'] === 'string' ? arc['state_desc'] : '',
    publishTime: numberOr0(arc['ptime']),
    scheduleTime: numberOr0(arc['dtime']),
    onlySelf: numberOr0(arc['is_only_self']),
    topicId: typeof tid === 'number' ? tid : null,
    typeName: typeof arc['tname'] === 'string' ? arc['tname'] : '',
    view: numberOr0(stat['view']),
  }
}

/** 等到指定作品出现在列表里。投稿后列表有延迟，不能靠标题比对。 */
export async function awaitBvid(
  channel: ConsoleChannel,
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
