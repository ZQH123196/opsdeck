/**
 * 独立封面核验。
 *
 * 规则来自 docs/cover-verification.md：
 * 1. 只接受成品带标题封面（cover_<lang>_titled.png / .jpg / .jpeg）或同名合法副本。
 * 2. 拒绝 final-video/.../cover_<lang>.* 无字底图与任何 .webp。
 * 3. 核验 PNG / JPEG 文件头、像素尺寸与 16:9 / 4:3 纵横比。
 * 4. 每次核验结果落盘留痕。
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'

import { stateRoot } from '../config/paths.js'
import { sha256File } from '../state/control-file.js'
import { beijingNowIso } from '../util/time.js'
import { humanRequiredError, OpsdeckError } from '../errors.js'

export const COVER_VERIFICATION_SCHEMA_VERSION = 1
export const MIN_COVER_WIDTH = 640
export const MIN_COVER_HEIGHT = 360
export const ASPECT_TOLERANCE = 0.02

export type CoverFormat = 'png' | 'jpeg'
export type CoverAspect = '16:9' | '4:3'

export interface CoverCheck {
  name: string
  passed: boolean
  detail: string
}

export interface CoverVerificationResult {
  schemaVersion: number
  verifiedAt: string
  reviewer: string
  path: string
  fileName: string
  exists: boolean
  sizeBytes: number | null
  sha256: string | null
  format: CoverFormat | null
  width: number | null
  height: number | null
  aspect: CoverAspect | null
  sourceKind: 'image-gen-titled' | 'titled-copy' | 'invalid-source'
  ok: boolean
  failures: string[]
  checks: CoverCheck[]
  visualReview: {
    automated: boolean
    status: 'not-automated'
    note: string
  }
}

export interface VerifyCoverOptions {
  /** 测试可注入时间与摘要函数。 */
  now?: () => string
  recordPath?: string
}

interface ImageHeader {
  format: CoverFormat
  width: number
  height: number
}

/** 读 PNG / JPEG 头部宽高，不整段解码。读不出来就返回具体原因。 */
export function readImageHeader(bytes: Buffer): { header: ImageHeader | null; error: string | null } {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (bytes.length < 24) return { header: null, error: 'PNG 文件头不完整，读不出尺寸。' }
    const chunkType = bytes.subarray(12, 16).toString('ascii')
    if (chunkType !== 'IHDR') return { header: null, error: `PNG 首个数据块不是 IHDR：${chunkType}` }
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width <= 0 || height <= 0) return { header: null, error: `PNG 尺寸非法：${width}x${height}` }
    return { header: { format: 'png', width, height }, error: null }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const dims = readJpegDimensions(bytes)
    if (dims === null) return { header: null, error: 'JPEG 文件头里读不出尺寸。' }
    return { header: { format: 'jpeg', width: dims.width, height: dims.height }, error: null }
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { header: null, error: '文件是 WebP，不是 PNG/JPEG。' }
  }
  return { header: null, error: '文件头不是 PNG 或 JPEG。' }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readJpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  let offset = 2
  while (offset + 3 < bytes.length) {
    // 找 marker 前缀 0xFF，跳过填充 0xFF。
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    let marker = bytes[offset + 1] ?? 0
    while (marker === 0xff) {
      offset += 1
      marker = bytes[offset + 1] ?? 0
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0x01 || (marker >= 0xda && marker <= 0xdf)) {
      break
    }
    if (offset + 4 > bytes.length) return null
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (offset + 9 > bytes.length) return null
      const height = bytes.readUInt16BE(offset + 5)
      const width = bytes.readUInt16BE(offset + 7)
      if (width <= 0 || height <= 0) return null
      return { width, height }
    }
    offset += 2 + length
  }
  return null
}

function classifyAspect(width: number, height: number): CoverAspect | null {
  const ratio = width / height
  if (Math.abs(ratio - 16 / 9) <= ASPECT_TOLERANCE) return '16:9'
  if (Math.abs(ratio - 4 / 3) <= ASPECT_TOLERANCE) return '4:3'
  return null
}

function sourceCheck(path: string): { kind: CoverVerificationResult['sourceKind']; passed: boolean; detail: string } {
  const normalized = path.replaceAll('\\', '/')
  const name = basename(normalized)
  if (/(^|\/)final-video\//i.test(normalized) && /(^|\/)cover_[^/]*$/i.test(normalized)) {
    return {
      kind: 'invalid-source',
      passed: false,
      detail: '路径命中 final-video/.../cover_*，这是无字背景底图，不能作为投稿封面。',
    }
  }
  if (extname(name).toLowerCase() === '.webp') {
    return { kind: 'invalid-source', passed: false, detail: '扩展名是 .webp，不是 PNG/JPEG。' }
  }
  const titledCopy = /^cover_.+_titled\.(png|jpe?g)$/i.exec(name)
  if (titledCopy === null) {
    return {
      kind: 'invalid-source',
      passed: false,
      detail: `文件名不是 cover_<lang>_titled.png/jpg：${name}`,
    }
  }
  if (/(^|\/)image-gen\/[^/]+\/cover_.+_titled\.(png|jpe?g)$/i.test(normalized)) {
    return { kind: 'image-gen-titled', passed: true, detail: '符合 image-gen/<书名>/cover_<lang>_titled.png 成品封面路径。' }
  }
  return { kind: 'titled-copy', passed: true, detail: '文件名符合成品封面副本规则，且不来自 final-video。' }
}

/** 核验单张封面并返回完整结果（不会因为不合法而抛错）。 */
export function verifyCoverFile(inputPath: string, options: VerifyCoverOptions = {}): CoverVerificationResult {
  const path = resolve(inputPath.replace(/^~\//, `${process.env['HOME'] ?? ''}/`))
  const now = options.now ?? (() => beijingNowIso())
  const checks: CoverCheck[] = []
  const failures: string[] = []
  const source = sourceCheck(path)
  checks.push({ name: 'source', passed: source.passed, detail: source.detail })
  if (!source.passed) failures.push(source.detail)

  let exists = false
  let sizeBytes: number | null = null
  let sha256: string | null = null
  let format: CoverFormat | null = null
  let width: number | null = null
  let height: number | null = null
  let aspect: CoverAspect | null = null

  if (!existsSync(path)) {
    checks.push({ name: 'exists', passed: false, detail: '文件不存在。' })
    failures.push(`封面不存在：${path}`)
  } else {
    const stat = statSync(path)
    exists = stat.isFile()
    checks.push({ name: 'exists', passed: exists, detail: exists ? '文件存在。' : '路径不是普通文件。' })
    if (!exists) failures.push(`封面不是普通文件：${path}`)
    if (exists) {
      sizeBytes = stat.size
      if (sizeBytes === 0) {
        checks.push({ name: 'non-empty', passed: false, detail: '文件为空。' })
        failures.push('封面文件为空。')
      } else {
        checks.push({ name: 'non-empty', passed: true, detail: `${sizeBytes} 字节。` })
      }
      sha256 = sha256File(path)
      const ext = extname(path).toLowerCase()
      if (ext === '.webp') {
        checks.push({ name: 'extension', passed: false, detail: '扩展名 .webp 不受支持。' })
      } else if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
        checks.push({ name: 'extension', passed: false, detail: `扩展名 ${ext || '(无)'} 不受支持。` })
        failures.push(`封面扩展名必须是 .png/.jpg/.jpeg：${ext || '(无)'}`)
      } else {
        checks.push({ name: 'extension', passed: true, detail: `扩展名 ${ext}。` })
      }

      if (sizeBytes > 0) {
        const buffer = readFileSync(path)
        const parsed = readImageHeader(buffer)
        if (parsed.header === null) {
          checks.push({ name: 'format', passed: false, detail: parsed.error ?? '读不出文件头。' })
          failures.push(parsed.error ?? '读不出封面文件头。')
        } else {
          format = parsed.header.format
          width = parsed.header.width
          height = parsed.header.height
          const extFormat: CoverFormat = ext === '.png' ? 'png' : 'jpeg'
          const extMatches = (ext === '.png' || ext === '.jpg' || ext === '.jpeg') && extFormat === format
          checks.push({
            name: 'format',
            passed: extMatches,
            detail: `文件头 ${format.toUpperCase()}，扩展名 ${ext || '(无)'}。`,
          })
          if (!extMatches && (ext === '.png' || ext === '.jpg' || ext === '.jpeg')) {
            failures.push(`扩展名 ${ext} 与文件头 ${format.toUpperCase()} 不一致。`)
          }
          const sizeOk = width >= MIN_COVER_WIDTH && height >= MIN_COVER_HEIGHT
          checks.push({
            name: 'pixel-size',
            passed: sizeOk,
            detail: `${width}x${height}，最小要求 ${MIN_COVER_WIDTH}x${MIN_COVER_HEIGHT}。`,
          })
          if (!sizeOk) failures.push(`像素尺寸不足：${width}x${height}`)
          aspect = classifyAspect(width, height)
          checks.push({
            name: 'aspect-ratio',
            passed: aspect !== null,
            detail: aspect === null ? `${width}x${height} 不是 16:9 或 4:3。` : `比例 ${aspect}。`,
          })
          if (aspect === null) failures.push(`封面纵横比不合格：${width}x${height}. 只接受 16:9 或 4:3。`)
        }
      }
    }
  }

  return {
    schemaVersion: COVER_VERIFICATION_SCHEMA_VERSION,
    verifiedAt: now(),
    reviewer: 'opsdeck verify-cover',
    path,
    fileName: basename(path),
    exists,
    sizeBytes,
    sha256,
    format,
    width,
    height,
    aspect,
    sourceKind: source.kind,
    ok: failures.length === 0,
    failures,
    checks,
    visualReview: {
      automated: false,
      status: 'not-automated',
      note: '自动化只核验来源、格式、像素尺寸与纵横比；书名标题清晰可见等画面项仍需运营人员目检。',
    },
  }
}

/** 默认留痕路径：状态目录下 cover-verifications/<stamp>.json。 */
export function defaultCoverVerificationRecordPath(now: string = beijingNowIso()): string {
  const stamp = `${now.replaceAll('-', '').replaceAll(':', '').replace('T', '-').replace('+08:00', '')}-${String(Date.now() % 1000).padStart(3, '0')}`
  return join(stateRoot(), 'cover-verifications', `${stamp}.json`)
}

export function writeCoverVerificationRecord(
  result: CoverVerificationResult,
  recordPath: string = defaultCoverVerificationRecordPath(),
): string {
  const target = resolve(recordPath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  return target
}

/** 核验并在不通过时抛结构化的退 2 错误。 */
export function assertCoverVerified(inputPath: string, options: VerifyCoverOptions = {}): CoverVerificationResult {
  const result = verifyCoverFile(inputPath, options)
  if (!result.ok) {
    throw new OpsdeckError(
      'COVER_INVALID',
      `封面核验未通过：${result.failures.join('；')}`,
      2,
      {
        failedStage: 'preflight',
        mayHaveSiteSideEffect: false,
        hint: '按 docs/cover-verification.md 换用 image-gen/<书名>/cover_<lang>_titled.png 成品封面 PNG/JPEG 后重试。',
      },
    )
  }
  return result
}
