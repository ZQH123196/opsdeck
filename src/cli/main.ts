#!/usr/bin/env node
/**
 * 命令行入口。
 *
 * 参数错误退 2，业务失败退 1，需要人工退 2。帮助与版本退 0。
 */

import { createRequire } from 'node:module'

import { Command, CommanderError } from 'commander'

import { createJsonlFileLogger } from '../logging/logger.js'
import { logsRoot } from '../config/paths.js'
import { isOpsdeckError } from '../errors.js'
import { join } from 'node:path'
import { beijingNowText } from '../util/time.js'

import { registerSessionCommands } from './commands/session.js'
import { registerPublishCommands } from './commands/publish.js'
import { registerEditCommands } from './commands/edit.js'
import { registerCommentCommands } from './commands/comment.js'
import { registerReplyCommands } from './commands/reply.js'
import { registerReadCommands } from './commands/read.js'
import { registerMcpCommand } from './commands/mcp.js'
import { registerTuiCommand } from './commands/tui.js'
import { DEFAULT_ACCOUNT } from './options.js'
import { printLine } from './output.js'

const require = createRequire(import.meta.url)
const packageJson = require('../../package.json') as { version: string }

const program = new Command()

program
  .name('opsdeck')
  .description('agent 运营工具箱：按投稿配置驱动专用 Chrome，完成投稿、编辑、评论与只读采集。')
  .version(packageJson.version)
  .option('--account <name>', '账号标识，对应专用 Chrome 的一个 profile', DEFAULT_ACCOUNT)
  .option('--json', '以 JSON 输出结果')
  .exitOverride()

registerSessionCommands(program)
registerPublishCommands(program)
registerEditCommands(program)
registerCommentCommands(program)
registerReplyCommands(program)
registerReadCommands(program)
registerMcpCommand(program)
registerTuiCommand(program)

// 命令类操作在执行前记录完整命令，成功与失败都记。
// 只写文件：命令行输出要干净，日志不该混进 stdout 或 stderr 的正文里。
const logger = createJsonlFileLogger(join(logsRoot(), 'commands.jsonl'))
const invokedAt = Date.now()
logger.info('command.start', { argv: process.argv.slice(2), account: program.opts<{ account?: string }>().account })

try {
  await program.parseAsync(process.argv)
  logger.info('command.ok', { seconds: Math.round((Date.now() - invokedAt) / 10) / 100, at: beijingNowText() })
} catch (error) {
  logger.error('command.fail', {
    seconds: Math.round((Date.now() - invokedAt) / 10) / 100,
    at: beijingNowText(),
    error: error instanceof Error ? error.message : String(error),
  })
  handleFailure(error)
}

function handleFailure(error: unknown): never {
  if (error instanceof CommanderError) {
    if (error.code === 'commander.helpDisplayed' || error.code === 'commander.version') {
      process.exit(0)
    }
    process.exit(2)
  }
  if (isOpsdeckError(error)) {
    process.stderr.write(`${error.message}\n`)
    if (error.code !== 'HUMAN_REQUIRED' && error.exitCode === 1) {
      process.stderr.write(`错误码：${error.code}\n`)
    }
    process.exit(error.exitCode)
  }
  const detail = error instanceof Error ? error.stack ?? error.message : String(error)
  printLine(`未预期的错误：${detail}`)
  process.exit(1)
}
