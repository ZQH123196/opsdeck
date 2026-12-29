/**
 * 编辑流程：改已有作品的简介与封面，保存后回读核对。
 *
 * 编辑页与投稿页是同一套表单，字段写入复用 page 层。
 */

import { stageFileForBrowser } from '../console/staging.js'
import { DEFAULT_ACCOUNT } from '../config/account.js'
import { assertCoverVerified, type CoverVerificationResult } from '../cover/verify-cover.js'
import { isOpsdeckError, OpsdeckError, withErrorContext } from '../errors.js'
import { openEditPage } from '../page/edit-page.js'
import { ARCHIVE_MANAGER_URL } from '../page/selectors.js'
import type { FormSnapshot } from '../page/upload-page.js'
import { assertPublishTextAllowed } from '../policy/content-policy.js'
import type { ArchiveRow } from '../read/archives.js'
import { readArchives } from '../read/archives.js'
import type { ControlInput } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'
import { sleep } from '../util/poll.js'

import { scenarioForVisibility } from './preflight.js'
import { runWriteFlow, secondsSince, type WriteFlowDeps } from './write-flow.js'

export interface EditStep {
  field: string
  seconds: number
}

export interface EditRecord extends RunRecord {
  bvid: string
  aid: number | null
  failedStage: string | null
  mayHaveSiteSideEffect: boolean
  coverVerification: CoverVerificationResult | null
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
  /** 仅供测试注入。 */
  deps?: WriteFlowDeps | undefined
}

export async function runEdit(options: EditOptions): Promise<EditRecord> {
  const { bvid, account = DEFAULT_ACCOUNT, description, cover, keepPage = false, onStep, deps } = options
  if (description === undefined && cover === undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '简介与封面至少要改一项。', 2)
  }
  // 动浏览器前的硬拦截：文字先按最宽松的自见词表检查，封面先独立核验。
  if (description !== undefined) {
    assertPublishTextAllowed(description, 'self-test', '简介')
  }
  let coverVerification: CoverVerificationResult | null = null
  if (cover !== undefined) {
    try {
      coverVerification = assertCoverVerified(cover)
    } catch (error) {
      throw withErrorContext(error, { failedStage: 'preflight', mayHaveSiteSideEffect: false })
    }
  }
  return await runWriteFlow<EditRecord>({
    kind: 'edit',
    account,
    keepPage,
    deps,
    createRecord: (startedAt) => ({
      kind: 'edit',
      startedAt,
      finishedAt: startedAt,
      seconds: 0,
      ok: false,
      bvid,
      aid: null,
      failedStage: null,
      mayHaveSiteSideEffect: false,
      coverVerification,
      steps: [],
      archiveBefore: null,
      archiveAfter: null,
      stateBefore: null,
      stateAfterFill: null,
      stateAfterSave: null,
      saveMarker: null,
      runDir: null,
    }),
    control: (chromeVersion) =>
      editControlInput(
        { bvid, account, ...(description === undefined ? {} : { description }), ...(cover === undefined ? {} : { cover }) },
        chromeVersion,
      ),
    run: async ({ channel, record }) => {
      let currentStage = 'open-archive'
      let sideEffect = false
      try {
        await channel.navigate(ARCHIVE_MANAGER_URL, 45_000)
        await sleep(4_000)
        const rows = await readArchives(channel, { navigate: false })
        const target = rows.find((row) => row.bvid === bvid) ?? null
        if (target === null) {
          throw new OpsdeckError('READ_FAILED', `作品列表里没有 ${bvid}。`)
        }
        record.archiveBefore = target
        record.aid = target.aid
        if (target.aid === null) {
          throw new OpsdeckError('READ_FAILED', `作品 ${bvid} 没有 aid，无法打开编辑页。`)
        }
        if (description !== undefined) {
          const scenario = scenarioForVisibility(target.onlySelf === 1 ? 'self' : 'public')
          assertPublishTextAllowed(description, scenario, '简介')
        }

        currentStage = 'open-edit'
        let page = await openEditPage(channel, bvid, target.aid)
        record.stateBefore = await page.snapshot()

        currentStage = 'fill'
        if (cover !== undefined) sideEffect = true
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
        currentStage = 'submit'
        sideEffect = true
        await page.submit()
        const saveResult = await page.waitSubmitResult()
        record.saveMarker = saveResult.marker

        currentStage = 'post-check'

        const afterRows = await readArchives(channel, { navigate: false })
        record.archiveAfter = afterRows.find((row) => row.bvid === bvid) ?? null

        // 保存后重开编辑页读一次，确认改动真的落库。
        page = await openEditPage(channel, bvid, target.aid)
        const saved = await page.snapshot()
        record.stateAfterSave = saved
        if (description !== undefined && saved.description.trim() !== description.trim()) {
          throw new OpsdeckError('EDIT_SAVE_FAILED', '保存后简介不是期望的内容。')
        }
        if (cover !== undefined && saved.coverUrl === record.stateBefore.coverUrl) {
          throw new OpsdeckError('EDIT_SAVE_FAILED', '保存后封面没有变。')
        }
        record.failedStage = null
        record.mayHaveSiteSideEffect = sideEffect
      } catch (error) {
        record.failedStage = isOpsdeckError(error) && error.failedStage !== undefined ? error.failedStage : currentStage
        record.mayHaveSiteSideEffect =
          isOpsdeckError(error) && error.mayHaveSiteSideEffect !== undefined ? error.mayHaveSiteSideEffect : sideEffect
        throw withErrorContext(error, {
          failedStage: record.failedStage,
          mayHaveSiteSideEffect: record.mayHaveSiteSideEffect,
        })
      }
    },
  })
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
