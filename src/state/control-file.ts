/**
 * 写操作控制文件。
 *
 * 每次写操作在运行目录落一份 `control.json`，不上传站点，只供事后溯源：
 * - 操作时间与结果
 * - opsdeck 版本与构建期固化的完整 commit SHA
 * - 运行环境（WSL/Linux、Node、Chrome 等）
 * - 本次参数/配置摘要（按敏感键名脱敏，不写 cookie/凭据）
 * - 源产物（视频、封面、投稿配置）的文件名、大小、修改时间与 sha256
 *   以及同盘上游 trans_app 控制文件里的溯源块（若存在）
 *
 * 判据：读不到就记 null，不猜；写控制文件失败不能盖掉业务结果，失败原因记在运行记录里。
 */

import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { arch, release } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { type OpsdeckBuildInfo, loadBuildInfo } from '../build-info.js'
import { detectWsl } from '../console/platform.js'
import { beijingNowIso } from '../util/time.js'

export const CONTROL_SCHEMA_VERSION = 1
export const CONTROL_FILE_NAME = 'control.json'
export const RUN_RECORD_FILE_NAME = 'record.json'

export type ControlSourceRole = 'video' | 'cover' | 'publish-config'

export interface ControlSourceSpec {
  role: ControlSourceRole
  path: string
}

export interface ControlInput {
  /** 本次操作的参数/配置摘要。落盘前统一脱敏。 */
  params: Record<string, unknown>
  sources?: ControlSourceSpec[]
  /** 运行时读到的浏览器版本（CDP `/json/version`），读不到给 null。 */
  chromeVersion?: string | null
}

export interface ControlEnvironment {
  platform: NodeJS.Platform
  arch: string
  osRelease: string
  wsl: boolean
  wslDistro: string | null
  node: string
  chrome: string | null
}

export interface UpstreamControlReference {
  /** 上游控制文件路径。 */
  path: string
  fileName: string
  sha256: string | null
  /** 从上游控制文件里摘出的溯源字段（commit、日期、环境、参数等）。 */
  provenance: Record<string, unknown>
}

export interface ControlSourceFile {
  role: ControlSourceRole
  path: string
  fileName: string
  exists: boolean
  sizeBytes: number | null
  modifiedAt: string | null
  sha256: string | null
  error?: string
  upstreamControl: UpstreamControlReference | null
}

export interface ControlFileDocument {
  schemaVersion: number
  kind: string
  generatedAt: string
  operation: {
    startedAt: string
    finishedAt: string
    seconds: number
    ok: boolean
    error: string | null
    errorCode: string | null
  }
  producer: {
    name: 'opsdeck'
    version: string | null
    commit: string | null
    commitTime: string | null
    builtAt: string | null
    dirty: boolean | null
    source: OpsdeckBuildInfo['source']
  }
  environment: ControlEnvironment
  params: Record<string, unknown>
  sources: ControlSourceFile[]
  run: {
    recordFile: string
    controlFile: string
  }
}

export interface ControlDeps {
  buildInfo?: OpsdeckBuildInfo
  environment?: ControlEnvironment
  nowIso?: string
  findUpstream?: (sourcePath: string) => UpstreamControlReference | null
}

const SECRET_WORDS = new Set([
  'token',
  'secret',
  'password',
  'passwd',
  'authorization',
  'cookie',
  'credential',
  'credentials',
  'session',
  'csrf',
])
const SECRET_COMPACT_KEYS = new Set([
  'apikey',
  'secretkey',
  'accesskey',
  'privatekey',
  'clientsecret',
  'sessdata',
])
/** 只匹配 URL 查询串里的签名参数，避免误改普通正文里的 ` t=`。 */
const SENSITIVE_QUERY = /(?<=[?&])(csrf|w_rid|wts|b_wet|t)=([^&\s"']+)/gi
const REDACTED = '***'

/**
 * 敏感键判定：按 camelCase / snake_case / kebab-case 拆词后比对。
 * 口径与 trans_app provenance 一致，避免把 maxOutputTokens、tokenizer 等合法参数误判为 token。
 */
export function isSecretKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return false
  if (SECRET_COMPACT_KEYS.has(words.join(''))) return true
  return words.some((word) => SECRET_WORDS.has(word))
}

/** 按敏感键名脱敏，并清掉字符串里常见的签名查询参数。数组与嵌套对象递归处理。 */
export function redactControlValue(value: unknown): unknown {
  return redactValue(value, new WeakSet<object>())
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return value.replace(SENSITIVE_QUERY, '$1=***')
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen))
  }
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretKey(key)) {
        result[key] = REDACTED
      } else {
        result[key] = redactValue(item, seen)
      }
    }
    return result
  }
  return value
}

export function collectEnvironment(chromeVersion: string | null): ControlEnvironment {
  const distro = process.env['WSL_DISTRO_NAME']
  return {
    platform: process.platform,
    arch: arch(),
    osRelease: release(),
    wsl: detectWsl(),
    wslDistro: distro === undefined || distro === '' ? null : distro,
    node: process.version,
    chrome: chromeVersion === null || chromeVersion === '' ? null : chromeVersion,
  }
}

/** 流式算 sha256，避免整段读取大视频文件。 */
export function sha256File(path: string): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let bytes = 0
    while ((bytes = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

export function describeSourceFile(
  spec: ControlSourceSpec,
  findUpstream: (sourcePath: string) => UpstreamControlReference | null = findUpstreamControl,
): ControlSourceFile {
  const path = resolve(spec.path)
  const fileName = basename(path)
  try {
    const stat = statSync(path)
    if (!stat.isFile()) {
      return {
        role: spec.role,
        path,
        fileName,
        exists: false,
        sizeBytes: null,
        modifiedAt: null,
        sha256: null,
        error: '不是普通文件',
        upstreamControl: null,
      }
    }
    return {
      role: spec.role,
      path,
      fileName,
      exists: true,
      sizeBytes: stat.size,
      modifiedAt: beijingNowIso(stat.mtimeMs),
      sha256: sha256File(path),
      upstreamControl: findUpstream(path),
    }
  } catch (error) {
    return {
      role: spec.role,
      path,
      fileName,
      exists: false,
      sizeBytes: null,
      modifiedAt: null,
      sha256: null,
      error: error instanceof Error ? error.message : String(error),
      upstreamControl: null,
    }
  }
}

export function buildControlFile(
  record: {
    kind: string
    startedAt: string
    finishedAt: string
    seconds: number
    ok: boolean
    error?: string
    errorCode?: string
  },
  input: ControlInput,
  deps: ControlDeps = {},
): ControlFileDocument {
  const buildInfo = deps.buildInfo ?? loadBuildInfo()
  return {
    schemaVersion: CONTROL_SCHEMA_VERSION,
    kind: record.kind,
    generatedAt: deps.nowIso ?? beijingNowIso(),
    operation: {
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      seconds: record.seconds,
      ok: record.ok,
      error: record.error ?? null,
      errorCode: record.errorCode ?? null,
    },
    producer: {
      name: 'opsdeck',
      version: buildInfo.version,
      commit: buildInfo.commit,
      commitTime: buildInfo.commitTime,
      builtAt: buildInfo.builtAt,
      dirty: buildInfo.dirty,
      source: buildInfo.source,
    },
    environment: deps.environment ?? collectEnvironment(input.chromeVersion ?? null),
    params: redactControlValue(input.params) as Record<string, unknown>,
    sources: (input.sources ?? []).map((spec) => describeSourceFile(spec, deps.findUpstream)),
    run: {
      recordFile: RUN_RECORD_FILE_NAME,
      controlFile: CONTROL_FILE_NAME,
    },
  }
}

/**
 * 在源产物周围找上游 trans_app 控制文件并摘出溯源块。
 *
 * 只认带明确溯源字段的控制文件：同目录同名 `.xml`（成片说明的 `<Provenance>` CDATA）、
 * `<源文件>.control.json`、`<去扩展名>.control.json`、`control.json`、`control.jsonc`、
 * `manifest.json`、`_prompt/cover_base.json`，以及向上至多三级的 `manifest.json` 与
 * `_prompt/cover_base.json`。找不到或没有溯源字段返回 null，不把普通文件当控制文件。
 */
export function findUpstreamControl(sourcePath: string): UpstreamControlReference | null {
  for (const candidate of upstreamCandidates(sourcePath)) {
    if (!existsSync(candidate)) continue
    const reference = readUpstreamControl(candidate)
    if (reference !== null) return reference
  }
  return null
}

function upstreamCandidates(sourcePath: string): string[] {
  const directory = dirname(sourcePath)
  const name = basename(sourcePath)
  const stem = name.replace(/\.[^.]+$/, '')
  const direct = [
    join(directory, `${stem}.xml`),
    join(directory, `${name}.control.json`),
    join(directory, `${stem}.control.json`),
    join(directory, 'control.json'),
    join(directory, 'control.jsonc'),
    join(directory, 'manifest.json'),
    join(directory, '_prompt', 'cover_base.json'),
  ]
  const ancestors: string[] = []
  let current = directory
  for (let depth = 0; depth < 3; depth += 1) {
    const parent = dirname(current)
    if (parent === current) break
    ancestors.push(join(parent, 'manifest.json'))
    ancestors.push(join(parent, '_prompt', 'cover_base.json'))
    current = parent
  }
  return [...direct, ...ancestors]
}

function readUpstreamControl(path: string): UpstreamControlReference | null {
  let provenance: Record<string, unknown> | null = null
  try {
    const text = readFileSync(path, 'utf8')
    if (path.toLowerCase().endsWith('.xml')) {
      provenance = readXmlProvenance(text)
    } else {
      const parsed: unknown = JSON.parse(stripJsonComments(text))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      provenance = extractProvenance(parsed as Record<string, unknown>)
    }
  } catch {
    return null
  }
  if (provenance === null) return null
  let sha: string | null = null
  try {
    sha = sha256File(path)
  } catch {
    sha = null
  }
  return {
    path,
    fileName: basename(path),
    sha256: sha,
    provenance: redactControlValue(provenance) as Record<string, unknown>,
  }
}

/** 从成片说明 XML 的 `<Provenance>` 元素读溯源块（JSON 在 CDATA 里）。 */
export function readXmlProvenance(xml: string): Record<string, unknown> | null {
  const match = /<Provenance\b[^>]*>([\s\S]*?)<\/Provenance>/i.exec(xml)
  if (!match) return null
  let body = (match[1] ?? '').trim()
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(body)
  if (cdata !== null) {
    body = (cdata[1] ?? '').trim()
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    return isTransAppProvenance(record) ? record : null
  } catch {
    return null
  }
}

const PROVENANCE_KEYS = [
  'schemaVersion',
  'producer',
  'tool',
  'source',
  'commit',
  'commitSha',
  'commitTime',
  'commitDate',
  'commitStatus',
  'builtAt',
  'producedAt',
  'generatedAt',
  'createdAt',
  'date',
  'environment',
  'params',
  'parameters',
  'arguments',
] as const

const FULL_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/

/** trans_app 定稿溯源块判定。普通 manifest 即使带 generatedAt 也不会被认成溯源块。 */
export function isTransAppProvenance(value: Record<string, unknown>): boolean {
  const commit = value['commit']
  const commitDate = value['commitDate']
  const commitStatus = value['commitStatus']
  if (value['schemaVersion'] !== 1 || value['producer'] !== 'trans_app') return false
  if (commitStatus !== 'resolved' && commitStatus !== 'unavailable') return false
  if (commit !== null && !(typeof commit === 'string' && FULL_COMMIT_SHA_PATTERN.test(commit))) return false
  if (commitDate !== null && typeof commitDate !== 'string') return false
  if (typeof value['generatedAt'] !== 'string') return false
  if (commitStatus === 'resolved' && commit === null) return false
  if (commitStatus === 'unavailable' && (commit !== null || commitDate !== null)) return false
  if (!isRecord(value['environment']) || !isRecord(value['parameters'])) return false
  return true
}

/** 识别统一溯源块：优先 trans_app 定稿 `provenance` 对象，其次带完整 commit 与日期的顶层字段。 */
export function extractProvenance(document: Record<string, unknown>): Record<string, unknown> | null {
  const candidate = document['provenance']
  if (isRecord(candidate)) {
    return isTransAppProvenance(candidate) ? candidate : null
  }
  const commit = document['commit']
  const commitSha = document['commitSha']
  const hasFullCommit =
    (typeof commit === 'string' && FULL_COMMIT_SHA_PATTERN.test(commit)) ||
    (typeof commitSha === 'string' && FULL_COMMIT_SHA_PATTERN.test(commitSha))
  if (!hasFullCommit) return null
  const hasDate = ['generatedAt', 'producedAt', 'commitDate', 'createdAt', 'date'].some(
    (key) => typeof document[key] === 'string',
  )
  return hasDate ? pickProvenanceKeys(document) : null
}

function pickProvenanceKeys(document: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const key of PROVENANCE_KEYS) {
    if (document[key] !== undefined) picked[key] = document[key]
  }
  return picked
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 去掉 JSONC 的 // 与 /* *\/ 注释（字符串内的不动）。 */
function stripJsonComments(text: string): string {
  let output = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ''
    const next = text[index + 1] ?? ''
    if (inString) {
      output += char
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
      output += char
      continue
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      output += '\n'
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 1
      continue
    }
    output += char
  }
  return stripTrailingCommas(output)
}

/** 去掉对象/数组末尾的逗号（字符串内的不动）。 */
function stripTrailingCommas(text: string): string {
  let output = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ''
    if (inString) {
      output += char
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
      output += char
      continue
    }
    if (char === ',') {
      let lookahead = index + 1
      while (lookahead < text.length && /\s/.test(text[lookahead] ?? '')) lookahead += 1
      const next = text[lookahead]
      if (next === '}' || next === ']') continue
    }
    output += char
  }
  return output
}
