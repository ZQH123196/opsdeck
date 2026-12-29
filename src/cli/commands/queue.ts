/** 防重账本与定时排期队列命令。 */

import type { Command } from 'commander'

import { OpsdeckError } from '../../errors.js'
import {
  addToQueue,
  checkLedgerForInput,
  listQueue,
  peekNextQueueEntry,
  resumeQueue,
  runQueueOnce,
} from '../../flows/queue.js'
import { loadLedger } from '../../state/ledger.js'
import { formatTable, printJson, printLine } from '../output.js'
import type { GlobalOptions } from '../options.js'

export function registerQueueCommands(program: Command): void {
  const queue = program
    .command('queue')
    .description('投稿定时排期队列：批量入队、查看、单次触发与恢复。')

  queue
    .command('add <inputs...>')
    .description('把多个 publish.toml、成片视频或 publish-meta.json 批量入队。')
    .option('--force', '显式允许已投稿/已排期的同一视频再次入队')
    .action(async (inputs: string[], options: { force?: boolean }) => {
      const global = program.opts<GlobalOptions>()
      const result = addToQueue(inputs, options.force === undefined ? {} : { force: options.force })
      if (global.json) {
        printJson(result)
        return
      }
      printLine(
        formatTable(
          ['条目', '状态', '标题', '配置'],
          result.entries.map((entry) => [entry.id, entry.status, entry.title.slice(0, 30), entry.configPath]),
        ),
      )
    })

  queue
    .command('list')
    .description('列出队列条目与暂停状态。')
    .action(() => {
      const global = program.opts<GlobalOptions>()
      const file = listQueue()
      if (global.json) {
        printJson(file)
        return
      }
      if (file.paused) {
        printLine(`队列已暂停：${file.pauseReason ?? '-'}`)
      }
      if (file.entries.length === 0) {
        printLine('队列为空。')
        return
      }
      printLine(
        formatTable(
          ['条目', '状态', '标题', '作品', '运行记录'],
          file.entries.map((entry) => [
            entry.id,
            entry.status,
            entry.title.slice(0, 24),
            entry.bvid ?? '-',
            entry.runDir ?? '-',
          ]),
        ),
      )
    })

  queue
    .command('next')
    .description('查看下一条 pending 条目，不消费、不执行。')
    .action(() => {
      const global = program.opts<GlobalOptions>()
      const entry = peekNextQueueEntry()
      if (global.json) {
        printJson({ entry })
        return
      }
      if (entry === null) {
        printLine('没有待执行条目。')
        return
      }
      printLine(`${entry.id}  ${entry.status}  ${entry.title}  ${entry.configPath}`)
    })

  queue
    .command('run')
    .description('非交互单次触发：取最早 pending 条目执行一次投稿；退出码 2 自动暂停队列。')
    .option('--dry-run', '只校验下一条配置与前置条件，不执行投稿、不改变状态')
    .action(async (options: { dryRun?: boolean }) => {
      const global = program.opts<GlobalOptions>()
      const result = await runQueueOnce(options.dryRun === true ? { dryRun: true } : {})
      if (result.kind === 'empty') {
        if (global.json) printJson({ kind: 'empty', entry: null })
        else printLine('队列没有待执行条目。')
        return
      }
      if (result.kind === 'dry-run') {
        if (global.json) printJson({ kind: 'dry-run', entry: result.entry, config: result.config })
        else printLine(`[dry-run] 将执行条目 ${result.entry.id}：${result.entry.title}`)
        return
      }
      if (global.json) {
        printJson({
          kind: 'success',
          entry: result.entry,
          bvid: result.record.bvid,
          runDir: result.record.runDir,
          status: result.entry.status,
        })
        return
      }
      printLine(
        `条目 ${result.entry.id} 执行成功：${result.entry.status}，作品 ${result.record.bvid ?? '-'}，运行记录 ${result.record.runDir ?? '-'}`,
      )
    })

  queue
    .command('resume')
    .description('人工处理完告警后恢复队列。不会自动重试 human_required 条目。')
    .action(() => {
      const global = program.opts<GlobalOptions>()
      const result = resumeQueue()
      if (global.json) {
        printJson(result)
        return
      }
      printLine(result.wasPaused ? '队列已恢复。' : '队列原本没有暂停。')
    })

  program
    .command('ledger')
    .description('查看投稿防重账本，或按配置/视频检查是否会被防重拦截。')
    .argument('[action]', 'list（默认）或 check')
    .argument('[target]', 'check 时的 publish.toml、成片视频或 publish-meta.json')
    .option('--force', '检查时按显式 force 语义忽略拦截')
    .action((action: string | undefined, target: string | undefined, options: { force?: boolean }) => {
      const global = program.opts<GlobalOptions>()
      if (action === undefined || action === 'list') {
        const file = loadLedger()
        if (global.json) {
          printJson(file)
          return
        }
        if (file.entries.length === 0) {
          printLine('投稿防重账本为空。')
          return
        }
        printLine(
          formatTable(
            ['主键', '状态', '标题', '作品', '运行记录', '更新时间'],
            file.entries.map((entry) => [
              entry.key,
              entry.status,
              entry.title.slice(0, 24),
              entry.bvid ?? '-',
              entry.runDir ?? '-',
              entry.updatedAt,
            ]),
          ),
        )
        return
      }
      const inputPath = action === 'check' ? target : action
      if (inputPath === undefined) {
        throw new OpsdeckError('CONFIG_INVALID', 'ledger check 需要给 publish.toml、成片视频或 publish-meta.json 路径。', 2)
      }
      const result = checkLedgerForInput(inputPath, options.force === undefined ? {} : { force: options.force })
      if (global.json) {
        printJson(result)
        return
      }
      printLine(`主键：${result.key}`)
      printLine(`条目：${result.entry === null ? '无' : result.entry.status}`)
      printLine(`拦截：${result.blocked ? `是（${result.reason ?? '重复投稿'}）` : '否'}`)
    })
}
