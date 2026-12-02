/** 只读命令：video、comments、stats、wait。 */

import type { Command } from 'commander'

import { ensureChrome } from '../../console/chrome.js'
import { closeTab, openTab } from '../../console/tabs.js'
import { OpsdeckError } from '../../errors.js'
import { SITE_HOME_URL } from '../../page/site.js'
import { readAccountOn } from '../../read/account.js'
import { readArchives } from '../../read/archives.js'
import { readComments } from '../../read/comments.js'
import { probeVideo, readVideo } from '../../read/video.js'
import { formatCount, formatDuration, formatEpochSeconds } from '../../util/time.js'
import { DEFAULT_ACCOUNT, parseBvid, parseCount, type GlobalOptions } from '../options.js'
import { formatFields, formatTable, printJson, printLine } from '../output.js'
import { sleep } from '../../util/poll.js'

export function registerReadCommands(program: Command): void {
  program
    .command('video')
    .description('打印单个作品的详情。')
    .argument('<bvid>', '作品 BV 号')
    .action(async (bvid: string, _options: unknown, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      await withTab(account, async (channel) => {
        const video = await readVideo(channel, parseBvid(bvid))
        if (global.json) {
          printJson(video)
          return
        }
        printLine(
          formatFields([
            ['作品', video.bvid],
            ['标题', video.title],
            ['状态', String(video.state)],
            ['发布', formatEpochSeconds(video.pubdate)],
            ['时长', formatDuration(video.duration)],
            ['播放', formatCount(video.stat.view)],
            ['点赞', formatCount(video.stat.like)],
            ['投币', formatCount(video.stat.coin)],
            ['收藏', formatCount(video.stat.favorite)],
            ['评论', formatCount(video.stat.reply)],
            ['弹幕', formatCount(video.stat.danmaku)],
            ['分享', formatCount(video.stat.share)],
          ]),
        )
      })
    })

  program
    .command('comments')
    .description('列出作品评论。')
    .argument('<bvid>', '作品 BV 号')
    .option('--limit <条数>', '条数', '20')
    .action(async (bvid: string, options: { limit: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const limit = parseCount(options.limit, '--limit')
      await withTab(account, async (channel) => {
        parseBvid(bvid)
        const rows = await readComments(channel, bvid, limit)
        if (global.json) {
          printJson(rows)
          return
        }
        if (rows.length === 0) {
          printLine('没有评论。')
          return
        }
        printLine(
          formatTable(
            ['用户', '赞', '时间', '正文', '回复数'],
            rows.map((row) => [
              row.user,
              String(row.like),
              formatEpochSeconds(row.ctime),
              row.message.replaceAll('\n', ' ').slice(0, 40),
              String(row.child),
            ]),
          ),
        )
      })
    })

  program
    .command('stats')
    .description('打印账号统计与最近作品。')
    .option('--recent <条数>', '最近作品数', '10')
    .action(async (options: { recent: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const recent = parseCount(options.recent, '--recent')
      await withTab(account, async (channel) => {
        const summary = await readAccountOn(channel, account)
        const archives = (await readArchives(channel)).slice(0, recent)
        if (global.json) {
          printJson({ account: summary, archives })
          return
        }
        printLine(
          formatFields([
            ['UID', String(summary.uid)],
            ['昵称', summary.name],
            ['粉丝', formatCount(summary.follower)],
            ['关注', formatCount(summary.following)],
            ['硬币', formatCount(summary.coins)],
          ]),
        )
        if (archives.length > 0) {
          printLine('')
          printLine(
            formatTable(
              ['作品', '标题', '状态', '定时'],
              archives.map((row) => [
                row.bvid ?? '-',
                row.title.slice(0, 24),
                row.stateDesc,
                formatEpochSeconds(row.scheduleTime),
              ]),
            ),
          )
        }
      })
    })

  program
    .command('wait')
    .description('轮询到作品可访问为止，然后打印状态。')
    .argument('<bvid>', '作品 BV 号')
    .option('--timeout <秒>', '最长等待秒数', '600')
    .option('--interval <秒>', '轮询间隔秒数', '15')
    .action(async (bvid: string, options: { timeout: string; interval: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const timeoutMs = parseCount(options.timeout, '--timeout') * 1_000
      const intervalMs = parseCount(options.interval, '--interval') * 1_000
      await withTab(account, async (channel) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          const probe = await probeVideo(channel, bvid)
          if (probe.ok && probe.detail !== null) {
            if (global.json) {
              printJson(probe.detail)
              return
            }
            printLine(`可访问：${probe.detail.title}，播放 ${formatCount(probe.detail.stat.view)}`)
            return
          }
          if (global.json !== true) {
            printLine(`尚未可访问：code=${probe.code}，${intervalMs / 1_000} 秒后再试`)
          }
          await sleep(intervalMs)
        }
        throw new OpsdeckError('HUMAN_REQUIRED', '等待超时，仍需人工查看。', 2)
      })
    })
}

async function withTab(account: string, work: (channel: Awaited<ReturnType<typeof openTab>>['channel']) => Promise<void>): Promise<void> {
  const handle = await ensureChrome(account, SITE_HOME_URL)
  const tab = await openTab(handle.debugBase, SITE_HOME_URL)
  try {
    await tab.channel.waitReady(30_000)
    await work(tab.channel)
  } finally {
    tab.channel.close()
    await closeTab(handle.debugBase, tab.targetId)
  }
}
