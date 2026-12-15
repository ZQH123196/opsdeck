import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { OpsdeckBuildInfo } from '../build-info.js'
import {
  buildControlFile,
  collectEnvironment,
  describeSourceFile,
  extractProvenance,
  findUpstreamControl,
  redactControlValue,
  sha256File,
} from './control-file.js'

const temporaryDirectories: string[] = []

function makeTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'opsdeck-control-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const BUILD_INFO: OpsdeckBuildInfo = {
  version: '0.1.0-dev.0',
  commit: 'a'.repeat(40),
  commitTime: '2026-12-16T10:00:00+08:00',
  builtAt: '2026-12-16T11:00:00+08:00',
  dirty: false,
  source: 'build',
}

const RECORD = {
  kind: 'publish',
  startedAt: '2026-12-16T12:00:00+08:00',
  finishedAt: '2026-12-16T12:00:42+08:00',
  seconds: 42,
  ok: true,
}

describe('control file document', () => {
  it('带操作时间、opsdeck 完整 commit、环境与参数', () => {
    const document = buildControlFile(
      RECORD,
      {
        params: { bvid: 'BV1xx411c7mD', title: '测试标题' },
        chromeVersion: 'Chrome/158.0.0.0',
      },
      {
        buildInfo: BUILD_INFO,
        nowIso: '2026-12-16T12:00:43+08:00',
        environment: {
          platform: 'linux',
          arch: 'x64',
          osRelease: '6.6.87.2-microsoft-standard-WSL2',
          wsl: true,
          wslDistro: 'Ubuntu',
          node: 'v22.17.0',
          chrome: 'Chrome/158.0.0.0',
        },
      },
    )
    expect(document.schemaVersion).toBe(1)
    expect(document.kind).toBe('publish')
    expect(document.generatedAt).toBe('2026-12-16T12:00:43+08:00')
    expect(document.operation).toEqual({
      startedAt: RECORD.startedAt,
      finishedAt: RECORD.finishedAt,
      seconds: 42,
      ok: true,
      error: null,
      errorCode: null,
    })
    expect(document.producer).toEqual({
      name: 'opsdeck',
      version: '0.1.0-dev.0',
      commit: 'a'.repeat(40),
      commitTime: BUILD_INFO.commitTime,
      builtAt: BUILD_INFO.builtAt,
      dirty: false,
      source: 'build',
    })
    expect(document.environment.wsl).toBe(true)
    expect(document.params).toEqual({ bvid: 'BV1xx411c7mD', title: '测试标题' })
    expect(document.run).toEqual({ recordFile: 'record.json', controlFile: 'control.json' })
  })

  it('未固化的构建信息如实记 null，不编造 commit', () => {
    const document = buildControlFile(
      { ...RECORD, ok: false, error: '失败', errorCode: 'READ_FAILED' },
      { params: {} },
      {
        buildInfo: {
          version: '0.1.0-dev.0',
          commit: null,
          commitTime: null,
          builtAt: null,
          dirty: null,
          source: 'unstamped',
        },
        environment: collectEnvironment('Chrome/158.0.0.0'),
      },
    )
    expect(document.producer.commit).toBeNull()
    expect(document.producer.source).toBe('unstamped')
    expect(document.operation.errorCode).toBe('READ_FAILED')
    expect(document.environment.chrome).toBe('Chrome/158.0.0.0')
    expect(document.environment.node).toBe(process.version)
  })
})

describe('参数脱敏', () => {
  it('按敏感键名脱敏，并清掉签名查询参数里的值', () => {
    const redacted = redactControlValue({
      bvid: 'BV1xx411c7mD',
      cookie: 'SESSDATA=abc',
      nested: { csrf: '1234', token: 'xyz', headers: { Authorization: 'Bearer abc' } },
      text: '普通正文',
      url: 'https://example.test/api?w_rid=deadbeef&csrf=1234&plain=1',
      list: [{ apiKey: 'secret' }, 'ok'],
    })
    expect(redacted).toEqual({
      bvid: 'BV1xx411c7mD',
      cookie: '***',
      nested: { csrf: '***', token: '***', headers: { Authorization: '***' } },
      text: '普通正文',
      url: 'https://example.test/api?w_rid=***&csrf=***&plain=1',
      list: [{ apiKey: '***' }, 'ok'],
    })
  })
})

describe('源产物摘要', () => {
  it('记录文件名、大小、修改时间与 sha256', () => {
    const directory = makeTempDir()
    const file = join(directory, 'video.mp4')
    const content = Buffer.from('fake video bytes')
    writeFileSync(file, content)
    const expected = createHash('sha256').update(content).digest('hex')

    const source = describeSourceFile({ role: 'video', path: file })
    expect(source).toMatchObject({
      role: 'video',
      path: file,
      fileName: 'video.mp4',
      exists: true,
      sizeBytes: content.length,
      sha256: expected,
      upstreamControl: null,
    })
    expect(source.modifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/)
    expect(sha256File(file)).toBe(expected)
  })

  it('源文件不存在时如实记录错误，不抛异常', () => {
    const source = describeSourceFile({ role: 'cover', path: '/definitely/missing/cover.png' })
    expect(source.exists).toBe(false)
    expect(source.sha256).toBeNull()
    expect(source.error).toBeTruthy()
    expect(source.upstreamControl).toBeNull()
  })

  it('引用同目录上游控制文件的溯源块并脱敏', () => {
    const directory = makeTempDir()
    const video = join(directory, 'final_ch1.mp4')
    writeFileSync(video, 'video')
    const upstreamPath = join(directory, 'final_ch1.mp4.control.json')
    writeFileSync(
      upstreamPath,
      JSON.stringify({
        schemaVersion: 1,
        provenance: {
          producer: 'trans_app',
          commit: 'b'.repeat(40),
          commitTime: '2026-12-15T09:00:00+08:00',
          producedAt: '2026-12-15T10:00:00+08:00',
          environment: { node: 'v22.17.0' },
          params: { model: 'doubao', apiKey: 'should-hide' },
        },
      }),
    )

    const source = describeSourceFile({ role: 'video', path: video })
    expect(source.upstreamControl).not.toBeNull()
    expect(source.upstreamControl?.path).toBe(upstreamPath)
    expect(source.upstreamControl?.fileName).toBe('final_ch1.mp4.control.json')
    expect(source.upstreamControl?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(source.upstreamControl?.provenance).toEqual({
      producer: 'trans_app',
      commit: 'b'.repeat(40),
      commitTime: '2026-12-15T09:00:00+08:00',
      producedAt: '2026-12-15T10:00:00+08:00',
      environment: { node: 'v22.17.0' },
      params: { model: 'doubao', apiKey: '***' },
    })
  })

  it('识别 trans_app 约定字段：commitSha / commitDate / generatedAt / environment / parameters', () => {
    const directory = makeTempDir()
    const video = join(directory, 'final.mp4')
    writeFileSync(video, 'video')
    const manifest = join(directory, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        schemaVersion: 3,
        provenance: {
          producer: 'trans_app',
          commitSha: 'f'.repeat(40),
          commitDate: '2026-12-15T09:00:00+08:00',
          generatedAt: '2026-12-15T10:00:00+08:00',
          environment: { os: 'linux', node: 'v22.17.0' },
          parameters: { model: 'doubao', cookie: 'SESSDATA=x' },
        },
      }),
    )
    const reference = findUpstreamControl(video)
    expect(reference?.path).toBe(manifest)
    expect(reference?.provenance).toEqual({
      producer: 'trans_app',
      commitSha: 'f'.repeat(40),
      commitDate: '2026-12-15T09:00:00+08:00',
      generatedAt: '2026-12-15T10:00:00+08:00',
      environment: { os: 'linux', node: 'v22.17.0' },
      parameters: { model: 'doubao', cookie: '***' },
    })
  })

  it('从成片同名 xml 的 <Provenance> CDATA 引用溯源块（含 commitStatus=unavailable）', () => {
    const directory = makeTempDir()
    const video = join(directory, 'final_书名_now_1-30.mp4')
    writeFileSync(video, 'video')
    const xmlPath = join(directory, 'final_书名_now_1-30.xml')
    const provenance = {
      schemaVersion: 1,
      producer: 'trans_app',
      commit: null,
      commitDate: null,
      commitStatus: 'unavailable',
      generatedAt: '2026-12-16T08:00:00+08:00',
      environment: { os: { platform: 'linux', release: '6.6.0', arch: 'x64' }, runtime: { name: 'node', version: 'v22.17.0' } },
      parameters: { model: 'doubao', token: 'should-hide' },
    }
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<FinalVideoManifest>
  <Provenance><![CDATA[${JSON.stringify(provenance)}]]></Provenance>
</FinalVideoManifest>`,
    )

    const source = describeSourceFile({ role: 'video', path: video })
    expect(source.upstreamControl?.path).toBe(xmlPath)
    expect(source.upstreamControl?.fileName).toBe('final_书名_now_1-30.xml')
    expect(source.upstreamControl?.provenance).toEqual({
      ...provenance,
      parameters: { model: 'doubao', token: '***' },
    })
  })

  it('封面在祖先 _prompt/cover_base.json 的 provenance 块里找到上游溯源', () => {
    const directory = makeTempDir()
    const imageGen = join(directory, 'bookA')
    const coverDirectory = join(imageGen, 'zh-Hans')
    mkdirSync(coverDirectory, { recursive: true })
    mkdirSync(join(imageGen, '_prompt'), { recursive: true })
    const cover = join(coverDirectory, 'cover.png')
    writeFileSync(cover, 'cover')
    const coverBase = join(imageGen, '_prompt', 'cover_base.json')
    writeFileSync(
      coverBase,
      JSON.stringify({
        schemaVersion: 2,
        prompt: 'base prompt',
        provenance: {
          schemaVersion: 1,
          producer: 'trans_app',
          commit: '1'.repeat(40),
          commitDate: '2026-12-16T07:00:00+08:00',
          commitStatus: 'resolved',
          generatedAt: '2026-12-16T08:00:00+08:00',
          environment: {},
          parameters: { aspect: '16:9' },
        },
      }),
    )
    const reference = findUpstreamControl(cover)
    expect(reference?.path).toBe(coverBase)
    expect(reference?.provenance).toMatchObject({
      schemaVersion: 1,
      producer: 'trans_app',
      commit: '1'.repeat(40),
      commitStatus: 'resolved',
      generatedAt: '2026-12-16T08:00:00+08:00',
      parameters: { aspect: '16:9' },
    })
  })

  it('没有溯源字段的普通 JSON 不当成上游控制文件', () => {
    const directory = makeTempDir()
    const video = join(directory, 'video.mp4')
    writeFileSync(video, 'video')
    writeFileSync(join(directory, 'video.control.json'), JSON.stringify({ note: '普通说明' }))
    writeFileSync(join(directory, 'control.json'), JSON.stringify({ schemaVersion: 1 }))
    expect(findUpstreamControl(video)).toBeNull()
  })

  it('识别祖先目录 manifest.json 的溯源块与带注释的 jsonc', () => {
    const directory = makeTempDir()
    const nested = join(directory, 'book', 'zh-Hans', 'mode')
    mkdirSync(nested, { recursive: true })
    const video = join(nested, 'final.mp4')
    writeFileSync(video, 'video')
    writeFileSync(
      join(directory, 'book', 'manifest.json'),
      `{
        // 注释
        "provenance": {
          "commit": "${'c'.repeat(40)}",
          "producedAt": "2026-12-15T10:00:00+08:00",
        }
      }`,
    )
    const reference = findUpstreamControl(video)
    expect(reference?.path).toBe(join(directory, 'book', 'manifest.json'))
    expect(reference?.provenance).toEqual({
      commit: 'c'.repeat(40),
      producedAt: '2026-12-15T10:00:00+08:00',
    })
  })
})

describe('上游溯源块识别', () => {
  it('顶层已知字段也可摘出', () => {
    expect(
      extractProvenance({
        commit: 'd'.repeat(40),
        producedAt: '2026-12-15T10:00:00+08:00',
        environment: { os: 'linux' },
        params: { chapter: 1 },
        unrelated: 'x',
      }),
    ).toEqual({
      commit: 'd'.repeat(40),
      producedAt: '2026-12-15T10:00:00+08:00',
      environment: { os: 'linux' },
      params: { chapter: 1 },
    })
  })

  it('没有 commit/产出时间时返回 null', () => {
    expect(extractProvenance({ note: 'x' })).toBeNull()
  })
})
