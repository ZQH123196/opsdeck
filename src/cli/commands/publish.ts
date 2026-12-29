/** 写操作命令：upload。 */

import type { Command } from 'commander'

import { DEFAULT_ACCOUNT, type GlobalOptions } from '../options.js'
import { formatFields, printJson, printLine } from '../output.js'
import { loadPublishConfig } from '../../config/publish-config.js'
import { assertPublishPreflight } from '../../flows/preflight.js'
import { assertSubmissionNotDuplicate } from '../../state/ledger.js'
import { sha256File } from '../../state/control-file.js'
import { OpsdeckError } from '../../errors.js'
import { VISIBILITY_LABELS } from '../../page/selectors.js'
import { runPublish, summarizePublishConfig } from '../../flows/publish.js'
import { formatCount, formatEpochSeconds } from '../../util/time.js'

export function registerPublishCommands(program: Command): void {
  program
    .command('upload')
    .description('按投稿配置走完一次投稿：上传视频、填表、设可见范围、投递。')
    .argument('<config>', '投稿配置 TOML 路径')
    .option('--dry-run', '只做前置校验，不动浏览器')
    .option('--force', '显式覆盖投稿防重账本的拦截')
    .option('--draft-policy <policy>', '本地草稿弹窗策略：abort（默认）或 discard', 'abort')
    .action(async (configPath: string, options: { dryRun?: boolean; force?: boolean; draftPolicy?: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const config = loadPublishConfig(configPath)
      if (global.account !== undefined && global.account !== DEFAULT_ACCOUNT) {
        config.account = global.account
      }

      const draftPolicy = options.draftPolicy ?? 'abort'
      if (draftPolicy !== 'abort' && draftPolicy !== 'discard') {
        throw new OpsdeckError('CONFIG_INVALID', `--draft-policy 只接受 abort 或 discard，收到 ${JSON.stringify(draftPolicy)}。`, 2)
      }

      if (options.dryRun === true) {
        const preflight = assertPublishPreflight(config)
        const videoPath = config.videos[0]
        if (videoPath !== undefined) {
          assertSubmissionNotDuplicate(
            { account: config.account, videoSha256: sha256File(videoPath), videoPath },
            { force: options.force === true },
          )
        }
        if (global.json) {
          printJson({ ...summarizePublishConfig(config), coverVerification: preflight.coverVerification })
          return
        }
        printLine('投稿配置校验通过。dry-run 没有动浏览器。')
        printLine(
          formatFields([
            ['配置', config.source],
            ['账号', config.account],
            ['视频', config.videos.join(', ')],
            ['封面', config.cover ?? '由站点从视频抽帧'],
            ['标题', config.title],
            ['分区', config.partition],
            ['创作声明', config.declaration],
            ['标签', config.tags.join('、')],
            ['可见范围', VISIBILITY_LABELS[config.visibility]],
            ['发布', config.publishMode === 'schedule' ? `定时 ${formatEpochSeconds(config.scheduleAt)}` : '立即'],
          ]),
        )
        return
      }

      const record = await runPublish(config, {
        ...(options.force === undefined ? {} : { force: options.force }),
        draftPolicy,
        onStep: (step) => {
          if (global.json !== true) printLine(`  填写 ${step.field}：${step.seconds}s`)
        },
        onProgress: (sample) => {
          if (global.json !== true) {
            process.stdout.write(`\r  上传 ${sample.seconds}s ${sample.percents.join(' ')}   `)
          }
        },
      })

      if (global.json) {
        printJson(record)
        return
      }
      printLine('')
      printLine(
        formatFields([
          ['标题', config.title],
          ['分区', config.partition],
          ['可见范围', VISIBILITY_LABELS[config.visibility]],
          ['发布', config.publishMode === 'schedule' ? `定时 ${formatEpochSeconds(config.scheduleAt)}` : '立即'],
          ['上传耗时', `${record.upload?.seconds ?? 0}s`],
          ['填表耗时', `${record.fillSeconds}s`],
          ['总耗时', `${record.seconds}s`],
          ['作品', record.bvid ?? '-'],
          ['播放', formatCount(record.postCheck?.view)],
          ['运行记录', record.runDir ?? '-'],
        ]),
      )
    })
}
