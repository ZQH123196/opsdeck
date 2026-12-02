/**
 * 投稿配置。
 *
 * 配置只放取值，不放操作步骤。加载时校验全部字段，不合法立刻退 2。
 * 全部校验在动浏览器之前完成，校验不通过时零副作用。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'

import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'

import { configError, OpsdeckError } from '../errors.js'

import { DEFAULT_ACCOUNT, isAccountName } from './account.js'
import { parseBeijingText } from '../util/time.js'

import { stateRoot } from './paths.js'

export const TITLE_MAX_LENGTH = 80
export const TAGS_MAX_COUNT = 10
export const TAG_MAX_LENGTH = 20
export const MIN_SCHEDULE_LEAD_SECONDS = 5 * 60
export const MAX_SCHEDULE_LEAD_SECONDS = 15 * 24 * 60 * 60

const FileSectionSchema = z.object({
  videos: z.array(z.string()),
  cover: z.string().optional(),
})

const FormSectionSchema = z.object({
  title: z.string(),
  partition: z.string(),
  declaration: z.string(),
  tags: z.array(z.string()),
  description: z.string().optional(),
})

const PublishSectionSchema = z.object({
  visibility: z.enum(['public', 'self']),
  mode: z.enum(['now', 'schedule']),
  at: z.string().optional(),
})

const PublishConfigSchema = z.object({
  account: z.object({ id: z.string().optional() }).optional(),
  files: FileSectionSchema,
  form: FormSectionSchema,
  publish: PublishSectionSchema,
})

export type Visibility = 'public' | 'self'
export type PublishMode = 'now' | 'schedule'

export interface PublishConfig {
  /** 配置文件自身的绝对路径。 */
  source: string
  account: string
  /** 解析后的绝对路径。恰好一个。 */
  videos: string[]
  cover: string | null
  title: string
  partition: string
  declaration: string
  tags: string[]
  description: string
  visibility: Visibility
  publishMode: PublishMode
  /** 秒级时间戳。`mode = "now"` 时为 null。 */
  scheduleAt: number | null
}

export function loadPublishConfig(path: string, now: number = Date.now()): PublishConfig {
  const source = resolve(path.replace(/^~\//, `${homedir()}/`))
  if (!existsSync(source)) {
    throw configError(`投稿配置不存在：${source}`, 'CONFIG_NOT_FOUND')
  }
  const raw = readToml(source)
  const parsed = PublishConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(根)'}：${issue.message}`)
      .join('\n')
    throw configError(`投稿配置不合法：\n${issues}`)
  }
  const config = parsed.data
  const baseDir = dirname(source)

  const account = config.account?.id ?? DEFAULT_ACCOUNT
  if (!isAccountName(account)) {
    throw configError(`账号名只允许小写字母、数字、下划线与连字符：${JSON.stringify(account)}`)
  }

  const videos = config.files.videos.map((item) => resolveConfigPath(item, baseDir))
  if (videos.length !== 1) {
    throw configError(`files.videos 必须恰好 1 个，收到 ${videos.length} 个。多 P 投稿还没实现。`)
  }
  for (const video of videos) {
    requireReadableFile(video, 'files.videos')
  }
  const cover = config.files.cover === undefined ? null : resolveConfigPath(config.files.cover, baseDir)
  if (cover !== null) {
    requireReadableFile(cover, 'files.cover')
  }

  const title = config.form.title.trim()
  if (title === '') {
    throw configError('form.title 不能为空。')
  }
  if ([...title].length > TITLE_MAX_LENGTH) {
    throw configError(`form.title 最多 ${TITLE_MAX_LENGTH} 字，收到 ${[...title].length} 字。`)
  }
  if (config.form.tags.length === 0) {
    throw configError('form.tags 至少 1 个。')
  }
  if (config.form.tags.length > TAGS_MAX_COUNT) {
    throw configError(`form.tags 最多 ${TAGS_MAX_COUNT} 个，收到 ${config.form.tags.length} 个。`)
  }
  const seenTags = new Set<string>()
  for (const tag of config.form.tags) {
    const trimmed = tag.trim()
    if (trimmed === '') {
      throw configError('form.tags 里不能有空标签。')
    }
    if ([...trimmed].length > TAG_MAX_LENGTH) {
      throw configError(`标签最多 ${TAG_MAX_LENGTH} 字：${tag}`)
    }
    if (seenTags.has(trimmed)) {
      throw configError(`标签重复：${trimmed}`)
    }
    seenTags.add(trimmed)
  }
  if (config.form.partition.trim() === '') {
    throw configError('form.partition 不能为空。')
  }
  if (config.form.declaration.trim() === '') {
    throw configError('form.declaration 不能为空。')
  }

  const scheduleAt = resolveSchedule(config.publish, now)

  return {
    source,
    account,
    videos,
    cover,
    title,
    partition: config.form.partition.trim(),
    declaration: config.form.declaration.trim(),
    tags: [...seenTags],
    description: config.form.description ?? '',
    visibility: config.publish.visibility,
    publishMode: config.publish.mode,
    scheduleAt,
  }
}

function readToml(path: string): unknown {
  const text = readFileSync(path, 'utf8')
  try {
    return parseToml(text)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw configError(`投稿配置不是合法 TOML：${path}\n${detail}`)
  }
}

function resolveConfigPath(pathText: string, baseDir: string): string {
  if (pathText.startsWith('$HOME/')) {
    return resolve(homedir(), pathText.slice('$HOME/'.length))
  }
  if (pathText.startsWith('$OPSDECK_HOME/')) {
    return resolve(stateRoot(), pathText.slice('$OPSDECK_HOME/'.length))
  }
  if (isAbsolute(pathText)) {
    return resolve(pathText)
  }
  return resolve(baseDir, pathText)
}

function requireReadableFile(path: string, where: string): void {
  if (!existsSync(path)) {
    throw configError(`${where} 指向的文件不存在：${path}`)
  }
  const stats = statSync(path)
  if (!stats.isFile()) {
    throw configError(`${where} 必须是普通文件：${path}`)
  }
  if (stats.size === 0) {
    throw configError(`${where} 是空文件：${path}`)
  }
}

function resolveSchedule(section: { mode: PublishMode; at?: string | undefined }, now: number): number | null {
  if (section.mode === 'now') {
    return null
  }
  const at = section.at
  if (at === undefined || at.trim() === '') {
    throw configError('publish.mode = "schedule" 时必须给 publish.at。')
  }
  let moment: number
  try {
    moment = parseBeijingText(at)
  } catch (error) {
    throw new OpsdeckError(
      'CONFIG_INVALID',
      `publish.at 只接受「YYYY-MM-DD HH:MM」，收到 ${JSON.stringify(at)}。${error instanceof Error ? error.message : ''}`,
      2,
    )
  }
  const nowSeconds = Math.floor(now / 1_000)
  const lead = moment - nowSeconds
  if (lead < MIN_SCHEDULE_LEAD_SECONDS) {
    throw configError(`定时发布要晚于当前时间 5 分钟，收到 ${at}（北京时间）。`)
  }
  if (lead > MAX_SCHEDULE_LEAD_SECONDS) {
    throw configError(`定时发布最晚 15 天，收到 ${at}（北京时间）。`)
  }
  return moment
}
