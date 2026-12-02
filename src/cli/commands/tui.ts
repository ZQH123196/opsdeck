/** 终端面板命令：tui。 */

import type { Command } from 'commander'

import { printSnapshot, startTui } from '../../tui/app.js'
import { DEFAULT_ACCOUNT, type GlobalOptions } from '../options.js'

export function registerTuiCommand(program: Command): void {
  program
    .command('tui')
    .description('打开终端面板。')
    .option('--config <配置>', '面板里按 3 时用的投稿配置')
    .action(async (options: { config?: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? DEFAULT_ACCOUNT
      if (process.stdin.isTTY !== true) {
        await printSnapshot(account)
        return
      }
      startTui({ account, configPath: options.config ?? null })
    })
}
