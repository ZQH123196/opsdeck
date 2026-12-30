/** 写操作命令：reply。 */

import type { Command } from 'commander'

import { runReply } from '../../flows/reply.js'
import { DEFAULT_ACCOUNT, parseCount, type GlobalOptions } from '../options.js'
import { formatFields, printJson, printLine } from '../output.js'

interface ReplyCommandOptions {
  match?: string
  rpid?: string
  text: string
}

export function registerReplyCommands(program: Command): void {
  program
    .command('reply')
    .description('在指定评论下回复。回复对象按正文片段或 rpid 匹配。')
    .argument('<bvid>', '作品 BV 号')
    .option('--match <片段>', '目标评论正文里的片段；命中多条退 2')
    .option('--rpid <id>', '按 rpid 精确指定目标评论；与 --match 互斥')
    .requiredOption('--text <正文>', '回复正文')
    .action(async (bvid: string, options: ReplyCommandOptions, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const rpid = options.rpid === undefined ? undefined : parseCount(options.rpid, '--rpid')
      const record = await runReply({
        bvid,
        ...(options.match === undefined ? {} : { match: options.match }),
        ...(rpid === undefined ? {} : { rpid }),
        text: options.text,
        account,
      })
      if (global.json) {
        printJson(record)
        return
      }
      printLine(
        formatFields([
          ['作品', bvid],
          ['回复对象', rpid !== undefined ? `rpid=${rpid}` : options.match ?? '-'],
          ['已回复', options.text.slice(0, 30)],
          ['rpid', String(record.posted?.rpid ?? '-')],
          ['回读确认', record.appeared ? '已挂在目标评论下' : '没找到'],
          ['运行记录', record.runDir ?? '-'],
        ]),
      )
    })
}
