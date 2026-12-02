#!/usr/bin/env node
/**
 * 会话层冒烟：启动专用 Chrome、开标签页、读页面标题、关标签页。
 *
 * 用法：pnpm exec tsx scripts/probe-console.ts [account]
 * 不改站点数据，不写运行记录。
 */

import { sleep } from '../src/console/cdp-channel.js'
import { ensureChrome } from '../src/console/chrome.js'
import { closeTab, minimizeWindow, openTab } from '../src/console/tabs.js'
import { SITE_HOME_URL } from '../src/page/site.js'

const account = process.argv[2] ?? 'main'

const handle = await ensureChrome(account, SITE_HOME_URL)
console.log(`chrome ok: port=${handle.port} profile=${handle.profileDir} launched=${handle.launched}`)

const tab = await openTab(handle.debugBase, SITE_HOME_URL)
try {
  await tab.channel.waitReady(30_000)
  await sleep(1_000)
  const title = await tab.channel.evaluate('document.title')
  const ready = await tab.channel.evaluate('document.readyState')
  console.log(`tab ok: title=${JSON.stringify(title)} ready=${String(ready)}`)
  await minimizeWindow(tab)
  console.log('window minimized')
} finally {
  tab.channel.close()
  await closeTab(handle.debugBase, tab.targetId)
}

// 让未关闭的连接有机会收尾，避免进程被挂住。
await sleep(100)
