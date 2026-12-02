#!/usr/bin/env node
/**
 * 投稿页文本字段冒烟：打开投稿页、塞一个视频、写标题与简介、写标签。
 *
 * 不点投递，因此不产生稿件。
 * 用法：pnpm exec tsx scripts/probe-upload-fields.ts <视频路径>
 */

import { ensureChrome } from '../src/console/chrome.js'
import { stageFileForBrowser } from '../src/console/staging.js'
import { closeTab, minimizeWindow, openTab } from '../src/console/tabs.js'
import { UploadPage } from '../src/page/upload-page.js'
import { SITE_HOME_URL } from '../src/page/site.js'
import { sleep } from '../src/util/poll.js'

const videoPath = process.argv[2]
if (!videoPath) {
  console.error('要给一个视频路径。')
  process.exit(2)
}

const handle = await ensureChrome('main', SITE_HOME_URL)
const tab = await openTab(handle.debugBase, 'about:blank')
try {
  const page = await UploadPage.open(tab.channel)
  const windowsVideo = stageFileForBrowser(videoPath)
  console.log(`staged: ${windowsVideo}`)
  await page.attachVideo(windowsVideo)
  const progress = await page.waitUploaded(1, {
    onSample: (sample) => process.stdout.write(`\r  上传 ${sample.seconds}s ${sample.percents.join(' ')}   `),
  })
  console.log(`\n上传完成：${progress.seconds}s`)

  await page.setTitle('丰饶之主 第1章 有声书测试')
  console.log('标题 ok')
  await page.setDescription('自动上传流程的功能测试。\n\n书名：丰饶之主\n章节：第 1 章')
  console.log('简介 ok')
  await page.setDeclaration('含AI生成内容')
  console.log('创作声明 ok')
  await page.setPartition('知识')
  console.log('分区 ok')
  await page.setTags(['有声书', '小说'])
  console.log('标签 ok')
  await page.setVisibility('self')
  console.log('可见范围 ok')
  const coverPath = process.argv[3]
  if (coverPath) {
    const coverUrl = await page.setCover(stageFileForBrowser(coverPath))
    console.log(`封面 ok：${coverUrl}`)
  }
  const scheduleAt = Math.floor(Date.now() / 1000) + 3600
  await page.setSchedule(scheduleAt)
  console.log(`定时 ok：${new Date(scheduleAt * 1000).toISOString()}`)

  const snapshot = await page.snapshot()
  console.log(JSON.stringify(snapshot, null, 2))
  await minimizeWindow(tab)
} finally {
  tab.channel.close()
  await closeTab(handle.debugBase, tab.targetId)
}

await sleep(100)
