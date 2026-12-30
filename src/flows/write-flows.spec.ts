/**
 * 三个写流程的编排单测：假通道、假页面模型、假时间，不连专用 Chrome。
 *
 * 判据：流程只负责顺序与记录；异常时记录必落盘，keepPage 只关通道不关页。
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const pageState = vi.hoisted(() => ({
  comment: {
    list: [] as string[],
    rpids: [] as Array<number | null>,
    replyVisible: true,
    count: null as number | null,
    postError: null as Error | null,
    postResult: { ok: true, text: '', rpid: 1, toast: null, needCaptcha: false },
    pinnedCalls: 0,
    pinnedTargets: [] as string[],
    deletedTargets: [] as string[],
    replyTargets: [] as string[],
  },
  edit: {
    description: '新简介',
    coverUrl: 'https://example.invalid/new.png',
    opens: 0,
    mismatchAfterSave: false,
    coverUnchangedAfterSave: false,
  },
}))

vi.mock('../util/poll.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../util/poll.js')>()
  return { ...actual, sleep: async () => undefined }
})

vi.mock('../page/comment-box.js', async () => {
  class CommentBox {
    readonly channel: unknown
    bvid: string | null = null
    constructor(channel: unknown) {
      this.channel = channel
    }
    async open(bvid: string): Promise<void> {
      this.bvid = bvid
    }
    async scrollToList(): Promise<void> {}
    async listTexts(): Promise<string[]> {
      return pageState.comment.list
    }
    async allTexts(): Promise<string[]> {
      return pageState.comment.list
    }
    async listEntries(): Promise<Array<{ rpid: number | null; text: string }>> {
      return pageState.comment.list.map((text, index) => ({
        rpid: pageState.comment.rpids[index] ?? null,
        text,
      }))
    }
    async count(): Promise<number | null> {
      return pageState.comment.count
    }
    async post(text: string): Promise<typeof pageState.comment.postResult> {
      if (pageState.comment.postError !== null) throw pageState.comment.postError
      pageState.comment.list = [...pageState.comment.list, text]
      return { ...pageState.comment.postResult, text }
    }
    async pin(target: string | { rpid: number | null; text: string }): Promise<void> {
      pageState.comment.pinnedCalls += 1
      pageState.comment.pinnedTargets.push(typeof target === 'string' ? target : target.text)
    }
    async delete(
      target: string | { rpid: number | null; text: string },
    ): Promise<{ deleted: string; count: number | null }> {
      const text = typeof target === 'string' ? target : target.text
      pageState.comment.deletedTargets.push(text)
      pageState.comment.list = pageState.comment.list.filter((row) => row !== text)
      return { deleted: text, count: pageState.comment.count }
    }
    async reply(
      target: string | { rpid: number | null; text: string },
      text: string,
    ): Promise<typeof pageState.comment.postResult> {
      if (pageState.comment.postError !== null) throw pageState.comment.postError
      pageState.comment.replyTargets.push(typeof target === 'string' ? target : target.text)
      const replyRow = text.split('\n')[0] ?? ''
      if (pageState.comment.replyVisible) {
        pageState.comment.list = [...pageState.comment.list, replyRow]
      }
      return { ...pageState.comment.postResult, text }
    }
  }
  return {
    CommentBox,
    firstLineOf: (text: string) => text.split('\n')[0] ?? '',
    editorTextMatches: (actual: string, expected: string) => actual.replace(/\s+/g, '').includes(expected.replace(/\s+/g, '')),
    normalizeEditorText: (value: string) => value.replace(/\s+/g, ''),
  }
})

vi.mock('../page/edit-page.js', async () => ({
  openEditPage: async () => {
    pageState.edit.opens += 1
    const openIndex = pageState.edit.opens
    return {
      snapshot: async () => ({
        title: '标题',
        description:
          openIndex > 1 && pageState.edit.mismatchAfterSave ? '保存后不一致的简介' : pageState.edit.description,
        tags: [],
        partition: '知识',
        partitionId: 1,
        declaration: '含AI生成内容',
        visibility: 'self',
        scheduledAt: null,
        scheduleText: '',
        coverUrl:
          openIndex > 1 && pageState.edit.coverUnchangedAfterSave
            ? 'https://example.invalid/old.png'
            : pageState.edit.coverUrl,
        videoFiles: [],
        submittedPartition: null,
      }),
      setDescription: async (value: string) => {
        pageState.edit.description = value
      },
      replaceCover: async () => pageState.edit.coverUrl,
      submit: async () => undefined,
      waitSubmitResult: async () => ({ ok: true, marker: '保存成功', bvid: 'BV1xx411c7mD', url: '' }),
    }
  },
}))

vi.mock('../read/archives.js', async () => ({
  readArchives: async () => [
    {
      bvid: 'BV1xx411c7mD',
      aid: 123,
      title: '标题',
      state: 0,
      stateDesc: '开放浏览',
      publishTime: 0,
      scheduleTime: 0,
      onlySelf: 1,
      topicId: null,
      typeName: '',
      view: 0,
    },
  ],
}))

vi.mock('../console/tabs.js', () => ({
  mcpLogDirFor: () => ({}),
  openTab: async () => tabState.tab,
}))

import type { ConsoleChannel } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'

import { runComment } from './comment.js'
import { runEdit } from './edit.js'
import { runReply } from './reply.js'
import type { WriteFlowDeps } from './write-flow.js'

const temporaryDirectories: string[] = []
const originalHome = process.env['OPSDECK_HOME']

afterEach(() => {
  if (originalHome === undefined) {
    delete process.env['OPSDECK_HOME']
  } else {
    process.env['OPSDECK_HOME'] = originalHome
  }
  pageState.comment = {
    list: [],
    rpids: [],
    replyVisible: true,
    count: null,
    postError: null,
    postResult: { ok: true, text: '', rpid: 1, toast: null, needCaptcha: false },
    pinnedCalls: 0,
    pinnedTargets: [],
    deletedTargets: [],
    replyTargets: [],
  }
  pageState.edit = {
    description: '新简介',
    coverUrl: 'https://example.invalid/new.png',
    opens: 0,
    mismatchAfterSave: false,
    coverUnchangedAfterSave: false,
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const tabState = vi.hoisted(() => ({
  tab: {
    channel: {} as ConsoleChannel,
    targetId: 'page-1',
    debugBase: 'http://127.0.0.1:9357',
    close: async () => undefined,
  },
}))

function makeHome(): string {
  const directory = mkdtempSync(join(tmpdir(), 'opsdeck-flows-'))
  temporaryDirectories.push(directory)
  process.env['OPSDECK_HOME'] = directory
  return directory
}

function makeChannel(): ConsoleChannel {
  return {
    evaluate: async () => undefined,
    waitReady: async () => true,
    navigate: async () => undefined,
    cookies: async () => [],
    rectOf: async () => null,
    click: async () => false,
    clickPoint: async () => undefined,
    hoverPoint: async () => undefined,
    clickText: async () => false,
    setValue: async () => false,
    setFileInput: async () => false,
    insertText: async () => undefined,
    pressKey: async () => undefined,
    captureResponse: () => {
      throw new Error('不该登记应答等待')
    },
    close: () => undefined,
  }
}

function makeDeps(): WriteFlowDeps {
  const tab = tabState.tab
  tab.channel = makeChannel()
  return {
    requireLogin: async () => ({
      loggedIn: true,
      uname: 'tester',
      mid: 1,
      handle: {
        account: 'main',
        port: 9357,
        debugBase: 'http://127.0.0.1:9357',
        profileDir: 'C:\\profiles\\main',
        launched: false,
      },
    }),
    ensureChrome: async () => ({
      account: 'main',
      port: 9357,
      debugBase: 'http://127.0.0.1:9357',
      profileDir: 'C:\\profiles\\main',
      launched: false,
    }),
    readChromeVersion: async () => 'Chrome/158.0.0.0',
    openTab: async () => tab,
  }
}

function currentRunDir(): string {
  const home = process.env['OPSDECK_HOME'] ?? ''
  const kinds = readdirSync(join(home, 'runs'))
  const kind = kinds[0] ?? ''
  const stamps = readdirSync(join(home, 'runs', kind))
  const stamp = stamps.at(-1) ?? ''
  return join(home, 'runs', kind, stamp)
}

function currentRecord(): Record<string, unknown> {
  const runDir = currentRunDir()
  return JSON.parse(readFileSync(join(runDir, 'record.json'), 'utf8')) as Record<string, unknown>
}

describe('评论流程', () => {
  it('只读分支记录前后列表与条数', async () => {
    makeHome()
    const two = ['第一条', '第二条']
    pageState.comment.list = [...two]
    pageState.comment.count = 2
    const record = await runComment({ bvid: 'BV1xx411c7mD', readOnly: true, deps: makeDeps() })
    expect(record.ok).toBe(true)
    expect(record.before).toEqual(two)
    expect(record.after).toEqual(two)
    expect(record.afterCount).toBe(2)
    expect(record.runDir).not.toBeNull()
    expect(record.controlFile).toBeNull()
    expect(existsSync(join(currentRunDir(), 'control.json'))).toBe(false)
    expect(existsSync(join(currentRunDir(), 'record.json'))).toBe(true)
  })

  it('发评论失败时错误码写进运行记录且照常落盘', async () => {
    makeHome()
    pageState.comment.postError = new OpsdeckError('COMMENT_POST_FAILED', '站点拒绝评论：code=-1')
    await expect(runComment({ bvid: 'BV1xx411c7mD', text: '作品不错。', deps: makeDeps() })).rejects.toMatchObject({
      code: 'COMMENT_POST_FAILED',
    })
    const saved = currentRecord()
    expect(saved['ok']).toBe(false)
    expect(saved['errorCode']).toBe('COMMENT_POST_FAILED')
    expect(saved['controlFile']).not.toBeNull()
  })

  it('发评论后置顶并回读列表', async () => {
    makeHome()
    pageState.comment.list = ['已有评论']
    pageState.comment.count = 1
    const record = await runComment({
      bvid: 'BV1xx411c7mD',
      text: '作品不错。',
      pin: true,
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.pinned).toBe('作品不错。')
    expect(pageState.comment.pinnedCalls).toBe(1)
    expect(record.after).toEqual(['已有评论', '作品不错。'])
  })

  it('删除后列表核对按全量列表判', async () => {
    makeHome()
    pageState.comment.list = ['要删的评论', '保留的评论']
    pageState.comment.count = 1
    const record = await runComment({ bvid: 'BV1xx411c7mD', deleteMatch: '要删的', deps: makeDeps() })
    expect(record.ok).toBe(true)
    expect(record.deleted).toBe('要删的评论')
    expect(record.before).toEqual(['要删的评论', '保留的评论'])
    expect(record.after).toEqual(['保留的评论'])
  })

  it('置顶片段命中多条时退 2、列出候选 rpid，不置顶任何一条', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条', '无关评论']
    pageState.comment.rpids = [101, 102, 103]
    let caught: unknown
    try {
      await runComment({ bvid: 'BV1xx411c7mD', pinMatch: '重复片段', deps: makeDeps() })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'COMMENT_TARGET_AMBIGUOUS', exitCode: 2 })
    expect((caught as Error).message).toMatch(/rpid=101/)
    expect((caught as Error).message).toMatch(/rpid=102/)
    expect(pageState.comment.pinnedCalls).toBe(0)
    expect(currentRecord()['errorCode']).toBe('COMMENT_TARGET_AMBIGUOUS')
  })

  it('置顶按 rpid 精确定位重复文本中的指定评论', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条']
    pageState.comment.rpids = [101, 102]
    const record = await runComment({
      bvid: 'BV1xx411c7mD',
      pin: true,
      rpid: 102,
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.targetRpid).toBe(102)
    expect(pageState.comment.pinnedCalls).toBe(1)
    expect(pageState.comment.pinnedTargets).toEqual(['重复片段 第二条'])
  })

  it('删除片段命中多条时退 2 且不执行删除', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条']
    pageState.comment.rpids = [101, 102]
    await expect(
      runComment({ bvid: 'BV1xx411c7mD', deleteMatch: '重复片段', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'COMMENT_TARGET_AMBIGUOUS', exitCode: 2 })
    expect(pageState.comment.deletedTargets).toEqual([])
    expect(pageState.comment.list).toEqual(['重复片段 第一条', '重复片段 第二条'])
  })

  it('删除按 rpid 精确定位后只删目标', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条']
    pageState.comment.rpids = [101, 102]
    const record = await runComment({
      bvid: 'BV1xx411c7mD',
      delete: true,
      rpid: 101,
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.targetRpid).toBe(101)
    expect(pageState.comment.deletedTargets).toEqual(['重复片段 第一条'])
    expect(pageState.comment.list).toEqual(['重复片段 第二条'])
  })

  it('全量列表匹配不受前 12 条截断影响', async () => {
    makeHome()
    pageState.comment.list = Array.from({ length: 20 }, (_, index) => `第${index + 1}条评论`)
    pageState.comment.rpids = Array.from({ length: 20 }, (_, index) => 500 + index)
    const record = await runComment({
      bvid: 'BV1xx411c7mD',
      pinMatch: '第18条评论',
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.targetRpid).toBe(517)
    expect(pageState.comment.pinnedTargets).toEqual(['第18条评论'])
  })

  it('rpid 与片段匹配互斥，参数不合法时不落记录', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条']
    pageState.comment.rpids = [101]
    await expect(
      runComment({ bvid: 'BV1xx411c7mD', pinMatch: '重复片段', rpid: 101, deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID', exitCode: 2 })
    await expect(
      runComment({ bvid: 'BV1xx411c7mD', delete: true, deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID', exitCode: 2 })
    expect(() => currentRecord()).toThrow()
  })

  it('参数不合法时不落记录', async () => {
    makeHome()
    await expect(runComment({ bvid: 'BV1xx411c7mD', deps: makeDeps() })).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      exitCode: 2,
    })
    expect(() => currentRecord()).toThrow()
  })
})

describe('回复流程', () => {
  it('目标评论不在列表里时报 COMMENT_TARGET_NOT_FOUND 并落记录', async () => {
    makeHome()
    pageState.comment.list = ['别的评论']
    await expect(
      runReply({ bvid: 'BV1xx411c7mD', match: '找不到的片段', text: '回复正文。', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'COMMENT_TARGET_NOT_FOUND' })
    expect(currentRecord()['errorCode']).toBe('COMMENT_TARGET_NOT_FOUND')
  })

  it('回复后回读不到就报 REPLY_POST_FAILED', async () => {
    makeHome()
    pageState.comment.list = ['目标评论']
    pageState.comment.replyVisible = false
    await expect(
      runReply({ bvid: 'BV1xx411c7mD', match: '目标评论', text: '回复正文。', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'REPLY_POST_FAILED' })
    expect(currentRecord()['errorCode']).toBe('REPLY_POST_FAILED')
  })

  it('回复出现在列表里才算成功', async () => {
    makeHome()
    pageState.comment.list = ['目标评论']
    const record = await runReply({
      bvid: 'BV1xx411c7mD',
      match: '目标评论',
      text: '回复正文。',
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.appeared).toBe(true)
    expect(record.after).toEqual(['目标评论', '回复正文。'])
    expect(record.runDir).not.toBeNull()
  })

  it('回复片段命中多条时退 2，不调用回复', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条']
    pageState.comment.rpids = [101, 102]
    await expect(
      runReply({ bvid: 'BV1xx411c7mD', match: '重复片段', text: '回复正文。', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'COMMENT_TARGET_AMBIGUOUS', exitCode: 2 })
    expect(pageState.comment.replyTargets).toEqual([])
    expect(currentRecord()['errorCode']).toBe('COMMENT_TARGET_AMBIGUOUS')
  })

  it('回复按 rpid 精确定位重复文本中的指定评论', async () => {
    makeHome()
    pageState.comment.list = ['重复片段 第一条', '重复片段 第二条']
    pageState.comment.rpids = [101, 102]
    const record = await runReply({
      bvid: 'BV1xx411c7mD',
      rpid: 102,
      text: '回复正文。',
      deps: makeDeps(),
    })
    expect(record.ok).toBe(true)
    expect(record.targetRpid).toBe(102)
    expect(pageState.comment.replyTargets).toEqual(['重复片段 第二条'])
  })

  it('--match 与 --rpid 互斥且二选一必填', async () => {
    makeHome()
    await expect(
      runReply({ bvid: 'BV1xx411c7mD', text: '回复正文。', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID', exitCode: 2 })
    await expect(
      runReply({
        bvid: 'BV1xx411c7mD',
        match: '目标评论',
        rpid: 101,
        text: '回复正文。',
        deps: makeDeps(),
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID', exitCode: 2 })
    expect(() => currentRecord()).toThrow()
  })

  it('正文为空退 2，不开页不落记录', async () => {
    makeHome()
    await expect(
      runReply({ bvid: 'BV1xx411c7mD', match: '目标评论', text: '   ', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID', exitCode: 2 })
    expect(() => currentRecord()).toThrow()
  })
})

describe('编辑流程', () => {
  it('成功时记录保存前后的状态与保存标记', async () => {
    makeHome()
    const record = await runEdit({ bvid: 'BV1xx411c7mD', description: '新简介', deps: makeDeps() })
    expect(record.ok).toBe(true)
    expect(record.aid).toBe(123)
    expect(record.archiveBefore?.bvid).toBe('BV1xx411c7mD')
    expect(record.saveMarker).toBe('保存成功')
    expect(record.stateAfterSave?.description).toBe('新简介')
    expect(record.steps).toHaveLength(1)
    expect(record.runDir).not.toBeNull()
  })

  it('简介写好但保存后回读不一致时报 EDIT_SAVE_FAILED', async () => {
    makeHome()
    pageState.edit.mismatchAfterSave = true
    await expect(
      runEdit({ bvid: 'BV1xx411c7mD', description: '期望的简介', deps: makeDeps() }),
    ).rejects.toMatchObject({ code: 'EDIT_SAVE_FAILED' })
    expect(currentRecord()['errorCode']).toBe('EDIT_SAVE_FAILED')
  })

  it('简介与封面都不给退 2', async () => {
    makeHome()
    await expect(runEdit({ bvid: 'BV1xx411c7mD', deps: makeDeps() })).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      exitCode: 2,
    })
  })

  it('keepPage 时只关通道，不关标签页', async () => {
    makeHome()
    let tabClosed = false
    let channelClosed = false
    const deps = makeDeps()
    const tab = tabState.tab
    const baseChannel = makeChannel()
    tab.channel = {
      ...baseChannel,
      close: () => {
        channelClosed = true
      },
    }
    tab.close = async () => {
      tabClosed = true
    }
    const record = await runEdit({
      bvid: 'BV1xx411c7mD',
      description: '新简介',
      keepPage: true,
      deps,
    })
    expect(record.ok).toBe(true)
    expect(channelClosed).toBe(true)
    expect(tabClosed).toBe(false)
    // 还原共享的假标签页，避免影响后续用例。
    tab.close = async () => undefined
  })
})
