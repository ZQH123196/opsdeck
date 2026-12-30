/**
 * 视频页评论区。
 *
 * 评论区是 Web Components，内容都在 shadow DOM 里：
 * document.querySelector 看不见，必须逐层进 shadowRoot。
 *
 * 三个动作各有一条硬约束：
 * 1. 发评论：成功判据是站点自己的 reply/add 应答 code 0，列表不会就地刷新。
 * 2. 置顶：菜单项是隐藏的，直接点可以，因为处理函数自己绑定在节点上。
 * 3. 删除：必须先把鼠标移到操作条上，「更多」按钮才从零尺寸变成可点。
 */

import type { ConsoleChannel, PagePoint, ResponseWaiter } from '../console/ports.js'
import { OpsdeckError } from '../errors.js'
import { pollUntil, sleep } from '../util/poll.js'
import { assertNoHumanIntervention } from './human-intervention.js'

const VIDEO_URL = 'https://www.bilibili.com/video/'

/**
 * 解析 reply/add 的应答体。
 *
 * 读不懂就是读不懂：返回空对象，由调用方的 code 判据把它判成「站点没发成功」。
 * 不抛错：抛错会让「应答体是空串」与「JSON 坏了」两种情况混成同一条报错。
 */
function parseReplyAnswer(text: string): Record<string, unknown> {
  try {
    const payload = JSON.parse(text) as unknown
    return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * 评论区脚本共用的前导：递归遍历 shadow DOM 的收集器、按标签找节点、
 * 取卡片正文、按片段找卡片、取节点中心坐标。
 *
 * 深度上限、遍历顺序与跳过标签与改写前逐字一致。
 */
const SHADOW_DOM_RUNTIME = `
  const skip = new Set(['STYLE', 'SCRIPT', 'LINK', 'TEMPLATE']);
  const collect = (root, depth, out) => {
    if (!root || depth > 8) return out;
    for (const el of root.querySelectorAll('*')) {
      out.push(el);
      if (el.shadowRoot) collect(el.shadowRoot, depth + 1, out);
    }
    return out;
  };
  const findTag = (tag, root, depth) => {
    if (!root || depth > 6) return null;
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName.toLowerCase() === tag) return el;
      if (el.shadowRoot) {
        const hit = findTag(tag, el.shadowRoot, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  const normalizeText = (value) => (value || '').replace(/\\s+/g, ' ').trim();
  const textOfThread = (thread) => normalizeText(collect(thread.shadowRoot || thread, 0, [])
    .filter(el => !skip.has(el.tagName) && el.children.length === 0)
    .map(el => (el.textContent || '').trim()).filter(Boolean).join(' '));
  const positiveInt = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  };
  const rpidOf = (thread) => {
    const direct = positiveInt(thread.getAttribute && (thread.getAttribute('data-rpid') || thread.getAttribute('rpid')));
    if (direct !== null) return direct;
    const data = thread.data || thread.__data || thread.comment || thread.reply || null;
    if (data && typeof data === 'object') {
      const fromData = positiveInt(data.rpid);
      if (fromData !== null) return fromData;
    }
    for (const el of collect(thread.shadowRoot || thread, 0, [])) {
      const attr = positiveInt(el.getAttribute && (el.getAttribute('data-rpid') || el.getAttribute('rpid')));
      if (attr !== null) return attr;
      const id = el.id || '';
      const match = /^(?:reply|rpid)-?([0-9]+)$/.exec(id);
      if (match) {
        const fromId = positiveInt(match[1]);
        if (fromId !== null) return fromId;
      }
    }
    return null;
  };
  const comments = document.querySelector('bili-comments');
  const findThread = (target) => {
    if (!comments || !comments.shadowRoot) return null;
    const threads = [...comments.shadowRoot.querySelectorAll('bili-comment-thread-renderer')];
    const rpid = target && typeof target === 'object' ? positiveInt(target.rpid) : null;
    if (rpid !== null) {
      const withRpid = threads.filter(item => rpidOf(item) !== null);
      if (withRpid.length > 0) {
        const hits = withRpid.filter(item => rpidOf(item) === rpid);
        return hits.length === 1 ? hits[0] : null;
      }
    }
    const text = typeof target === 'string'
      ? target
      : (target && typeof target === 'object' ? String(target.text || '') : '');
    if (!text) return null;
    const exact = threads.filter(item => textOfThread(item) === text);
    if (exact.length === 1) return exact[0];
    const hits = threads.filter(item => textOfThread(item).includes(text));
    return hits.length === 1 ? hits[0] : null;
  };
  const centerOf = (el) => {
    const rect = el.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  };
`

const JS_READY = `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return false;
  const box = findTag('bili-comment-rich-textarea', comments.shadowRoot, 0);
  return Boolean(box && box.shadowRoot && box.shadowRoot.querySelector('[contenteditable="true"]'));
})()`

const JS_COUNT = `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return null;
  const header = findTag('bili-comments-header-renderer', comments.shadowRoot, 0);
  if (!header || !header.shadowRoot) return null;
  const match = (header.shadowRoot.textContent || '').match(/评论\\s*(\\d+)/);
  return match ? Number(match[1]) : null;
})()`

const JS_LIST_TEXTS = `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return [];
  const threads = [...comments.shadowRoot.querySelectorAll('bili-comment-thread-renderer')];
  return threads.map(thread => {
    const parts = [];
    const walk = (root, depth) => {
      if (!root || depth > 6) return;
      for (const el of root.querySelectorAll('*')) {
        if (!skip.has(el.tagName) && el.children.length === 0) {
          const text = (el.textContent || '').trim();
          if (text) parts.push(text);
        }
        if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
      }
    };
    walk(thread.shadowRoot || thread, 0);
    return parts.join(' ').replace(/\\s+/g, ' ').trim().slice(0, 240);
  });
})()`

const JS_LIST_ENTRIES = `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return [];
  const threads = [...comments.shadowRoot.querySelectorAll('bili-comment-thread-renderer')];
  return threads.map(thread => ({ rpid: rpidOf(thread), text: textOfThread(thread) }));
})()`

const JS_ELEMENT_AT = (x: number, y: number): string => `(() => {
  const deepAt = (px, py) => {
    let el = document.elementFromPoint(px, py);
    let guard = 0;
    while (el && el.shadowRoot && guard < 10) {
      const inner = el.shadowRoot.elementFromPoint(px, py);
      if (!inner || inner === el) break;
      el = inner;
      guard += 1;
    }
    return el;
  };
  const el = deepAt(${x}, ${y});
  if (!el) return null;
  return { tag: el.tagName.toLowerCase(), text: (el.innerText || el.textContent || '').trim().slice(0, 8) };
})()`

const JS_FIND_VISIBLE_LEAF = (label: string): string => `(() => {${SHADOW_DOM_RUNTIME}
  const target = ${JSON.stringify(label)};
  for (const el of collect(document, 0, [])) {
    if (skip.has(el.tagName) || el.children.length > 0) continue;
    if ((el.textContent || '').trim() !== target) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    return centerOf(el);
  }
  return null;
})()`

export interface PostedComment {
  ok: boolean
  text: string
  rpid: number | null
  toast: string | null
  needCaptcha: boolean
}

/** 评论区列表的一条：rpid 与卡片文本。读不到 rpid 时为 null。 */
export interface CommentEntry {
  rpid: number | null
  text: string
}

/** 定位目标评论：优先按 rpid，其次按完整/唯一文本。 */
export interface CommentTarget {
  rpid: number | null
  text: string
}

export type CommentTargetInput = string | CommentTarget

function normalizeTarget(target: CommentTargetInput): CommentTarget {
  return typeof target === 'string' ? { rpid: null, text: target } : target
}

/** 兼容导出：坐标形状统一用端口层的 `PagePoint`。 */
export type CommentPoint = PagePoint

function firstLine(text: string): string {
  return text.split('\n')[0] ?? ''
}

/**
 * 比较输入框里的文本与期望文本。
 * 编辑器会改写排版：换行变成段落、段落间插零宽字符。比对时把这些全部去掉。
 */
export function editorTextMatches(actual: string, expected: string): boolean {
  const wanted = normalizeEditorText(expected)
  const got = normalizeEditorText(actual)
  return wanted !== '' && got.includes(wanted)
}

/** 去掉空白与零宽字符。 */
export function normalizeEditorText(value: string): string {
  return value.replace(/[\s\u200b\u200c\u200d\ufeff]+/g, '')
}

/** 用第一行做短匹配片段。多行文本不能拿前 12 字当片段：会带上换行。 */
export function firstLineOf(text: string): string {
  return firstLine(text)
}

/** 把页面脚本交回的坐标对象解析成端口坐标。不是两个数字就返回 null。 */
export function parsePoint(result: unknown): CommentPoint | null {
  if (result === null || typeof result !== 'object') return null
  const { x, y } = result as { x?: unknown; y?: unknown }
  if (typeof x !== 'number' || typeof y !== 'number') return null
  return { x, y }
}

/** 找指定卡片里某个动作写的脚本（置顶菜单项等）。 */
function threadActionScript(target: CommentTarget, label: string): string {
  return `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return { error: 'no-comments' };
  const threads = [...comments.shadowRoot.querySelectorAll('bili-comment-thread-renderer')];
  const thread = findThread(${JSON.stringify(target)});
  if (!thread) return { error: 'no-thread', have: threads.length };
  const nodes = collect(thread.shadowRoot || thread, 0, []);
  const actionNode = nodes.find(el => !skip.has(el.tagName)
    && el.children.length === 0
    && (el.textContent || '').trim() === ${JSON.stringify(label)});
  if (!actionNode) return { error: 'no-action', have: textOfThread(thread).slice(0, 200) };
  actionNode.click();
  return { ok: true, tag: actionNode.tagName.toLowerCase() };
})()`
}

/** 找卡片里操作条上的坐标。button = reply 取第一个可见按钮，more 取最后一个可见按钮。 */
function actionBarPointScript(target: CommentTarget, button: 'reply' | 'more'): string {
  return `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return { error: 'no-comments' };
  const thread = findThread(${JSON.stringify(target)});
  if (!thread) return { error: 'no-thread' };
  const bars = collect(thread.shadowRoot || thread, 0, [])
    .filter(el => el.tagName.toLowerCase() === 'bili-comment-action-buttons-renderer');
  if (!bars.length) return { error: 'no-bar' };
  const barRoot = bars[0].shadowRoot;
  if (!barRoot) return { error: 'no-bar-root' };
  const visible = [...barRoot.querySelectorAll('button')]
    .filter(el => el.getBoundingClientRect().width > 0);
  const wanted = ${JSON.stringify(button)};
  const target = wanted === 'more'
    ? visible[visible.length - 1]
    : visible.find(el => (el.innerText || '').trim() === '回复');
  if (!target) return { error: 'no-button' };
  target.scrollIntoView({ block: 'center' });
  return centerOf(target);
})()`
}

/** 操作条本体的位置。悬停这里才会让「更多」按钮出现。 */
function actionBarAnchorScript(target: CommentTarget): string {
  return `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return { error: 'no-comments' };
  const thread = findThread(${JSON.stringify(target)});
  if (!thread) return { error: 'no-thread' };
  const bars = collect(thread.shadowRoot || thread, 0, [])
    .filter(el => el.tagName.toLowerCase() === 'bili-comment-action-buttons-renderer');
  if (!bars.length) return { error: 'no-bar' };
  bars[0].scrollIntoView({ block: 'center' });
  return centerOf(bars[0]);
})()`
}

/** 卡片里可见的 contenteditable 节点。回复输入框就用它。 */
function threadEditablesScript(target: CommentTarget, mode: 'point' | 'text'): string {
  return `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return ${mode === 'point' ? "{ error: 'no-comments' }" : "''"};
  const thread = findThread(${JSON.stringify(target)});
  if (!thread) return ${mode === 'point' ? "{ error: 'no-thread' }" : "''"};
  const editables = collect(thread.shadowRoot || thread, 0, [])
    .filter(el => el.getAttribute && el.getAttribute('contenteditable') === 'true')
    .filter(el => el.getBoundingClientRect().height > 0);
  const editor = editables[editables.length - 1];
  ${
    mode === 'point'
      ? `if (!editor) return { error: 'no-editor' };
  editor.scrollIntoView({ block: 'center' });
  const rect = editor.getBoundingClientRect();
  return { x: rect.x + 20, y: rect.y + rect.height / 2 };`
      : `return editor ? (editor.innerText || '') : '';`
  }
})()`
}

/** 卡片里可见的提交按钮坐标。 */
function replySubmitScript(target: CommentTarget): string {
  return `(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return { error: 'no-comments' };
  const thread = findThread(${JSON.stringify(target)});
  if (!thread) return { error: 'no-thread' };
  const buttons = collect(thread.shadowRoot || thread, 0, [])
    .filter(el => el.tagName.toLowerCase() === 'button')
    .filter(el => (el.innerText || '').trim() === '发布' && el.getBoundingClientRect().width > 0);
  const button = buttons[buttons.length - 1];
  if (!button) return { error: 'no-submit' };
  button.scrollIntoView({ block: 'center' });
  return centerOf(button);
})()`
}

export class CommentBox {
  readonly channel: ConsoleChannel
  bvid: string | null = null

  constructor(channel: ConsoleChannel) {
    this.channel = channel
  }

  /** 打开作品页并等到评论区可写。 */
  async open(bvid: string, timeoutMs = 45_000): Promise<void> {
    this.bvid = bvid
    await this.channel.navigate(`${VIDEO_URL}${bvid}`, timeoutMs)
    const outcome = await pollUntil({
      timeoutMs,
      intervalMs: 1_000,
      check: async () => {
        await assertNoHumanIntervention(this.channel, 'comment-open', false)
        return (await this.channel.evaluate(JS_READY)) === true ? true : undefined
      },
    })
    if (outcome.status === 'timeout') {
      throw new OpsdeckError('PAGE_NOT_READY', '评论区没有加载出来。')
    }
    await sleep(1_000)
  }

  /** 评论区标题上的条数。读不到给 null。 */
  async count(): Promise<number | null> {
    const value = await this.channel.evaluate(JS_COUNT)
    return typeof value === 'number' ? value : null
  }

  /** 把评论区滚进视口。列表懒渲染，不滚动读不到正文。 */
  async scrollToList(): Promise<void> {
    await this.channel.evaluate(`(() => {
  const comments = document.querySelector('bili-comments');
  if (!comments) return false;
  comments.scrollIntoView({ block: 'start' });
  return true;
})()`)
    await sleep(1_200)
  }

  /** 读列表里每条评论的正文片段，一条一串。 */
  async listTexts(limit = 12): Promise<string[]> {
    const rows = await this.channel.evaluate(JS_LIST_TEXTS)
    if (!Array.isArray(rows)) return []
    return rows.filter((row): row is string => typeof row === 'string').slice(0, limit)
  }

  /** 读全部评论正文，不截断。核对删除、置顶这类判据要用它。 */
  async allTexts(): Promise<string[]> {
    return await this.listTexts(Number.POSITIVE_INFINITY)
  }

  /** 读全量评论列表（rpid 与完整卡片文本），不截断。匹配目标与候选必须用它。 */
  async listEntries(limit = Number.POSITIVE_INFINITY): Promise<CommentEntry[]> {
    const rows = await this.channel.evaluate(JS_LIST_ENTRIES)
    if (!Array.isArray(rows)) return []
    const entries: CommentEntry[] = []
    for (const row of rows) {
      if (typeof row === 'string') {
        entries.push({ rpid: null, text: row })
        continue
      }
      if (row === null || typeof row !== 'object') continue
      const data = row as { rpid?: unknown; text?: unknown }
      const rpid =
        typeof data.rpid === 'number' && Number.isInteger(data.rpid) && data.rpid > 0 ? data.rpid : null
      const text = typeof data.text === 'string' ? data.text : ''
      if (text === '') continue
      entries.push({ rpid, text })
      if (entries.length >= limit) break
    }
    return entries
  }

  /** 按 rpid 或唯一文本挑出列表里对应的条目。命中多条或零条都不猜。 */
  private matchEntry(entries: CommentEntry[], target: CommentTarget): CommentEntry | null {
    if (target.rpid !== null) {
      const withRpid = entries.filter((entry) => entry.rpid !== null)
      if (withRpid.length > 0) {
        const hits = entries.filter((entry) => entry.rpid === target.rpid)
        return hits.length === 1 ? (hits[0] ?? null) : null
      }
    }
    if (target.text === '') return null
    const exact = entries.filter((entry) => entry.text === target.text)
    if (exact.length === 1) return exact[0] ?? null
    const hits = entries.filter((entry) => entry.text.includes(target.text))
    return hits.length === 1 ? (hits[0] ?? null) : null
  }

  /** 焦点目标：顶层编辑器，或指定评论下的回复编辑器。 */
  private async hit(action: 'focus' | 'submit'): Promise<Record<string, unknown>> {
    const result = await this.channel.evaluate(`(() => {${SHADOW_DOM_RUNTIME}
  if (!comments || !comments.shadowRoot) return { error: 'no-comments' };
  const area = findTag('bili-comment-rich-textarea', comments.shadowRoot, 0);
  const editable = area && area.shadowRoot ? area.shadowRoot.querySelector('[contenteditable="true"]') : null;
  if (!editable) return { error: 'no-editor' };
  if (${JSON.stringify(action)} === 'submit') {
    const button = collect(comments.shadowRoot, 0, [])
      .filter(el => el.tagName.toLowerCase() === 'button')
      .find(el => (el.innerText || '').trim() === '发布');
    if (!button) return { error: 'no-submit' };
    button.scrollIntoView({ block: 'center' });
    const rect = button.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, disabled: button.disabled === true };
  }
  editable.scrollIntoView({ block: 'center' });
  const rect = editable.getBoundingClientRect();
  return { x: rect.x + 20, y: rect.y + rect.height / 2, typed: editable.innerText || '' };
})()`)
    return (result ?? {}) as Record<string, unknown>
  }

  /** 坐标上真正的元素。穿透 shadow DOM。 */
  async elementAt(x: number, y: number): Promise<{ tag: string; text: string } | null> {
    const result = await this.channel.evaluate(JS_ELEMENT_AT(x, y))
    if (result === null || typeof result !== 'object') return null
    const { tag, text } = result as { tag?: unknown; text?: unknown }
    return { tag: typeof tag === 'string' ? tag : '', text: typeof text === 'string' ? text : '' }
  }

  async clickPoint(point: CommentPoint): Promise<void> {
    await this.channel.clickPoint(point)
  }

  async hover(point: CommentPoint): Promise<void> {
    await this.channel.hoverPoint(point)
    await sleep(900)
  }

  /**
   * 发一条顶层评论。
   * 成功判据是站点自己的 reply/add 应答，不用列表：列表不会就地刷新。
   */
  async post(text: string): Promise<PostedComment> {
    if (text.trim() === '') {
      throw new OpsdeckError('COMMENT_POST_FAILED', '评论内容不能为空。')
    }
    const focus = await this.hit('focus')
    if (focus['error'] !== undefined) {
      throw new OpsdeckError('PAGE_NOT_READY', `找不到评论输入框：${String(focus['error'])}`)
    }
    await this.focusAndType({ x: Number(focus['x']), y: Number(focus['y']) }, text, async () => {
      const typed = String((await this.hit('focus'))['typed'] ?? '')
      return typed
    }, 'COMMENT_POST_FAILED', '评论')

    let answer: Record<string, unknown> | null = null
    let lastError: string = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const target = await this.hit('submit')
      if (target['error'] !== undefined) {
        throw new OpsdeckError('COMMENT_POST_FAILED', `点不到「发布」：${String(target['error'])}`)
      }
      if (target['disabled'] === true) {
        throw new OpsdeckError('COMMENT_POST_FAILED', '「发布」按钮是禁用状态，站点没认这段文字。')
      }
      const point = { x: Number(target['x']), y: Number(target['y']) }
      const landed = await this.elementAt(point.x, point.y)
      if (landed === null || landed.text !== '发布') {
        await sleep(1_000)
        continue
      }
      // 判据：应答等待必须在点击之前登记。点完再等会漏掉已经发生的应答。
      const waiter = this.registerReplyAnswer(12_000)
      await this.clickPoint(point)
      try {
        answer = await waiter.answer.then((capture) => parseReplyAnswer(capture.text))
        break
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        await sleep(1_500)
      }
    }
    if (answer === null) {
      throw new OpsdeckError('COMMENT_POST_FAILED', `点了「发布」但没有发评论请求：${lastError}`)
    }
    const code = answer['code']
    if (code !== 0) {
      throw new OpsdeckError(
        'COMMENT_POST_FAILED',
        `站点拒绝评论：code=${String(code)} message=${String(answer['message'])}`,
      )
    }
    return this.toPostedComment(answer, text)
  }

  /**
   * 输入文本并校验输入框已落字。发顶层评论与回复共用这一段顺序。
   * 输入框不存在或不匹配各自按调用方给的错误码抛出。
   */
  private async focusAndType(
    point: CommentPoint,
    text: string,
    readTyped: () => Promise<string>,
    errorCode: 'COMMENT_POST_FAILED' | 'REPLY_POST_FAILED',
    subject: string,
  ): Promise<void> {
    await this.clickPoint(point)
    await sleep(600)
    await this.typeMultiline(text)
    await sleep(800)
    const typed = await readTyped()
    if (!editorTextMatches(typed, text)) {
      throw new OpsdeckError(errorCode, `${subject}没写进输入框：${JSON.stringify(typed.slice(0, 60))}`)
    }
  }

  /** 应答里的字段抽成统一形状。风控要验证码时不算成功。 */
  private toPostedComment(answer: Record<string, unknown>, text: string): PostedComment {
    const data = (answer['data'] ?? {}) as Record<string, unknown>
    if (data['need_captcha'] === true) {
      throw new OpsdeckError('HUMAN_REQUIRED', '站点要求验证码，评论没有真正发出。需要人工在浏览器里处理。', 2, {
        failedStage: 'comment-post',
        mayHaveSiteSideEffect: false,
        hint: '由人在专用 Chrome 完成验证码后再决定是否重试；不要自动循环重试。',
      })
    }
    return {
      ok: true,
      text,
      rpid: typeof data['rpid'] === 'number' ? data['rpid'] : null,
      toast: typeof data['success_toast'] === 'string' ? data['success_toast'] : null,
      needCaptcha: false,
    }
  }

  /**
   * 逐行写文本。
   * 编辑器不认 insertText 里的换行符：整段塞进去只会落第一行。
   * 换行要按 Shift+Enter，无修饰的 Enter 可能直接提交。
   */
  private async typeMultiline(text: string): Promise<void> {
    const lines = text.split('\n')
    for (const [index, line] of lines.entries()) {
      if (index > 0) {
        await this.channel.pressKey('Enter', 'Enter', 13, 8)
        await sleep(150)
      }
      if (line !== '') {
        await this.channel.insertText(line)
      }
    }
  }

  /**
   * 登记一个 reply/add 的应答等待。请求是页面自己发的，我们只读结果。
   *
   * 判据：调用方必须在触发动作之前登记，动作之后再登记会漏掉应答。
   */
  registerReplyAnswer(timeoutMs: number): ResponseWaiter {
    return this.channel.captureResponse(
      (url) => url.includes('reply/add'),
      timeoutMs,
    )
  }

  /** 在指定评论的卡片里点一个动作。动作名如「设为置顶」。 */
  private async threadAction(target: CommentTarget, label: string): Promise<Record<string, unknown>> {
    const result = await this.channel.evaluate(threadActionScript(target, label))
    return (result ?? {}) as Record<string, unknown>
  }

  /** 这条评论现在是不是置顶。列表里出现「取消置顶」动作就是已置顶。 */
  async isPinned(targetInput: CommentTargetInput): Promise<boolean> {
    const target = normalizeTarget(targetInput)
    const entries = await this.listEntries()
    let matched: CommentEntry[]
    const withRpid = entries.filter((entry) => entry.rpid !== null)
    if (target.rpid !== null && withRpid.length > 0) {
      matched = entries.filter((entry) => entry.rpid === target.rpid)
    } else if (target.text === '') {
      matched = []
    } else {
      const exact = entries.filter((entry) => entry.text === target.text)
      matched = exact.length > 0 ? exact : entries.filter((entry) => entry.text.includes(target.text))
    }
    if (matched.length !== 1) return false
    return matched[0]?.text.includes('取消置顶') === true
  }

  /**
   * 把指定评论设为置顶。
   * 已置顶时直接返回：置顶是幂等操作，重复调用不该报错。
   */
  async pin(targetInput: CommentTargetInput): Promise<void> {
    if (this.bvid === null) {
      throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', '没有记录作品 BV 号。')
    }
    const target = normalizeTarget(targetInput)
    if (await this.isPinned(target)) return
    const result = await this.threadAction(target, '设为置顶')
    if (result['ok'] !== true) {
      throw new OpsdeckError('HUMAN_REQUIRED', `置顶动作找不到：${JSON.stringify(result)}`, 2)
    }
    await sleep(2_000)
    // 确认弹窗不一定出现：有的账号直接置顶。以回读为准，弹窗只当可选步骤。
    if (await this.confirmDialog()) {
      await sleep(2_000)
    }
    await this.open(this.bvid)
    await this.scrollToList()
    if (!(await this.isPinned(target))) {
      throw new OpsdeckError('HUMAN_REQUIRED', `置顶没有生效：列表里没有「取消置顶」标记。`, 2)
    }
  }

  /**
   * 删除指定评论。
   * 「更多」平时是零尺寸，必须先把鼠标移到操作条上它才可点。
   */
  async delete(targetInput: CommentTargetInput): Promise<{ deleted: string; count: number | null }> {
    if (this.bvid === null) {
      throw new OpsdeckError('COMMENT_DELETE_FAILED', '没有记录作品 BV 号。')
    }
    const target = normalizeTarget(targetInput)
    const anchor = await this.actionBarAnchor(target)
    if (anchor === null) {
      throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', '找不到这条评论的操作条。')
    }
    await this.hover(anchor)
    const more = await this.actionBarPoint(target, 'more')
    if (more === null) {
      throw new OpsdeckError('COMMENT_DELETE_FAILED', '悬停后没有出现「更多」按钮。')
    }
    await this.clickPoint(more)
    await sleep(1_200)
    const item = await this.findVisibleLeaf('删除')
    if (item === null) {
      throw new OpsdeckError('COMMENT_DELETE_FAILED', '评论菜单里没有可点的「删除」。')
    }
    await this.clickPoint(item)
    await sleep(1_500)
    if (!(await this.confirmDialog())) {
      throw new OpsdeckError('COMMENT_DELETE_FAILED', '删除确认弹窗里点不到确认按钮。')
    }
    await sleep(2_000)

    await this.open(this.bvid)
    await this.scrollToList()
    await sleep(1_500)
    // 列表不设条数上限：目标评论可能排在很后面，截断列表会让失败变成成功。
    const remaining = await this.listEntries()
    const stillThere = this.matchEntry(remaining, target) !== null
    if (stillThere) {
      throw new OpsdeckError('COMMENT_DELETE_FAILED', '删除后评论还在列表里。')
    }
    return { deleted: target.text, count: await this.count() }
  }

  /** 操作条本体的位置。悬停这里才会让「更多」按钮出现。 */
  async actionBarAnchor(targetInput: CommentTargetInput): Promise<CommentPoint | null> {
    const result = await this.channel.evaluate(actionBarAnchorScript(normalizeTarget(targetInput)))
    return parsePoint(result)
  }

  /**
   * 定位某条评论操作条上的坐标。
   * button = reply 取第一个可见按钮，more 取最后一个可见按钮。
   */
  async actionBarPoint(targetInput: CommentTargetInput, button: 'reply' | 'more'): Promise<CommentPoint | null> {
    const result = await this.channel.evaluate(actionBarPointScript(normalizeTarget(targetInput), button))
    return parsePoint(result)
  }

  /** 找页面上可见且文本等于 label 的叶子节点。 */
  async findVisibleLeaf(label: string): Promise<CommentPoint | null> {
    const result = await this.channel.evaluate(JS_FIND_VISIBLE_LEAF(label))
    return parsePoint(result)
  }

  /** 点确认弹窗里的按钮。文案优先「确定」，其次「确认」。 */
  async confirmDialog(): Promise<boolean> {
    for (const label of ['确定', '确认', '删除']) {
      const point = await this.findVisibleLeaf(label)
      if (point === null) continue
      await this.clickPoint(point)
      return true
    }
    return false
  }

  /**
   * 在指定评论下回复。
   * 回复编辑器与顶层编辑器不是同一个控件：点开「回复」之后才会出现，
   * 而且挂在被回复评论所在的卡片里。
   */
  async reply(targetInput: CommentTargetInput, text: string): Promise<PostedComment> {
    if (text.trim() === '') {
      throw new OpsdeckError('REPLY_POST_FAILED', '回复内容不能为空。')
    }
    const target = normalizeTarget(targetInput)
    const anchor = await this.actionBarAnchor(target)
    if (anchor === null) {
      throw new OpsdeckError('COMMENT_TARGET_NOT_FOUND', '找不到这条评论的操作条。')
    }
    await this.hover(anchor)
    const entry = await this.actionBarPoint(target, 'reply')
    if (entry === null) {
      throw new OpsdeckError('REPLY_POST_FAILED', '找不到「回复」按钮。')
    }
    await this.clickPoint(entry)
    await sleep(1_500)

    const editor = await this.replyEditorPoint(target)
    if (editor === null) {
      throw new OpsdeckError('REPLY_POST_FAILED', '点开「回复」之后没有出现回复输入框。')
    }
    await this.focusAndType(editor, text, async () => await this.replyTypedText(target), 'REPLY_POST_FAILED', '回复')

    const submit = await this.replySubmitPoint(target)
    if (submit === null) {
      throw new OpsdeckError('REPLY_POST_FAILED', '回复区域里找不到「发布」按钮。')
    }
    // 判据：应答等待必须在点击之前登记。
    const waiter = this.registerReplyAnswer(20_000)
    await this.clickPoint(submit)
    const answer = parseReplyAnswer((await waiter.answer).text)
    const code = answer['code']
    if (code !== 0) {
      throw new OpsdeckError(
        'REPLY_POST_FAILED',
        `站点拒绝回复：code=${String(code)} message=${String(answer['message'])}`,
      )
    }
    return this.toPostedComment(answer, text)
  }

  /** 回复输入框的位置。只认被回复评论所在卡片里的可见 contenteditable。 */
  async replyEditorPoint(targetInput: CommentTargetInput): Promise<CommentPoint | null> {
    const result = await this.channel.evaluate(threadEditablesScript(normalizeTarget(targetInput), 'point'))
    return parsePoint(result)
  }

  /** 回复输入框里已经写进去的文字。 */
  async replyTypedText(targetInput: CommentTargetInput): Promise<string> {
    const result = await this.channel.evaluate(threadEditablesScript(normalizeTarget(targetInput), 'text'))
    return typeof result === 'string' ? result : ''
  }

  /** 回复区域的「发布」按钮位置。 */
  async replySubmitPoint(targetInput: CommentTargetInput): Promise<CommentPoint | null> {
    const result = await this.channel.evaluate(replySubmitScript(normalizeTarget(targetInput)))
    return parsePoint(result)
  }
}
