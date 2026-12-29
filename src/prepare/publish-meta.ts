/**
 * trans_app 定稿产物适配器：读取成片旁的 publish-meta.json，渲染标准 publish.toml。
 *
 * 只读消费 trans_app 契约（schemaVersion 1），不读数据库、不调用模型。
 * 生成的配置默认 visibility = "self"，并写入 [upstream] 显式溯源段。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { stringify as stringifyToml } from 'smol-toml'
import { z } from 'zod'

import {
  type PublishConfig,
  type PublishMode,
  type Visibility,
  loadPublishConfig,
} from '../config/publish-config.js'
import { sha256File } from '../state/control-file.js'
import { configError, OpsdeckError, withErrorContext } from '../errors.js'
import { assertCoverVerified, verifyCoverFile, type CoverVerificationResult } from '../cover/verify-cover.js'
import { assertPublishTextAllowed } from '../policy/content-policy.js'
import { scenarioForVisibility } from '../flows/preflight.js'

export const EPISODE_PUBLISH_META_SCHEMA_VERSION = 1

const chapterNumber = z.number().int().positive()

const EpisodePublishMetaSchema = z
  .object({
    schemaVersion: z.literal(EPISODE_PUBLISH_META_SCHEMA_VERSION),
    generatedAt: z.string().min(1),
    bookName: z.string().min(1),
    targetLang: z.string().min(1),
    productLine: z.string().min(1),
    videoFile: z.string().min(1),
    chapterRange: z.tuple([chapterNumber, chapterNumber]),
    tier: z.enum(['S', 'A', 'B', 'C', 'D']),
    voiceGender: z.enum(['男声', '女声']),
    titleLead: z.string().min(1),
    episodeHook: z.string().min(1),
    title: z.string().min(1),
    description: z.string().min(1),
    tags: z.array(z.string().min(1).max(20)).max(10),
    coreTags: z.array(z.string().min(1)).min(1),
    categoryTags: z.array(z.string().min(1)),
  })
  .strict()

export type EpisodePublishMeta = z.infer<typeof EpisodePublishMetaSchema>

export interface PrepareOptions {
  input: string
  out?: string
  cover?: string
  account?: string
  visibility?: Visibility
  mode?: PublishMode
  at?: string
  partition?: string
  declaration?: string
  force?: boolean
  now?: number
}

export interface PrepareResult {
  configPath: string
  config: PublishConfig
  metaPath: string
  videoPath: string
  coverPath: string
  coverVerification: CoverVerificationResult
}

/** 从成片视频或 publish-meta.json 定位并校验元数据。 */
export function resolvePublishMeta(inputPath: string): { metaPath: string; meta: EpisodePublishMeta; videoPath: string } {
  const resolved = resolve(inputPath.replace(/^~\//, `${process.env['HOME'] ?? ''}/`))
  if (!existsSync(resolved)) {
    throw configError(`输入不存在：${resolved}`)
  }
  if (!statSync(resolved).isFile()) {
    throw configError(`输入必须是普通文件：${resolved}`)
  }
  let metaPath: string
  if (resolved.endsWith('.publish-meta.json')) {
    metaPath = resolved
  } else {
    const name = resolved.split('/').pop() ?? resolved
    const stem = name.replace(/\.[^.]+$/, '')
    metaPath = join(dirname(resolved), `${stem}.publish-meta.json`)
    if (!existsSync(metaPath)) {
      throw configError(`同目录没有 publish-meta.json：${metaPath}。先由 trans_app 生成发布元数据。`)
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(metaPath, 'utf8'))
  } catch (error) {
    throw configError(`publish-meta.json 不是合法 JSON：${metaPath}\n${error instanceof Error ? error.message : String(error)}`)
  }
  const parsed = EpisodePublishMetaSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(根)'}：${issue.message}`).join('; ')
    throw configError(`publish-meta.json 不符合 EpisodePublishMeta 契约：${issues}`)
  }
  const meta = parsed.data
  const videoStem = meta.videoFile.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')
  const metaName = metaPath.slice(metaPath.lastIndexOf('/') + 1)
  if (metaName !== `${videoStem}.publish-meta.json`) {
    throw configError(`publish-meta.json 文件名应为 ${videoStem}.publish-meta.json，实际 ${metaName}`)
  }
  const videoPath = resolve(dirname(metaPath), meta.videoFile)
  if (!existsSync(videoPath) || !statSync(videoPath).isFile() || statSync(videoPath).size === 0) {
    throw configError(`publish-meta.json 指向的成片不存在或为空：${videoPath}`)
  }
  return { metaPath, meta, videoPath }
}

/** 在 trans_app 运行目录祖先里找成品带标题封面。 */
export function locateTitledCover(metaPath: string, meta: EpisodePublishMeta): string | null {
  const candidates = ['.png', '.jpg', '.jpeg', '.webp'].map(
    (ext) => join('image-gen', meta.bookName, `cover_${meta.targetLang}_titled${ext}`),
  )
  let current = dirname(metaPath)
  for (let depth = 0; depth < 10; depth += 1) {
    for (const relative of candidates) {
      const candidate = join(current, relative)
      if (existsSync(candidate)) return candidate
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** 生成标准 publish.toml 文本并校验。 */
export function preparePublishConfig(options: PrepareOptions): PrepareResult {
  const { metaPath, meta, videoPath } = resolvePublishMeta(options.input)
  const outPath = resolve(
    (options.out ?? join(dirname(videoPath), `${videoPath.split('/').pop()?.replace(/\.[^.]+$/, '')}.publish.toml`)).replace(
      /^~\//,
      `${process.env['HOME'] ?? ''}/`,
    ),
  )
  if (existsSync(outPath) && options.force !== true) {
    throw new OpsdeckError('CONFIG_INVALID', `输出投稿配置已存在：${outPath}。确认覆盖时加 --force。`, 2, {
      failedStage: 'prepare',
      mayHaveSiteSideEffect: false,
      hint: '换一个 --out 路径，或确认后加 --force 覆盖。',
    })
  }
  const locatedCover = options.cover === undefined ? locateTitledCover(metaPath, meta) : null
  const coverPath = resolve(options.cover ?? locatedCover ?? '')
  if (options.cover === undefined && locatedCover === null) {
    throw new OpsdeckError('COVER_INVALID', `找不到成品带标题封面：image-gen/${meta.bookName}/cover_${meta.targetLang}_titled.png`, 2, {
      failedStage: 'prepare',
      mayHaveSiteSideEffect: false,
      hint: '用 --cover 指定成品带标题封面，或先在 trans_app 生成带标题封面。',
    })
  }
  if (options.cover !== undefined && !existsSync(coverPath)) {
    throw new OpsdeckError('COVER_INVALID', `指定的封面不存在：${coverPath}`, 2, {
      failedStage: 'prepare',
      mayHaveSiteSideEffect: false,
      hint: '检查 --cover 路径，或在 trans_app 生成带标题封面。',
    })
  }
  const coverVerification = verifyCoverFile(coverPath)
  if (!coverVerification.ok) {
    throw new OpsdeckError('COVER_INVALID', `封面核验未通过：${coverVerification.failures.join('；')}`, 2, {
      failedStage: 'prepare',
      mayHaveSiteSideEffect: false,
      hint: '按 docs/cover-verification.md 换用成品带标题封面后重试。',
    })
  }

  const visibility = options.visibility ?? 'self'
  const mode = options.mode ?? 'now'
  const scenario = scenarioForVisibility(visibility)
  assertPublishTextAllowed(meta.title, scenario, 'title')
  assertPublishTextAllowed(meta.description, scenario, 'description')
  meta.tags.forEach((tag, index) => assertPublishTextAllowed(tag, scenario, `tags[${index}]`))

  const metaSha = sha256File(metaPath)
  const document = {
    account: { id: options.account ?? 'main' },
    files: { videos: [videoPath], cover: coverPath },
    form: {
      title: meta.title,
      partition: options.partition ?? '知识',
      declaration: options.declaration ?? '含AI生成内容',
      tags: meta.tags,
      description: meta.description,
    },
    publish:
      mode === 'schedule'
        ? { visibility, mode, at: options.at ?? '' }
        : { visibility, mode },
    upstream: {
      producer: 'trans_app' as const,
      meta_file: metaPath,
      video_file: videoPath,
      book_name: meta.bookName,
      target_lang: meta.targetLang,
      product_line: meta.productLine,
      chapter_start: meta.chapterRange[0],
      chapter_end: meta.chapterRange[1],
      tier: meta.tier,
      voice_gender: meta.voiceGender,
      meta_generated_at: meta.generatedAt,
      meta_sha256: metaSha,
    },
  }
  const toml = stringifyToml(document)
  mkdirSync(dirname(outPath), { recursive: true })
  const tempPath = `${outPath}.tmp-${process.pid}`
  try {
    writeFileSync(tempPath, `${toml}\n`, 'utf8')
    loadPublishConfig(tempPath, options.now)
    renameSync(tempPath, outPath)
  } catch (error) {
    if (existsSync(tempPath)) unlinkSync(tempPath)
    throw withErrorContext(error, { failedStage: 'prepare', mayHaveSiteSideEffect: false })
  }
  const config = loadPublishConfig(outPath, options.now)
  return { configPath: outPath, config, metaPath, videoPath, coverPath, coverVerification }
}
