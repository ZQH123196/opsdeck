/**
 * 投稿页的页面模型。
 *
 * 页面是 Vue 2 微应用，控件分三类，各走一条通道：
 * - 原生输入框：原生 setter 加 input 事件。
 * - 富文本（简介）：聚焦后走 CDP 文本插入，编辑器只认真实输入。
 * - 自绘控件（创作声明、分区、可见范围、定时发布）：直接触达组件或节点。
 *
 * 不猜。每次写入都回读权威状态，读不到或对不上立刻抛错。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { fieldWriteError, humanRequiredError, OpsdeckError, pageNotReadyError } from '../errors.js'
import { pollUntil, sleep } from '../util/poll.js'

import {
  COVER_DIALOG,
  COVER_EMPTY,
  COVER_IMAGE,
  COVER_INPUT,
  CREATION_DECLARATION_ITEMS,
  DESCRIPTION_EDITOR,
  PARTITION_CONTROLLER,
  PARTITION_DROPDOWN,
  PARTITION_HUMAN_TYPE,
  PARTITION_ITEMS,
  SCHEDULE_SECTION,
  SCHEDULE_SWITCH,
  STATEMENT_SELECT,
  SUBMIT_BUTTON,
  TAG_CHIPS,
  TAG_INPUT,
  TITLE_INPUT,
  UPLOAD_PAGE_URL,
  VIDEO_FILE_INPUT,
  VISIBILITY_CHECKED,
  VISIBILITY_CONTAINER,
  VISIBILITY_LABELS,
} from './selectors.js'
import { formatEpochSeconds } from '../util/time.js'
import { assertNoHumanIntervention } from './human-intervention.js'

const JS_FIND_FORM = `
  const form = [...document.querySelectorAll('*')].map(e => e.__vue__)
    .find(v => v && v.$data && 'tid' in v.$data && 'title' in v.$data && 'custom_tags' in v.$data);
`

const JS_FIND_RECORD = `
  const holder = [...document.querySelectorAll('*')].map(e => e.__vue__)
    .find(v => v && v.$data && Array.isArray(v.$data.record) && v.$data.record.length > 0);
  const record = holder ? holder.$data.record[holder.$data.record.length - 1] : null;
`

const JS_FIND_PARTITION = `
  const partitionEl = document.querySelector('${PARTITION_HUMAN_TYPE}');
  const partitionVm = partitionEl && partitionEl.__vue__;
`

const JS_FIND_STATEMENT = `
  const statementEl = document.querySelector('${STATEMENT_SELECT}');
  const statementVm = statementEl && statementEl.__vue__;
`

const JS_SNAPSHOT = `(() => {${JS_FIND_FORM}${JS_FIND_RECORD}${JS_FIND_PARTITION}${JS_FIND_STATEMENT}
  if (!form) return null;
  const cover = document.querySelector('${COVER_IMAGE}');
  const coverStyle = cover ? (cover.style.backgroundImage || '') : '';
  const coverMatch = coverStyle.match(/url\\("?([^")]+)"?\\)/);
  const schedule = document.querySelector('${SCHEDULE_SECTION}');
  const scheduleSwitch = document.querySelector(${JSON.stringify(SCHEDULE_SWITCH)});
  const scheduleActive = scheduleSwitch ? String(scheduleSwitch.className).includes('active') : null;
  const isChecked = (label) => [...document.querySelectorAll('${VISIBILITY_CONTAINER}')].some(el =>
    (el.innerText || '').trim().startsWith(label) && el.querySelector('${VISIBILITY_CHECKED}') !== null);
  const domVisibility = isChecked(${JSON.stringify(VISIBILITY_LABELS.self)}) ? 'self'
    : isChecked(${JSON.stringify(VISIBILITY_LABELS.public)}) ? 'public' : null;
  return {
    title: form.title || '',
    description: form.desc || '',
    tags: [...document.querySelectorAll('${TAG_CHIPS}')]
      .map(chip => (chip.innerText || '').trim()).filter(Boolean),
    partition: partitionVm && partitionVm.selected ? partitionVm.selected.name : null,
    partitionId: partitionVm ? (partitionVm.$props.value || null) : null,
    declaration: statementVm ? statementVm.selectedLabel || null : null,
    visibility: domVisibility,
    scheduledAt: form.dtime ? new Date(form.dtime * 1000).toISOString() : null,
    scheduleActive,
    scheduleText: schedule ? schedule.innerText.replace(/\\s+/g, ' ').slice(0, 80) : '',
    coverUrl: coverMatch ? coverMatch[1] : null,
    videoFiles: record && Array.isArray(record.videos)
      ? record.videos.map(v => v.fileTitle || v.filename || '') : [],
    submittedPartition: record && record.tid !== undefined ? record.tid : null,
  };
})()`

const JS_PAGE_STATUS = `(() => {
  const text = document.body.innerText;
  const done = (text.match(/上传完成/g) || []).length;
  const percents = (text.match(/\\d{1,3}%/g) || []);
  const submit = [...document.querySelectorAll('span,div,button')]
    .filter(e => (e.innerText || '').trim() === '立即投稿');
  return {
    done,
    percents: percents.slice(0, 6),
    submitVisible: submit.some(e => e.getBoundingClientRect().width > 0),
    text: text.slice(0, 300),
  };
})()`

const JS_DECLARATION_OPTIONS = `(() => {${JS_FIND_STATEMENT}
  if (!statementVm) return [];
  return [...document.querySelectorAll('${CREATION_DECLARATION_ITEMS}')].map(li => (li.innerText || '').trim());
})()`

const JS_PARTITION_OPTIONS = `(() => {${JS_FIND_PARTITION}
  if (!partitionVm) return [];
  return (partitionVm.humanTypeList || []).map(item => item.name);
})()`

const JS_TAG_INPUT_VM = `
  const vm = [...document.querySelectorAll('*')].map(el => el.__vue__)
    .find(item => item && item.$options && item.$options.name === 'TagInput');
`

const JS_DETECT_DRAFT_DIALOG = `(() => {
  const tips = [...document.querySelectorAll('.entrance-tip')];
  const tip = tips.find(el => (el.innerText || '').includes('未提交的视频'));
  if (!tip) return { present: false, count: null, text: '' };
  const text = (tip.innerText || '').replace(/\\s+/g, ' ').trim();
  const match = text.match(/本地浏览器存在\\s*(\\d+)\\s*个未提交的视频/);
  return { present: true, count: match ? Number(match[1]) : null, text: text.slice(0, 200) };
})()`

const JS_OPEN_PARTITION_PANEL = `(() => {
  const vm = document.querySelector('${PARTITION_DROPDOWN}');
  if (!vm || !vm.__vue__) return null;
  return Boolean(vm.__vue__.$data.dropComp);
})()`

const JS_COVER_EDITOR_OPEN = `(() => {
  const el = document.querySelector('${COVER_DIALOG}');
  return Boolean(el && el.getBoundingClientRect().height > 0);
})()`

export interface DraftDialogState {
  present: boolean
  count: number | null
  text: string
}

export type DraftPolicy = 'abort' | 'discard'

export interface UploadPageOpenOptions {
  draftPolicy?: DraftPolicy
}

export interface FormSnapshot {
  title: string
  description: string
  tags: string[]
  partition: string | null
  partitionId: number | null
  declaration: string | null
  visibility: 'public' | 'self' | null
  scheduledAt: string | null
  scheduleActive: boolean | null
  scheduleText: string
  coverUrl: string | null
  videoFiles: string[]
  submittedPartition: number | null
}

export interface UploadStatus {
  done: number
  percents: string[]
  submitVisible: boolean
  text: string
}

export interface UploadSample {
  seconds: number
  done: number
  percents: string[]
}

export interface UploadProgress {
  seconds: number
  samples: UploadSample[]
}

export interface SubmitResult {
  ok: boolean
  marker: string | null
  bvid: string | null
  url: string
}

export class UploadPage {
  private readonly channel: ConsoleChannel

  constructor(channel: ConsoleChannel) {
    this.channel = channel
  }

  /** 探测本地未提交视频草稿弹窗。只读现场，不做选择。 */
  async draftDialog(): Promise<DraftDialogState> {
    const raw = await this.channel.evaluate(JS_DETECT_DRAFT_DIALOG)
    const data = (raw ?? {}) as Record<string, unknown>
    return {
      present: data['present'] === true,
      count: typeof data['count'] === 'number' ? data['count'] : null,
      text: readString(data['text']),
    }
  }

  /**
   * 打开投稿页。显式探测「本地浏览器存在 N 个未提交的视频」草稿弹窗。
   * 默认策略 abort：停下来要人工确认；策略 discard 需调用方显式选择。
   */
  static async open(channel: ConsoleChannel, options: UploadPageOpenOptions = {}): Promise<UploadPage> {
    const page = new UploadPage(channel)
    await channel.navigate(UPLOAD_PAGE_URL)
    await sleep(2_500)
    await channel.clickText('知道了')
    await sleep(500)
    const draft = await page.draftDialog()
    if (draft.present) {
      const policy = options.draftPolicy ?? 'abort'
      if (policy === 'discard') {
        if (!(await channel.clickText('不用了'))) {
          throw humanRequiredError(`检测到本地未提交草稿弹窗，但点不到「不用了」：${draft.text}`, {
            failedStage: 'open',
            mayHaveSiteSideEffect: false,
            hint: '人工在专用 Chrome 处理本地草稿弹窗后重试。',
          })
        }
        await sleep(1_000)
        const after = await page.draftDialog()
        if (after.present) {
          throw humanRequiredError(`点了「不用了」后草稿弹窗仍在：${after.text}`, {
            failedStage: 'open',
            mayHaveSiteSideEffect: false,
            hint: '人工在专用 Chrome 处理本地草稿弹窗后重试。',
          })
        }
      } else {
        throw humanRequiredError(
          `投稿页弹出本地未提交草稿提示：${draft.text || `本地浏览器存在 ${draft.count ?? '若干'} 个未提交的视频`}`,
          {
            failedStage: 'open',
            mayHaveSiteSideEffect: false,
            hint: '先确认草稿来源；确认都是旧测试稿后可显式加 --draft-policy discard 清空，或在专用 Chrome 里人工处理。',
          },
        )
      }
    }
    await assertNoHumanIntervention(channel, 'open', false)
    return page
  }

  async snapshot(): Promise<FormSnapshot> {
    const raw = await this.channel.evaluate(JS_SNAPSHOT)
    if (raw === null || raw === undefined) {
      throw pageNotReadyError('找不到投稿表单。页面可能不在投稿页。')
    }
    const data = raw as Record<string, unknown>
    const visibility = data['visibility']
    return {
      title: readString(data['title']),
      description: readString(data['description']),
      tags: readStringArray(data['tags']),
      partition: readNullableString(data['partition']),
      partitionId: readNullableNumber(data['partitionId']),
      declaration: readNullableString(data['declaration']),
      visibility: visibility === 'self' || visibility === 'public' ? visibility : null,
      scheduledAt: readNullableString(data['scheduledAt']),
      scheduleActive: typeof data['scheduleActive'] === 'boolean' ? data['scheduleActive'] : null,
      scheduleText: readString(data['scheduleText']),
      coverUrl: readNullableString(data['coverUrl']),
      videoFiles: readStringArray(data['videoFiles']),
      submittedPartition: readNullableNumber(data['submittedPartition']),
    }
  }

  async declarationOptions(): Promise<string[]> {
    return readStringArray(await this.channel.evaluate(JS_DECLARATION_OPTIONS))
  }

  async partitionOptions(): Promise<string[]> {
    return readStringArray(await this.channel.evaluate(JS_PARTITION_OPTIONS))
  }

  // ---------- 文本字段 ----------

  async setTitle(title: string): Promise<void> {
    if (!(await this.channel.setValue(TITLE_INPUT, title))) {
      throw fieldWriteError('找不到标题输入框。')
    }
    await sleep(400)
    const state = await this.snapshot()
    if (state.title !== title) {
      throw fieldWriteError(`标题回读不一致：期望 ${JSON.stringify(title)}，实际 ${JSON.stringify(state.title)}`)
    }
  }

  async setDescription(description: string): Promise<void> {
    const before = await this.snapshot()
    if (before.description === description) return
    if (!(await this.channel.click(DESCRIPTION_EDITOR))) {
      throw fieldWriteError('找不到简介编辑器。')
    }
    await sleep(300)
    if (before.description !== '') {
      // 全选旧内容再覆盖。编辑器不认直接赋值。
      await this.channel.pressKey('a', 'KeyA', 65, 2)
      await sleep(200)
    }
    await this.channel.insertText(description)
    await sleep(500)
    const after = await this.snapshot()
    if (after.description.trim() !== description.trim()) {
      throw fieldWriteError(
        `简介回读不一致：期望 ${JSON.stringify(description.slice(0, 20))}，实际 ${JSON.stringify(after.description.slice(0, 20))}`,
      )
    }
  }

  /**
   * 标签按配置定死。站点会自己塞推荐标签，配置没写的一律删掉。
   * 键盘添加不保证一次到位，每个标签都要回读确认。
   */
  async setTags(tags: string[]): Promise<void> {
    // 平台会自动灌入推荐标签：先清掉全部已有标签，再逐个添加配置标签。
    await this.dropTags([])
    for (const tag of tags) {
      await this.addTag(tag)
    }
    // 添加过程中若平台又补推荐标签，最后再按配置白名单清一次。
    await this.dropTags(tags)
    const state = await this.snapshot()
    const expected = [...tags].sort()
    const actual = [...state.tags].sort()
    if (expected.join('\u0000') !== actual.join('\u0000')) {
      throw fieldWriteError(`标签回读不一致：期望 ${expected.join(',')}，实际 ${actual.join(',')}`)
    }
  }

  private async addTag(tag: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await this.snapshot()
      if (state.tags.includes(tag)) return
      if (!(await this.channel.click(TAG_INPUT))) {
        throw fieldWriteError('找不到标签输入框。')
      }
      await sleep(150)
      await this.channel.setValue(TAG_INPUT, '')
      await this.channel.setValue(TAG_INPUT, tag)
      await sleep(350)
      await this.channel.pressKey('Enter', 'Enter', 13)
      await sleep(500)
    }
    const state = await this.snapshot()
    if (state.tags.includes(tag)) return
    const reasons: string[] = []
    // 键盘路径没成，改走组件自己的添加方法。返回值与回读都要检查，不能静默成功。
    const applied = await this.channel.evaluate(`(() => {
  const vueNodes = [...document.querySelectorAll('*')].map(el => el.__vue__).filter(Boolean);
  const vm = vueNodes.find(item => typeof item.setCustomTag === 'function')
    || vueNodes.find(item => item.$options && item.$options.name === 'TagInput');
  if (!vm || typeof vm.setCustomTag !== 'function') {
    return { ok: false, reason: '找不到可用的 setCustomTag 组件方法' };
  }
  try {
    const returned = vm.setCustomTag(${JSON.stringify(tag)});
    if (returned === false) return { ok: false, reason: 'setCustomTag 返回 false' };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'setCustomTag 抛错：' + (error && error.message ? error.message : String(error)) };
  }
})()`)
    const outcome = (applied ?? {}) as Record<string, unknown>
    if (outcome['ok'] === true) {
      await sleep(1_000)
      const after = await this.snapshot()
      if (after.tags.includes(tag)) return
      reasons.push(`setCustomTag 返回成功但回读不到，当前 ${after.tags.join(',') || '空'}`)
    } else {
      reasons.push(readString(outcome['reason']) || 'setCustomTag 调用失败')
    }
    // 组件方法不可用或没生效时，再走一次 DOM 聚焦输入加回车。
    const focused = await this.channel.evaluate(`(() => {
  const input = document.querySelector('${TAG_INPUT}');
  if (!input) return { ok: false, reason: '找不到标签输入框' };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  input.focus();
  if (typeof setter === 'function') setter.call(input, ${JSON.stringify(tag)});
  else input.value = ${JSON.stringify(tag)};
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  return { ok: true };
})()`)
    const focusOutcome = (focused ?? {}) as Record<string, unknown>
    if (focusOutcome['ok'] === true) {
      await sleep(1_000)
      const after = await this.snapshot()
      if (after.tags.includes(tag)) return
      reasons.push(`DOM 聚焦回车后回读不到，当前 ${after.tags.join(',') || '空'}`)
    } else {
      reasons.push(readString(focusOutcome['reason']) || 'DOM 聚焦回车失败')
    }
    throw fieldWriteError(`标签「${tag}」没写进去：${reasons.join('；')}`)
  }

  /** 删掉配置里没有的标签。按名字删，不按位置。 */
  private async dropTags(keep: string[]): Promise<void> {
    const wanted = new Set(keep)
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const state = await this.snapshot()
      const extras = state.tags.filter((tag) => !wanted.has(tag))
      const [target] = extras
      if (target === undefined) return
      const called = await this.channel.evaluate(`(() => {${JS_TAG_INPUT_VM}
  if (vm && typeof vm.deleteTag === 'function') {
    vm.deleteTag(${JSON.stringify(target)});
    return true;
  }
  const chips = [...document.querySelectorAll('${TAG_CHIPS}')];
  const chip = chips.find(item => (item.innerText || '').trim() === ${JSON.stringify(target)});
  if (!chip) return false;
  const kill = chip.querySelector('svg');
  if (!kill) return false;
  kill.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
  return true;
})()`)
      if (called !== true) {
        throw fieldWriteError(`删不掉推荐标签「${target}」。`)
      }
      await sleep(600)
      const after = await this.snapshot()
      if (after.tags.includes(target)) {
        throw fieldWriteError(`删不掉推荐标签「${target}」，站点没响应对删除。`)
      }
    }
    throw fieldWriteError('标签删不干净，站点一直在补推荐标签。')
  }

  // ---------- 选择字段 ----------

  /** 创作声明。选项由页面给出，不在选项里就是配置错。 */
  async setDeclaration(label: string): Promise<void> {
    const state = await this.snapshot()
    if (state.declaration === label) return
    const options = await this.declarationOptions()
    if (!options.includes(label)) {
      throw fieldWriteError(`创作声明里没有「${label}」。可选 ${options.join('、')}`)
    }
    const clicked = await this.channel.evaluate(`(() => {
  const target = ${JSON.stringify(label)};
  const item = [...document.querySelectorAll('${CREATION_DECLARATION_ITEMS}')]
    .find(li => (li.innerText || '').trim() === target);
  if (!item) return false;
  item.click();
  return true;
})()`)
    if (clicked !== true) {
      throw fieldWriteError(`点不到创作声明「${label}」。`)
    }
    await sleep(600)
    const after = await this.snapshot()
    if (after.declaration !== label) {
      throw fieldWriteError(`创作声明回读不一致：期望 ${label}，实际 ${after.declaration ?? '空'}`)
    }
  }

  /** 打开分区面板。已经打开就不重复点。 */
  private async openPartitionPanel(): Promise<void> {
    const opened = await this.channel.evaluate(JS_OPEN_PARTITION_PANEL)
    if (opened === null || opened === undefined) {
      throw fieldWriteError('找不到分区选择器。')
    }
    if (opened === true) return
    if (!(await this.channel.click(PARTITION_CONTROLLER))) {
      throw fieldWriteError('点不到分区选择器。')
    }
    await sleep(800)
  }

  async setPartition(name: string): Promise<void> {
    const state = await this.snapshot()
    if (state.partition === name) return
    const options = await this.partitionOptions()
    if (!options.includes(name)) {
      throw fieldWriteError(`分区里没有「${name}」。可选 ${options.join('、')}`)
    }
    await this.openPartitionPanel()
    const clicked = await this.channel.evaluate(`(() => {
  const item = document.querySelector(${JSON.stringify(`${PARTITION_ITEMS}[title="${name}"]`)});
  if (!item) return false;
  item.click();
  return true;
})()`)
    if (clicked !== true) {
      throw fieldWriteError(`点不到分区「${name}」。`)
    }
    await sleep(800)
    const after = await this.snapshot()
    if (after.partition !== name) {
      throw fieldWriteError(`分区回读不一致：期望 ${name}，实际 ${after.partition ?? '空'}`)
    }
  }

  /** 可见范围。只支持公开可见与仅自己可见两档。 */
  async setVisibility(visibility: 'public' | 'self'): Promise<void> {
    const label = VISIBILITY_LABELS[visibility]
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await this.snapshot()
      if (state.visibility === visibility) return
      const clicked = await this.channel.evaluate(`(() => {
  const target = ${JSON.stringify(label)};
  const containers = [...document.querySelectorAll('${VISIBILITY_CONTAINER}')];
  const item = containers.find(el => (el.innerText || '').trim().startsWith(target));
  if (!item) return false;
  item.click();
  return true;
})()`)
      if (clicked !== true) {
        throw fieldWriteError(`点不到可见范围「${label}」。`)
      }
      await sleep(800)
    }
    const after = await this.snapshot()
    if (after.visibility !== visibility) {
      throw fieldWriteError(`可见范围回读不一致：期望 ${visibility}，实际 ${after.visibility ?? '空'}`)
    }
  }

  // ---------- 封面 ----------

  private async coverEditorOpen(): Promise<boolean> {
    return (await this.channel.evaluate(JS_COVER_EDITOR_OPEN)) === true
  }

  /** 上传封面。已经有封面时不动手，直接返回现有地址。 */
  async setCover(windowsPath: string): Promise<string> {
    const state = await this.snapshot()
    if (state.coverUrl !== null && state.coverUrl !== '') {
      return state.coverUrl
    }
    return await this.uploadCover(windowsPath, COVER_EMPTY)
  }

  /** 替换已有封面。入口是封面块自身。 */
  async replaceCover(windowsPath: string): Promise<string> {
    return await this.uploadCover(windowsPath, COVER_IMAGE)
  }

  /**
   * 封面弹窗是三步向导：选图、裁 4:3、同步 16:9。
   * 「完成」至少要点两次：第一次触发同步询问，同步完再点一次才关窗。
   */
  private async uploadCover(windowsPath: string, opener: string): Promise<string> {
    const before = (await this.snapshot()).coverUrl
    const opened = await this.channel.evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(opener)});
  if (!el) return false;
  el.click();
  return true;
})()`)
    if (opened !== true) {
      throw fieldWriteError(`找不到封面入口：${opener}`)
    }
    await sleep(1_800)
    if (!(await this.channel.setFileInput(COVER_INPUT, [windowsPath]))) {
      throw fieldWriteError('封面弹窗里找不到图片输入框。')
    }
    await sleep(2_500)
    if (await this.clickDialogButton('确定', 3_000)) {
      await sleep(1_500)
    }
    for (let round = 0; round < 3; round += 1) {
      if (!(await this.coverEditorOpen())) break
      if (!(await this.clickDialogButton('完成', 8_000))) {
        throw fieldWriteError('封面弹窗里点不到「完成」。')
      }
      await sleep(1_200)
      await this.clickDialogButton('确认同步', 2_000)
      await sleep(1_200)
    }
    await sleep(2_000)
    if (await this.coverEditorOpen()) {
      throw fieldWriteError('封面弹窗没有关掉。')
    }
    const state = await this.snapshot()
    if (state.coverUrl === null || state.coverUrl === '') {
      throw fieldWriteError('封面没有落到表单上。')
    }
    if (state.coverUrl === before) {
      throw fieldWriteError('封面地址没有变化，这次上传可能没生效。')
    }
    return state.coverUrl
  }

  /**
   * 点可见的按钮。只认没有子节点的元素，且自身或父级的类名带 button 或 btn。
   * 站点按钮的类名不统一，只看自身会漏。
   */
  private async clickDialogButton(label: string, timeoutMs = 15_000): Promise<boolean> {
    const outcome = await pollUntil({
      timeoutMs,
      intervalMs: 500,
      check: async () => {
        const clicked = await this.channel.evaluate(`(() => {
  const target = ${JSON.stringify(label)};
  for (const el of document.querySelectorAll('*')) {
    if ((el.innerText || '').trim() !== target) continue;
    if (el.children.length > 0) continue;
    const clue = String(el.className || '') + ' ' + String((el.parentElement && el.parentElement.className) || '');
    if (!/button|btn/i.test(clue)) continue;
    if (el.getBoundingClientRect().width <= 0) continue;
    el.click();
    return true;
  }
  return false;
})()`)
        return clicked === true ? true : undefined
      },
    })
    return outcome.status === 'matched'
  }

  // ---------- 定时发布 ----------

  /** 定时开关当前是否打开。读不到开关就报错，不猜。 */
  private async scheduleSwitchActive(): Promise<boolean> {
    const active = await this.channel.evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(SCHEDULE_SWITCH)});
  return el ? String(el.className).includes('active') : null;
})()`)
    if (active === null || active === undefined) {
      throw fieldWriteError('找不到定时发布开关。')
    }
    return active === true
  }

  /**
   * 设置定时发布。传 null 表示取消定时。
   * 时间走表单的秒级时间戳，写完回读页面上的时间文本。
   */
  async setSchedule(unixSeconds: number | null): Promise<void> {
    const active = await this.scheduleSwitchActive()
    if (unixSeconds === null) {
      if (active) {
        await this.channel.evaluate(`document.querySelector(${JSON.stringify(SCHEDULE_SWITCH)}).click()`)
        await sleep(600)
      }
      return
    }
    if (!active) {
      await this.channel.evaluate(`document.querySelector(${JSON.stringify(SCHEDULE_SWITCH)}).click()`)
      await sleep(1_000)
    }
    const applied = await this.channel.evaluate(`(() => {${JS_FIND_FORM}
  if (!form) return false;
  form.dtime = ${Math.trunc(unixSeconds)};
  return true;
})()`)
    if (applied !== true) {
      throw fieldWriteError('写不进定时发布时间。')
    }
    await sleep(800)
    const expected = formatEpochSeconds(unixSeconds)
    const text = await this.channel.evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(SCHEDULE_SECTION)});
  return el ? el.innerText.replace(/\\s+/g, ' ') : '';
})()`)
    if (typeof text !== 'string' || !text.includes(expected)) {
      throw fieldWriteError(`定时发布时间没落到页面：期望 ${expected}，区域文本 ${JSON.stringify(String(text))}`)
    }
  }

  // ---------- 视频上传 ----------

  /** 把 Windows 侧的视频文件塞进上传控件。 */
  async attachVideo(windowsPath: string): Promise<void> {
    if (!(await this.channel.setFileInput(VIDEO_FILE_INPUT, [windowsPath]))) {
      throw fieldWriteError('上传页找不到视频文件输入框。')
    }
  }

  private async pageStatus(): Promise<UploadStatus> {
    const raw = await this.channel.evaluate(JS_PAGE_STATUS)
    const data = (raw ?? {}) as Record<string, unknown>
    return {
      done: typeof data['done'] === 'number' ? data['done'] : 0,
      percents: readStringArray(data['percents']),
      submitVisible: data['submitVisible'] === true,
      text: readString(data['text']),
    }
  }

  /** 等所有文件上传完成。按秒采样，运行记录里用得上。 */
  async waitUploaded(
    expected: number,
    options: { timeoutMs?: number; onSample?: (sample: UploadSample) => void } = {},
  ): Promise<UploadProgress> {
    const { timeoutMs = 3_600_000, onSample } = options
    const started = Date.now()
    const samples: UploadSample[] = []
    const outcome = await pollUntil({
      timeoutMs,
      intervalMs: 1_000,
      check: async () => {
        const status = await this.pageStatus()
        const sample: UploadSample = {
          seconds: round((Date.now() - started) / 1_000),
          done: status.done,
          percents: status.percents,
        }
        samples.push(sample)
        onSample?.(sample)
        if (status.done >= expected) return status
        if (samples.length % 5 === 0) {
          await assertNoHumanIntervention(this.channel, 'upload', true)
        }
        return undefined
      },
    })
    if (outcome.status === 'timeout') {
      throw new OpsdeckError('VIDEO_UPLOAD_TIMEOUT', '等待视频上传完成超时。')
    }
    return { seconds: round((Date.now() - started) / 1_000), samples }
  }

  // ---------- 投递 ----------

  /** 点「立即投稿」。投递结果要靠 waitSubmitResult 判，不能只看按钮。 */
  async submit(): Promise<void> {
    const clicked = await this.channel.evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(SUBMIT_BUTTON)});
  if (!el) return false;
  el.click();
  return true;
})()`)
    if (clicked !== true) {
      throw fieldWriteError('找不到「立即投稿」按钮。')
    }
  }

  /**
   * 等投递结果。
   * 成功判据是页面出现成功文案，或表单整块消失。站点投递成功后不给 BV 号，
   * BV 要从提交接口的应答里取，再用作品列表核对。
   */
  async waitSubmitResult(timeoutMs = 120_000): Promise<SubmitResult> {
    const markers = ['恭喜你上传第一个稿件', '投稿成功', '投递成功', '再投一个']
    // 等待时长非正时按立即超时处理：与轮询的 timeout 分支给同一个错误。
    if (timeoutMs <= 0) {
      throw submitUnconfirmedError()
    }
    const outcome = await pollUntil<SubmitResult>({
      timeoutMs,
      intervalMs: 2_000,
      check: async () => {
        await assertNoHumanIntervention(this.channel, 'submit', true)
        const raw = await this.channel.evaluate(`(() => {
  const text = document.body.innerText;
  const markers = ${JSON.stringify(markers)};
  const hit = markers.find(marker => text.includes(marker)) || null;
  const match = text.match(/BV[0-9A-Za-z]{10}/);
  return {
    marker: hit,
    bvid: match ? match[0] : null,
    formGone: !document.querySelector(${JSON.stringify(SUBMIT_BUTTON)}),
    url: location.href,
  };
})()`)
        const data = (raw ?? {}) as Record<string, unknown>
        const marker = typeof data['marker'] === 'string' ? data['marker'] : null
        const formGone = data['formGone'] === true
        if (marker === null && !formGone) return undefined
        return {
          ok: true,
          marker,
          bvid: typeof data['bvid'] === 'string' ? data['bvid'] : null,
          url: typeof data['url'] === 'string' ? data['url'] : '',
        }
      },
    })
    if (outcome.status === 'timeout') {
      throw submitUnconfirmedError()
    }
    return outcome.value
  }
}

export { UPLOAD_PAGE_URL, PARTITION_ITEMS }

function submitUnconfirmedError(): OpsdeckError {
  return new OpsdeckError('PUBLISH_UNCONFIRMED', '提交后没有等到结果。', 2, {
    failedStage: 'submit',
    mayHaveSiteSideEffect: true,
    hint: '提交请求可能已经发出。先到创作中心核对是否已生成作品，不要直接重投。',
  })
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function readNullableNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}
