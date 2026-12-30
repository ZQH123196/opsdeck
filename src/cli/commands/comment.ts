/** 写操作命令：comment。 */

import type { Command } from 'commander'

import { runComment } from '../../flows/comment.js'
import { DEFAULT_ACCOUNT, parseCount, type GlobalOptions } from '../options.js'
import { formatFields, printJson, printLine } from '../output.js'

interface CommentCommandOptions {
  text?: string
  read?: boolean
  pin?: boolean
  pinMatch?: string
  delete?: boolean
  deleteMatch?: string
  rpid?: string
}

export function registerCommentCommands(program: Command): void {
  program
    .command('comment')
    .description('在作品页发评论、读评论、置顶、删除。全部走浏览器界面。')
    .argument('<bvid>', '作品 BV 号')
    .option('--text <正文>', '评论正文')
    .option('--read', '只读评论，不发送，不落写操作 control.json')
    .option('--pin', '发送后置顶这条评论；与 --rpid 搭配时置顶指定评论，不发送')
    .option('--pin-match <片段>', '置顶正文含该片段的评论，不发送新评论；命中多条退 2')
    .option('--delete', '按 --rpid 删除指定评论，不发送')
    .option('--delete-match <片段>', '删除正文含该片段的评论；命中多条退 2')
    .option('--rpid <id>', '按 rpid 精确指定目标评论；与片段匹配互斥，配 --pin 或 --delete')
    .action(async (bvid: string, options: CommentCommandOptions, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const rpid = options.rpid === undefined ? undefined : parseCount(options.rpid, '--rpid')
      const record = await runComment({
        bvid,
        account,
        ...(options.text === undefined ? {} : { text: options.text }),
        ...(options.read === true ? { readOnly: true } : {}),
        ...(options.pin === true ? { pin: true } : {}),
        ...(options.pinMatch === undefined ? {} : { pinMatch: options.pinMatch }),
        ...(options.delete === true ? { delete: true } : {}),
        ...(options.deleteMatch === undefined ? {} : { deleteMatch: options.deleteMatch }),
        ...(rpid === undefined ? {} : { rpid }),
      })
      if (global.json) {
        printJson(record)
        return
      }
      const rows: Array<[string, string]> = [['作品', bvid]]
      if (record.posted !== null) {
        rows.push(['已发送', record.posted.text.slice(0, 30)], ['rpid', String(record.posted.rpid ?? '-')])
      }
      if (record.pinned !== null) rows.push(['已置顶', record.pinned])
      if (record.deleted !== null) rows.push(['已删除', record.deleted])
      rows.push(['评论数', `${record.beforeCount ?? '-'} → ${record.afterCount ?? '-'}`])
      rows.push(['运行记录', record.runDir ?? '-'])
      printLine(formatFields(rows))
      if (record.after.length > 0) {
        printLine('')
        printLine('当前列表：')
        for (const [index, text] of record.after.entries()) {
          printLine(`  ${index + 1}. ${text.slice(0, 80)}`)
        }
      }
    })
}
