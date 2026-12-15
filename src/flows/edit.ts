/**
 * 编辑流程：改已有作品的简介与封面，保存后回读核对。
 *
 * 编辑页与投稿页是同一套表单，字段写入复用 page 层。
 */

import { ensureChrome, readChromeVersion } from '../console/chrome.js'
import { stageFileForBrowser } from '../console/staging.js'
import { mcpLogDirFor, openTab } from '../console/tabs.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { isOpsdeckError, OpsdeckError } from '../errors.js'
import { openEditPage } from '../page/edit-page.js'
import { ARCHIVE_MANAGER_URL } from '../page/selectors.js'
import { requireLogin } from './login.js'
import { SITE_HOME_URL } from '../page/site.js'
import type { ArchiveRow } from '../read/archives.js'
import { readArchives } from '../read/archives.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'
import { writeRunRecord } from '../state/run-record.js'
import { sleep } from '../util/poll.js'
import { beijingNowIso } from '../util/time.js'

import type { FormSnapshot } from '../page/upload-page.js'

export interface EditStep {
  field: string
  seconds: number
}

export interface EditRecord extends RunRecord {
  bvid: string
  aid: number | null
  steps: EditStep[]
  archiveBefore: ArchiveRow | null
  archiveAfter: ArchiveRow | null
  stateBefore: FormSnapshot | null
  stateAfterFill: FormSnapshot | null
  stateAfterSave: FormSnapshot | null
  saveMarker: string | null
  runDir: string | null
}

export interface EditOptions {
  bvid: string
  account?: string
  description?: string
  cover?: string
  keepPage?: boolean
  onStep?: (step: EditStep) => void
}

export async function runEdit(options: EditOptions): Promise<EditRecord> {
  const { bvid, account = DEFAULT_ACCOUNT, description, cover, keepPage = false, onStep } = options
  if (description === undefined && cover === undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '简介与封面至少要改一项。', 2)
  }
  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  await requireLogin(account)
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const chromeVersion = await readChromeVersion(handle.debugBase)
  const tab = await openTab(handle.debugBase, 'about:blank', mcpLogDirFor('edit'))
  const record: EditRecord = {
    kind: 'edit',
    startedAt,
    finishedAt: startedAt,
    seconds: 0,
    ok: false,
    bvid,
    aid: null,
    steps: [],
    archiveBefore: null,
    archiveAfter: null,
    stateBefore: null,
    stateAfterFill: null,
    stateAfterSave: null,
    saveMarker: null,
    runDir: null,
  }

  try {
    await tab.channel.navigate(ARCHIVE_MANAGER_URL, 45_000)
    await sleep(4_000)
    const rows = await readArchives(tab.channel, { navigate: false })
    const target = rows.find((row) => row.bvid === bvid) ?? null
    if (target === null) {
      throw new OpsdeckError('READ_FAILED', `作品列表里没有 ${bvid}。`)
    }
    record.archiveBefore = target
    record.aid = target.aid
    if (target.aid === null) {
      throw new OpsdeckError('READ_FAILED', `作品 ${bvid} 没有 aid，无法打开编辑页。`)
    }

    let page = await openEditPage(tab.channel, bvid, target.aid)
    record.stateBefore = await page.snapshot()

    if (description !== undefined) {
      const stepStarted = Date.now()
      await page.setDescription(description)
      record.steps.push({ field: 'description', seconds: secondsSince(stepStarted) })
      onStep?.(record.steps.at(-1) as EditStep)
    }
    if (cover !== undefined) {
      const stepStarted = Date.now()
      await page.replaceCover(stageFileForBrowser(cover))
      record.steps.push({ field: 'cover', seconds: secondsSince(stepStarted) })
      onStep?.(record.steps.at(-1) as EditStep)
    }

    record.stateAfterFill = await page.snapshot()
    await page.submit()
    const saveResult = await page.waitSubmitResult()
    record.saveMarker = saveResult.marker

    const afterRows = await readArchives(tab.channel, { navigate: false })
    record.archiveAfter = afterRows.find((row) => row.bvid === bvid) ?? null

    // 保存后重开编辑页读一次，确认改动真的落库。
    page = await openEditPage(tab.channel, bvid, target.aid)
    const saved = await page.snapshot()
    record.stateAfterSave = saved
    if (description !== undefined && saved.description.trim() !== description.trim()) {
      throw new OpsdeckError('EDIT_SAVE_FAILED', '保存后简介不是期望的内容。')
    }
    if (cover !== undefined && saved.coverUrl === record.stateBefore.coverUrl) {
      throw new OpsdeckError('EDIT_SAVE_FAILED', '保存后封面没有变。')
    }
    record.ok = true
  } catch (error) {
    record.ok = false
    record.error = error instanceof Error ? error.message : String(error)
    record.errorCode = isOpsdeckError(error) ? error.code : 'UNEXPECTED'
    throw error
  } finally {
    const finishedAtMilliseconds = Date.now()
    record.finishedAt = beijingNowIso(finishedAtMilliseconds)
    record.seconds = secondsSince(startedAtMilliseconds)
    // 落记录与关标签页各自兜住异常：任何一个失败都不能盖掉真正的业务错误。
    try {
      record.runDir = writeRunRecord(record, {
        control: editControlInput({ bvid, account, ...(description === undefined ? {} : { description }), ...(cover === undefined ? {} : { cover }) }, chromeVersion),
      })
    } catch (error) {
      record.runDir = null
      record.runDirError = error instanceof Error ? error.message : String(error)
    }
    if (keepPage) {
      tab.channel.close()
    } else {
      try {
        await tab.close()
      } catch {
        // 标签页关不掉不影响结果。
      }
    }
  }
  return record
}

/** 编辑写操作的控制文件输入：改动参数与封面源文件（若有）。 */
export function editControlInput(
  input: { bvid: string; account: string; description?: string; cover?: string },
  chromeVersion: string | null,
): ControlInput {
  const sources: NonNullable<ControlInput['sources']> = input.cover === undefined ? [] : [{ role: 'cover', path: input.cover }]
  return {
    params: {
      bvid: input.bvid,
      account: input.account,
      description: input.description ?? null,
      cover: input.cover ?? null,
    },
    sources,
    chromeVersion,
  }
}

function secondsSince(startedAtMilliseconds: number): number {
  return Math.round((Date.now() - startedAtMilliseconds) / 10) / 100
}
