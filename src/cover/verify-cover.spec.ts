import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { OpsdeckError } from '../errors.js'
import {
  assertCoverVerified,
  verifyCoverFile,
  writeCoverVerificationRecord,
} from './verify-cover.js'

const dirs: string[] = []
const originalHome = process.env.OPSDECK_HOME

afterEach(() => {
  if (originalHome === undefined) delete process.env.OPSDECK_HOME
  else process.env.OPSDECK_HOME = originalHome
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'opsdeck-cover-'))
  dirs.push(dir)
  return dir
}

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function jpegHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(21)
  buffer[0] = 0xff
  buffer[1] = 0xd8
  buffer[2] = 0xff
  buffer[3] = 0xc0
  buffer.writeUInt16BE(17, 4)
  buffer[6] = 8
  buffer.writeUInt16BE(height, 7)
  buffer.writeUInt16BE(width, 9)
  return buffer
}

function writeTitledPng(root: string, width = 2048, height = 1152, ext = '.png'): string {
  const dir = join(root, 'image-gen', '书名')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `cover_zh-Hans_titled${ext}`)
  writeFileSync(path, pngHeader(width, height))
  return path
}

describe('verifyCoverFile', () => {
  it('合法成品带标题 PNG：来源、文件头、尺寸、纵横比全部通过', () => {
    const root = tempDir()
    const path = writeTitledPng(root)
    const result = verifyCoverFile(path)
    expect(result.ok).toBe(true)
    expect(result.sourceKind).toBe('image-gen-titled')
    expect(result.format).toBe('png')
    expect(result.width).toBe(2048)
    expect(result.height).toBe(1152)
    expect(result.aspect).toBe('16:9')
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.visualReview.automated).toBe(false)
  })

  it('合法 JPEG 4:3 成品副本也通过', () => {
    const root = tempDir()
    const path = join(root, 'cover_zh-Hans_titled.jpg')
    writeFileSync(path, jpegHeader(1600, 1200))
    const result = verifyCoverFile(path)
    expect(result.ok).toBe(true)
    expect(result.format).toBe('jpeg')
    expect(result.aspect).toBe('4:3')
    expect(result.sourceKind).toBe('titled-copy')
  })

  it('拒绝 final-video 无字底图、webp、比例不对与小尺寸', () => {
    const root = tempDir()
    const finalCover = join(root, 'final-video', 'tts-single', 'book', 'cover_zh-Hans.png')
    mkdirSync(join(root, 'final-video', 'tts-single', 'book'), { recursive: true })
    writeFileSync(finalCover, pngHeader(1920, 1080))
    expect(verifyCoverFile(finalCover).ok).toBe(false)
    expect(verifyCoverFile(finalCover).failures.join('；')).toMatch(/final-video/)

    const webp = join(root, 'cover_zh-Hans_titled.webp')
    writeFileSync(webp, Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'))
    expect(verifyCoverFile(webp).ok).toBe(false)

    const square = join(root, 'cover_zh-Hans_titled.png')
    writeFileSync(square, pngHeader(1000, 1000))
    expect(verifyCoverFile(square).failures.join('；')).toMatch(/纵横比/)

    const small = join(root, 'small', 'cover_zh-Hans_titled.png')
    mkdirSync(join(root, 'small'), { recursive: true })
    writeFileSync(small, pngHeader(320, 180))
    expect(verifyCoverFile(small).failures.join('；')).toMatch(/像素尺寸不足/)

    const mismatch = join(root, 'mismatch.jpg')
    writeFileSync(mismatch, pngHeader(1920, 1080))
    expect(verifyCoverFile(mismatch).ok).toBe(false)
  })

  it('assertCoverVerified 失败退 2 并带结构化字段', () => {
    const root = tempDir()
    const path = join(root, 'final-video', 'book', 'cover_zh-Hans.png')
    mkdirSync(join(root, 'final-video', 'book'), { recursive: true })
    writeFileSync(path, pngHeader(1920, 1080))
    let caught: unknown
    try {
      assertCoverVerified(path)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpsdeckError)
    expect(caught).toMatchObject({
      code: 'COVER_INVALID',
      exitCode: 2,
      failedStage: 'preflight',
      mayHaveSiteSideEffect: false,
    })
  })
})

describe('核验留痕', () => {
  it('写 JSON 留痕文件，含源路径、摘要与总判定', () => {
    const root = tempDir()
    const home = tempDir()
    process.env.OPSDECK_HOME = home
    const path = writeTitledPng(root)
    const result = verifyCoverFile(path)
    const recordPath = writeCoverVerificationRecord(result)
    expect(recordPath.startsWith(join(home, 'cover-verifications'))).toBe(true)
    const saved = JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>
    expect(saved['ok']).toBe(true)
    expect(saved['path']).toBe(path)
    expect(saved['sha256']).toMatch(/^[0-9a-f]{64}$/)
    expect(saved['verifiedAt']).toMatch(/\+08:00$/)
  })
})
