import { describe, expect, it } from 'vitest'

import type { PublishConfig } from '../config/publish-config.js'
import type { FormSnapshot } from '../page/upload-page.js'
import type { ArchiveRow } from '../read/archives.js'
import { assertPublishedVisibility, assertReadyToSubmit, detectSubmitHumanSignal, parseSubmitAnswer } from './publish.js'

/**
 * 投稿应答的解析口径与提交前核对。
 *
 * 判据：读不懂就是读不懂。返回 null 让调用方把「没有应答」与「应答读不懂」分开处理，
 * 不要猜一个默认 code 出来。
 */

describe('parseSubmitAnswer', () => {
  it('读得出作品号与 code', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: 0, data: { bvid: 'BV1xx411c7mD' } }))
    expect(answer).toEqual({ bvid: 'BV1xx411c7mD', code: 0, message: null })
  })

  it('作品号另一个字段名也认', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: 0, data: { bvidstr: 'BV1yy411c7mE' } }))
    expect(answer?.bvid).toBe('BV1yy411c7mE')
  })

  it('站点拒绝时带上 code 与提示语', () => {
    const answer = parseSubmitAnswer(JSON.stringify({ code: -400, message: '稿件标题不合法' }))
    expect(answer).toEqual({ bvid: null, code: -400, message: '稿件标题不合法' })
  })

  it('应答体不是 JSON 时返回 null，不猜', () => {
    expect(parseSubmitAnswer('<html>502</html>')).toBeNull()
  })

  it('应答体是空串时返回 null', () => {
    expect(parseSubmitAnswer('')).toBeNull()
  })

  it('缺 data 时作品号是 null，code 照原样读', () => {
    expect(parseSubmitAnswer(JSON.stringify({ code: 0 }))).toEqual({
      bvid: null,
      code: 0,
      message: null,
    })
  })
})

function sampleConfig(): PublishConfig {
  return {
    source: '/tmp/example.toml',
    account: 'main',
    videos: ['/tmp/video.mp4'],
    cover: '/tmp/cover.png',
    title: '大泼猴 第1章（测试稿件）',
    partition: '知识',
    declaration: '含AI生成内容',
    tags: ['大泼猴', '西游', '成长'],
    description: '第一段。\n\n第二段。',
    visibility: 'self',
    publishMode: 'now',
    scheduleAt: null,
    upstream: null,
  }
}

function sampleArchive(overrides: Partial<ArchiveRow> = {}): ArchiveRow {
  return {
    bvid: 'BV1xoSHz7Efc',
    aid: 117838702452604,
    title: '大泼猴 第1章（测试稿件）',
    state: 0,
    stateDesc: '开放浏览',
    publishTime: 0,
    scheduleTime: 0,
    onlySelf: 1,
    topicId: 21,
    typeName: '',
    view: 0,
    ...overrides,
  }
}

function sampleSnapshot(overrides: Partial<FormSnapshot> = {}): FormSnapshot {
  return {
    title: '大泼猴 第1章（测试稿件）',
    description: '第一段。\n\n第二段。',
    tags: ['大泼猴', '西游', '成长'],
    partition: '知识',
    partitionId: 1010,
    declaration: '含AI生成内容',
    visibility: 'self',
    scheduledAt: null,
    scheduleActive: false,
    scheduleText: '',
    coverUrl: 'https://example.invalid/cover.jpg',
    videoFiles: ['video'],
    submittedPartition: 21,
    ...overrides,
  }
}

describe('assertReadyToSubmit', () => {
  it('全部字段一致时放行，标签顺序不影响判据', () => {
    expect(() =>
      assertReadyToSubmit(sampleSnapshot({ tags: ['成长', '大泼猴', '西游'] }), sampleConfig()),
    ).not.toThrow()
  })

  it('可见范围不是配置值时拦下，不提交', () => {
    expect(() => assertReadyToSubmit(sampleSnapshot({ visibility: 'public' }), sampleConfig())).toThrow(
      /可见范围/,
    )
  })

  it('标题、分区、创作声明、标签、简介不一致都拦下', () => {
    expect(() => assertReadyToSubmit(sampleSnapshot({ title: '别的标题' }), sampleConfig())).toThrow(/标题/)
    expect(() => assertReadyToSubmit(sampleSnapshot({ partition: '娱乐' }), sampleConfig())).toThrow(/分区/)
    expect(() =>
      assertReadyToSubmit(sampleSnapshot({ declaration: '内容无需标注' }), sampleConfig()),
    ).toThrow(/创作声明/)
    expect(() => assertReadyToSubmit(sampleSnapshot({ tags: ['大泼猴'] }), sampleConfig())).toThrow(/标签/)
    expect(() => assertReadyToSubmit(sampleSnapshot({ description: '改过了' }), sampleConfig())).toThrow(
      /简介/,
    )
  })
})

describe('assertPublishedVisibility', () => {
  it('自见投稿回读 onlySelf=1 放行', () => {
    expect(() => assertPublishedVisibility(sampleConfig(), sampleArchive())).not.toThrow()
  })

  it('自见投稿回读 onlySelf=0 立即拦下', () => {
    expect(() => assertPublishedVisibility(sampleConfig(), sampleArchive({ onlySelf: 0 }))).toThrow(
      /不是仅自己可见/,
    )
  })

  it('自见投稿回读缺失时按需要人工处理，不误报成功', () => {
    expect(() => assertPublishedVisibility(sampleConfig(), null)).toThrow(/无法核对仅自己可见/)
  })

  it('公开投稿不套用自见判据，回读缺失也不误报', () => {
    expect(() =>
      assertPublishedVisibility({ ...sampleConfig(), visibility: 'public' }, sampleArchive({ onlySelf: 0 })),
    ).not.toThrow()
    expect(() => assertPublishedVisibility({ ...sampleConfig(), visibility: 'public' }, null)).not.toThrow()
  })
})

describe('assertReadyToSubmit 封面与定时一致性', () => {
  it('封面为空时按退 2 拦下，不提交', () => {
    for (const coverUrl of [null, '']) {
      let caught: unknown
      try {
        assertReadyToSubmit(sampleSnapshot({ coverUrl }), sampleConfig())
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({
        code: 'HUMAN_REQUIRED',
        exitCode: 2,
        failedStage: 'fill',
        mayHaveSiteSideEffect: true,
      })
      expect((caught as Error).message).toMatch(/封面/)
    }
  })

  it('配置不指定封面但页面已有封面（站点抽帧）时放行', () => {
    const config: PublishConfig = { ...sampleConfig(), cover: null }
    expect(() => assertReadyToSubmit(sampleSnapshot({ coverUrl: 'https://example.invalid/auto-cover.jpg' }), config)).not.toThrow()
  })

  it('配置不指定封面时不做封面非空断言', () => {
    const config: PublishConfig = { ...sampleConfig(), cover: null }
    expect(() => assertReadyToSubmit(sampleSnapshot({ coverUrl: null }), config)).not.toThrow()
  })

  it('立即投稿时定时开关必须关闭且没有定时时间', () => {
    expect(() => assertReadyToSubmit(sampleSnapshot({ scheduleActive: true }), sampleConfig())).toThrow(/定时开关/)
    expect(() =>
      assertReadyToSubmit(sampleSnapshot({ scheduledAt: '2026-12-02T04:00:00.000Z' }), sampleConfig()),
    ).toThrow(/定时/)
  })

  it('定时投稿时开关打开且时间与区域文本一致才放行', () => {
    const scheduleAt = Date.UTC(2026, 11, 2, 4, 0, 0) / 1000
    const config: PublishConfig = { ...sampleConfig(), publishMode: 'schedule', scheduleAt }
    const snapshot = sampleSnapshot({
      scheduleActive: true,
      scheduledAt: new Date(scheduleAt * 1000).toISOString(),
      scheduleText: '定时发布 2026-12-02 12:00',
    })
    expect(() => assertReadyToSubmit(snapshot, config)).not.toThrow()
    expect(() => assertReadyToSubmit({ ...snapshot, scheduleActive: false }, config)).toThrow(/定时开关/)
    expect(() => assertReadyToSubmit({ ...snapshot, scheduledAt: '2026-12-02T05:00:00.000Z' }, config)).toThrow(/定时时间/)
    expect(() => assertReadyToSubmit({ ...snapshot, scheduleText: '定时发布 2026-12-02 13:00' }, config)).toThrow(/定时区域/)
  })
})

describe('detectSubmitHumanSignal', () => {
  it('识别验证码、安全验证与审核拦截提示', () => {
    expect(detectSubmitHumanSignal(JSON.stringify({ code: 0, data: { need_captcha: true } }), null)).toMatch(/验证码/)
    expect(detectSubmitHumanSignal(JSON.stringify({ code: -1, data: { v_voucher: 'voucher' } }), null)).toMatch(/安全验证/)
    expect(detectSubmitHumanSignal(JSON.stringify({ code: -1, message: '稿件审核未通过' }), '稿件审核未通过')).toMatch(/审核/)
    expect(detectSubmitHumanSignal(JSON.stringify({ code: -400, message: '稿件标题不合法' }), '稿件标题不合法')).toBeNull()
  })

  it('成功应答只按结构化字段识别验证信号，不扫描普通文案关键词', () => {
    expect(detectSubmitHumanSignal(JSON.stringify({ code: 0, message: '审核通过' }), '审核通过', true)).toBeNull()
    expect(detectSubmitHumanSignal(JSON.stringify({ code: 0, data: { need_captcha: true } }), null, true)).toMatch(/验证码/)
  })
})
