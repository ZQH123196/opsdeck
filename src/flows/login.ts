/**
 * 登录。
 *
 * 登录态只有一个来源：专用 Chrome 的 profile。工具不导出 cookie，不写凭据文件。
 * 判据是导航接口返回 isLogin。cookie 出现只算「可能登录了」，还要问一次接口。
 * 读接口靠页面内 fetch，标签页始终停在真实页面，不导航到接口地址。
 */

import type { ChromeHandle } from '../console/chrome.js'
import { ensureChrome } from '../console/chrome.js'
import { minimizeWindow, openExistingPage, openTab, restoreWindow } from '../console/tabs.js'
import { loginRequiredError, OpsdeckError } from '../errors.js'
import { COOKIE_PROBE_URL, NAV_ENDPOINT, SESSION_COOKIE_NAMES, SITE_HOME_URL, SITE_LOGIN_URL } from '../page/site.js'
import { isBilibiliOrigin, readJsonInPage, readPageOrigin, waitForBilibiliPage } from '../read/read-json.js'
import { pollUntil, sleep } from '../util/poll.js'

export interface LoginState {
  loggedIn: boolean
  uname: string | null
  mid: number | null
  level: number | null
}

interface NavPayload {
  code: number
  message: string
  data: Record<string, unknown>
}

/** 页面必须在 B 站域名下，页面内 fetch 才带得上 cookie。 */
async function ensureSitePage(channel: Parameters<typeof readJsonInPage>[0]): Promise<void> {
  if (isBilibiliOrigin(await readPageOrigin(channel))) return
  await channel.navigate(SITE_HOME_URL)
  await waitForBilibiliPage(channel)
}

export async function readLoginState(channel: Parameters<typeof readJsonInPage>[0]): Promise<LoginState> {
  const payload = await readJsonInPage<NavPayload>(channel, NAV_ENDPOINT)
  const data = payload.data ?? {}
  return {
    loggedIn: data['isLogin'] === true,
    uname: typeof data['uname'] === 'string' ? data['uname'] : null,
    mid: typeof data['mid'] === 'number' ? data['mid'] : null,
    level: typeof data['level'] === 'number' ? data['level'] : null,
  }
}

/** 只看 cookie 是否出现。不导航：等人登录时页面必须留在登录页。 */
export async function hasLoginCookies(channel: Parameters<typeof readJsonInPage>[0]): Promise<boolean> {
  const cookies = await channel.cookies(COOKIE_PROBE_URL)
  const names = new Set(cookies.map((cookie) => cookie.name))
  return SESSION_COOKIE_NAMES.every((name) => names.has(name))
}

export interface LoginReport {
  loggedIn: boolean
  uname: string | null
  mid: number | null
  handle: ChromeHandle
}

/**
 * 只探一次登录态。不还原窗口，不等登录。
 * 用新标签页探测，探测完关掉：不把用户正在看的页面换成裸 JSON。
 */
export async function checkLogin(account: string): Promise<LoginReport> {
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, SITE_HOME_URL)
  try {
    await tab.channel.waitReady(30_000)
    await ensureSitePage(tab.channel)
    const state = await readLoginState(tab.channel)
    return { loggedIn: state.loggedIn, uname: state.uname, mid: state.mid, handle }
  } finally {
    await tab.close()
  }
}

export interface EnsureLoggedInOptions {
  timeoutMs?: number
  onLoginRequired?: (handle: ChromeHandle) => void
}

/**
 * 保证专用 Chrome 里已登录。没登录就把窗口还原，等人扫码。
 * 超时不算异常路径：它是需要人工，退 2。
 */
export async function ensureLoggedIn(account: string, options: EnsureLoggedInOptions = {}): Promise<LoginReport> {
  const { timeoutMs = 1_800_000, onLoginRequired } = options
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openExistingPage(handle.debugBase, SITE_HOME_URL)
  try {
    await ensureSitePage(tab.channel)
    let state = await readLoginState(tab.channel)
    if (!state.loggedIn) {
      await tab.channel.navigate(SITE_LOGIN_URL)
      await restoreWindow(tab)
      onLoginRequired?.(handle)
      state = await waitForLogin(tab.channel, tab, timeoutMs)
    }
    await tab.channel.navigate(SITE_HOME_URL)
    await minimizeWindow(tab)
    return { loggedIn: true, uname: state.uname, mid: state.mid, handle }
  } finally {
    await tab.close()
  }
}

async function waitForLogin(
  channel: Parameters<typeof readJsonInPage>[0],
  tab: Awaited<ReturnType<typeof openExistingPage>>,
  timeoutMs: number,
): Promise<LoginState> {
  let waited = false
  const outcome = await pollUntil({
    timeoutMs,
    intervalMs: 2_000,
    check: async () => {
      // 原逻辑每轮先等 2 秒再查 cookie；首轮由这里补上，后续轮由轮询间隔等待。
      if (!waited) {
        waited = true
        await sleep(2_000)
      }
      if (!(await hasLoginCookies(channel))) return undefined
      // cookie 出现不等于有效：等 1 秒再问接口。
      await sleep(1_000)
      const probe = await readLoginState(channel)
      if (probe.loggedIn) return probe
      await tab.channel.navigate(SITE_LOGIN_URL)
      return undefined
    },
  })
  if (outcome.status === 'matched') return outcome.value
  throw new OpsdeckError('LOGIN_TIMEOUT', '等待登录超时。人没有在窗口里完成扫码。', 2, {
    failedStage: 'login',
    mayHaveSiteSideEffect: false,
    hint: '重新运行 opsdeck login 并完成扫码；不要循环自动重试。',
  })
}

/** 写操作前的守卫：没登录就别继续，直接退 2。 */
export async function requireLogin(account: string): Promise<LoginReport> {
  const report = await checkLogin(account)
  if (!report.loggedIn) {
    throw loginRequiredError(`账号 ${account} 的专用 Chrome 没有登录态。先运行：opsdeck login --account ${account}`, {
      failedStage: 'login',
      mayHaveSiteSideEffect: false,
      hint: `先由人运行 opsdeck login --account ${account} 完成登录，再重新执行当前命令。`,
    })
  }
  return report
}
