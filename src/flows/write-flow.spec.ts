/**
 * 写操作公共生命周期的编排单测：假依赖、假标签页，不连专用 Chrome。
 *
 * 判据：运行记录必落盘；控制文件与关页失败都不盖业务错误；keepPage 只关通道不关页。
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChromeHandle } from '../console/chrome.js'
import type { ConsoleChannel } from '../console/ports.js'
import type { Tab } from '../console/tabs.js'
import { OpsdeckError } from '../errors.js'
import { CONTROL_FILE_NAME } from '../state/control-file.js'
import type { RunRecord } from '../state/run-record.js'
import { writeRunRecord } from '../state/run-record.js'

import { runWriteFlow, secondsSince, type WriteFlowDeps } from './write-flow.js'

interface FlowRecord extends RunRecord {
  runDir: string | null
  note: string | null
}

const temporaryDirectories: string[] = []
const originalHome = process.env['OPSDECK_HOME']
const originalMcp = process.env['OPSDECK_MCP']

afterEach(() => {
  if (originalHome === undefined) {
    delete process.env['OPSDECK_HOME']
  } else {
    process.env['OPSDECK_HOME'] = originalHome
  }
  if (originalMcp === undefined) {
    delete process.env['OPSDECK_MCP']
  } else {
    process.env['OPSDECK_MCP'] = originalMcp
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function makeHome(): string {
  const directory = mkdtempSync(join(tmpdir(), 'opsdeck-flow-'))
  temporaryDirectories.push(directory)
  process.env['OPSDECK_HOME'] = directory
  return directory
}

function fakeHandle(): ChromeHandle {
  return {
    account: 'main',
    port: 9357,
    debugBase: 'http://127.0.0.1:9357',
    profileDir: 'C:\\profiles\\main',
    launched: false,
  }
}

function fakeChannel(): ConsoleChannel & { closed: boolean } {
  const channel = {
    closed: false,
    evaluate: vi.fn(async () => undefined),
    waitReady: vi.fn(async () => true),
    navigate: vi.fn(async () => undefined),
    cookies: vi.fn(async () => []),
    rectOf: vi.fn(async () => null),
    click: vi.fn(async () => false),
    clickPoint: vi.fn(async () => undefined),
    hoverPoint: vi.fn(async () => undefined),
    clickText: vi.fn(async () => false),
    setValue: vi.fn(async () => false),
    setFileInput: vi.fn(async () => false),
    insertText: vi.fn(async () => undefined),
    pressKey: vi.fn(async () => undefined),
    captureResponse: vi.fn(() => {
      throw new Error('不该登记应答等待')
    }),
    close: () => {
      channel.closed = true
    },
  }
  return channel
}

interface HarnessOptions {
  readonly keepPage?: boolean
  readonly run?: (channel: ConsoleChannel, record: FlowRecord) => Promise<void>
  readonly persist?: typeof writeRunRecord
  readonly tabCloseError?: Error
  readonly loginError?: Error
  readonly chromeVersion?: string | null
}

function createHarness(options: HarnessOptions = {}) {
  const home = makeHome()
  const channel = fakeChannel()
  const calls: string[] = []
  const openTabArgs: Array<{ debugBase: string; url: string | undefined; mcpLogDir: string | undefined }> = []
  const tab: Tab = {
    channel,
    targetId: 'page-1',
    debugBase: 'http://127.0.0.1:9357',
    close: async () => {
      calls.push('tab.close')
      if (options.tabCloseError !== undefined) throw options.tabCloseError
      channel.close()
    },
  }
  const deps: WriteFlowDeps = {
    requireLogin: async (account) => {
      calls.push(`login:${account}`)
      if (options.loginError !== undefined) throw options.loginError
      return { loggedIn: true, uname: 'tester', mid: 1, handle: fakeHandle() }
    },
    ensureChrome: async (account) => {
      calls.push(`chrome:${account}`)
      return fakeHandle()
    },
    readChromeVersion: async () => {
      calls.push('version')
      return options.chromeVersion === undefined ? 'Chrome/158.0.0.0' : options.chromeVersion
    },
    openTab: async (debugBase, url, openOptions) => {
      calls.push(`open:${url ?? ''}`)
      openTabArgs.push({ debugBase, url, mcpLogDir: openOptions?.mcpLogDir })
      return tab
    },
    ...(options.persist === undefined ? {} : { writeRunRecord: options.persist }),
    now: () => 1_700_000_000_000,
  }
  const run =
    options.run ??
    (async (_channel: ConsoleChannel, record: FlowRecord) => {
      record.note = 'done'
    })
  const invoke = async (): Promise<FlowRecord> =>
    await runWriteFlow<FlowRecord>({
      kind: 'publish',
      account: 'main',
      keepPage: options.keepPage ?? false,
      deps,
      createRecord: (startedAt) => ({
        kind: 'publish',
        startedAt,
        finishedAt: startedAt,
        seconds: 0,
        ok: false,
        runDir: null,
        note: null,
      }),
      control: (chromeVersion) => ({
        params: { account: 'main', cookie: 'SESSDATA=x' },
        ...(chromeVersion === null ? {} : { chromeVersion }),
      }),
      run: async ({ channel: used, record }) => await run(used, record),
    })
  return { home, channel, calls, deps, openTabArgs, invoke }
}

function readOnlyRecord(home: string): Record<string, unknown> {
  const kinds = readdirSync(join(home, 'runs'))
  const kind = kinds[0] ?? ''
  const stamps = readdirSync(join(home, 'runs', kind))
  const stamp = stamps[0] ?? ''
  return JSON.parse(readFileSync(join(home, 'runs', kind, stamp, 'record.json'), 'utf8')) as Record<string, unknown>
}

function readOnlyControl(home: string): Record<string, unknown> {
  const kinds = readdirSync(join(home, 'runs'))
  const kind = kinds[0] ?? ''
  const stamps = readdirSync(join(home, 'runs', kind))
  const stamp = stamps[0] ?? ''
  return JSON.parse(readFileSync(join(home, 'runs', kind, stamp, CONTROL_FILE_NAME), 'utf8')) as Record<
    string,
    unknown
  >
}

describe('secondsSince', () => {
  it('按两位小数计时', () => {
    expect(secondsSince(1_000, 2_234)).toBe(1.23)
    expect(secondsSince(1_000, 1_000)).toBe(0)
  })
})

describe('写操作生命周期', () => {
  it('成功时落运行记录与控制文件，并按顺序收尾', async () => {
    const harness = createHarness()
    const record = await harness.invoke()
    expect(harness.calls).toEqual(['login:main', 'chrome:main', 'version', 'open:about:blank', 'tab.close'])
    expect(record.ok).toBe(true)
    expect(record.error).toBeUndefined()
    expect(record.note).toBe('done')
    expect(record.runDir).not.toBeNull()
    expect(record.controlFile).toBe(join(record.runDir ?? '', CONTROL_FILE_NAME))
    expect(record.controlError).toBeNull()
    const saved = readOnlyRecord(harness.home)
    expect(saved['ok']).toBe(true)
    // 运行记录的落盘发生在拿到目录名之前，落盘内容里的 runDir 照旧是 null。
    expect(saved['runDir']).toBeNull()
    const control = readOnlyControl(harness.home)
    expect((control['environment'] as Record<string, unknown>)['chrome']).toBe('Chrome/158.0.0.0')
    expect((control['params'] as Record<string, unknown>)['cookie']).toBe('***')
  })

  it('MCP 目录按操作类型传给开页', async () => {
    process.env['OPSDECK_MCP'] = '1'
    const harness = createHarness()
    await harness.invoke()
    const mcpLogDir = harness.openTabArgs[0]?.mcpLogDir
    expect(mcpLogDir).toBeDefined()
    expect(mcpLogDir?.includes('/mcp/publish/')).toBe(true)
  })

  it('业务失败时照常落记录，并把错误码写进记录', async () => {
    const harness = createHarness({
      run: async () => {
        throw new OpsdeckError('FIELD_WRITE_FAILED', '标题回读不一致。')
      },
    })
    await expect(harness.invoke()).rejects.toMatchObject({
      code: 'FIELD_WRITE_FAILED',
      exitCode: 1,
    })
    const saved = readOnlyRecord(harness.home)
    expect(saved['ok']).toBe(false)
    expect(saved['error']).toBe('标题回读不一致。')
    expect(saved['errorCode']).toBe('FIELD_WRITE_FAILED')
    expect(saved['controlFile']).not.toBeNull()
    expect(harness.channel.closed).toBe(true)
    expect(harness.calls).toContain('tab.close')
  })

  it('非业务异常归到 UNEXPECTED，不伪装成业务错误码', async () => {
    const harness = createHarness({
      run: async () => {
        throw new Error('boom')
      },
    })
    await expect(harness.invoke()).rejects.toThrow('boom')
    const saved = readOnlyRecord(harness.home)
    expect(saved['ok']).toBe(false)
    expect(saved['error']).toBe('boom')
    expect(saved['errorCode']).toBe('UNEXPECTED')
  })

  it('控制文件失败只写 controlError，不盖业务错误', async () => {
    const brokenDeps = {
      get buildInfo(): never {
        throw new Error('control boom')
      },
    }
    const harness = createHarness({
      run: async () => {
        throw new OpsdeckError('COMMENT_POST_FAILED', '站点拒绝评论。')
      },
    })
    harness.deps.controlDeps = brokenDeps
    await expect(harness.invoke()).rejects.toMatchObject({
      code: 'COMMENT_POST_FAILED',
      exitCode: 1,
    })
    const saved = readOnlyRecord(harness.home)
    expect(saved['ok']).toBe(false)
    expect(saved['error']).toBe('站点拒绝评论。')
    expect(saved['errorCode']).toBe('COMMENT_POST_FAILED')
    expect(saved['controlError']).toBe('control boom')
    expect(saved['controlFile']).toBeNull()
  })

  it('运行记录落盘失败不盖业务错误', async () => {
    const harness = createHarness({
      run: async () => {
        throw new OpsdeckError('READ_FAILED', '作品列表里没有该作品。')
      },
      persist: () => {
        throw new Error('disk full')
      },
    })
    await expect(harness.invoke()).rejects.toMatchObject({
      code: 'READ_FAILED',
      exitCode: 1,
    })
    expect(harness.channel.closed).toBe(true)
    expect(harness.calls).toContain('tab.close')
  })

  it('keepPage 时只关通道，不关标签页', async () => {
    const harness = createHarness({ keepPage: true })
    const record = await harness.invoke()
    expect(record.ok).toBe(true)
    expect(harness.channel.closed).toBe(true)
    expect(harness.calls).not.toContain('tab.close')
  })

  it('关标签页失败不影响运行记录', async () => {
    const harness = createHarness({ tabCloseError: new Error('close boom') })
    const record = await harness.invoke()
    expect(record.ok).toBe(true)
    expect(record.runDir).not.toBeNull()
  })

  it('登录态确认不通过时不开页、不落运行记录', async () => {
    const harness = createHarness({
      loginError: new OpsdeckError('LOGIN_REQUIRED', '没有登录态。', 2),
    })
    await expect(harness.invoke()).rejects.toMatchObject({ code: 'LOGIN_REQUIRED', exitCode: 2 })
    expect(harness.calls).toEqual(['login:main'])
    expect(() => readOnlyRecord(harness.home)).toThrow()
  })
})
