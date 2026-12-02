/** 写操作命令：edit。 */

import { readFileSync } from 'node:fs'

import type { Command } from 'commander'

import { OpsdeckError } from '../../errors.js'
import { runEdit } from '../../flows/edit.js'
import type { GlobalOptions } from '../options.js'
import { DEFAULT_ACCOUNT } from '../options.js'
import { formatFields, printJson, printLine } from '../output.js'

interface EditCommandOptions {
  desc?: string
  descFile?: string
  cover?: string
}

export function registerEditCommands(program: Command): void {
  program
    .command('edit')
    .description('改指定作品的简介与封面，保存后回读核对。')
    .argument('<bvid>', '作品 BV 号')
    .option('--desc <文本>', '新的简介')
    .option('--desc-file <文件>', '从文件读简介')
    .option('--cover <图片>', '新的封面图')
    .action(async (bvid: string, options: EditCommandOptions, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      const description = resolveDescription(options)
      if (description === undefined && options.cover === undefined) {
        throw new OpsdeckError('CONFIG_INVALID', '简介与封面至少要改一项：给 --desc、--desc-file 或 --cover。', 2)
      }
      const record = await runEdit({
        bvid,
        account,
        ...(description === undefined ? {} : { description }),
        ...(options.cover === undefined ? {} : { cover: options.cover }),
        onStep: (step) => {
          if (global.json !== true) printLine(`  改 ${step.field}：${step.seconds}s`)
        },
      })
      if (global.json) {
        printJson(record)
        return
      }
      printLine(
        formatFields([
          ['作品', bvid],
          ['原状态', record.archiveBefore?.stateDesc ?? '-'],
          ['保存标记', record.saveMarker ?? '-'],
          ['简介', oneLine(record.stateAfterSave?.description ?? '', 40)],
          ['封面', record.stateAfterSave?.coverUrl ?? '-'],
          ['总耗时', `${record.seconds}s`],
          ['运行记录', record.runDir ?? '-'],
        ]),
      )
    })
}

function oneLine(text: string, limit: number): string {
  const flat = text.replaceAll('\n', ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

function resolveDescription(options: EditCommandOptions): string | undefined {
  if (options.desc !== undefined && options.descFile !== undefined) {
    throw new OpsdeckError('CONFIG_INVALID', '--desc 与 --desc-file 只能给一个。', 2)
  }
  if (options.desc !== undefined) return options.desc
  if (options.descFile !== undefined) return readFileSync(options.descFile, 'utf8')
  return undefined
}
