/** MCP 命令：把内嵌的 Playwright MCP 挂到标准输入输出上，供 agent 驱动同一个专用 Chrome。 */

import type { Command } from 'commander'

import { join } from 'node:path'

import { stateRoot } from '../../config/paths.js'
import { beijingNowText } from '../../util/time.js'
import type { GlobalOptions } from '../options.js'

export function registerMcpCommand(program: Command): void {
  program
    .command('mcp')
    .description('把内嵌的 Playwright MCP 挂到标准输入输出上，供 agent 驱动同一个专用 Chrome。')
    .option('--work-dir <path>', 'MCP 调用记录与自动命名产物的目录；缺省按时间戳落在状态目录下')
    .option('--read-only', '只读模式：只放行只读工具，拒绝点击、输入、导航等写工具')
    .action(async (options: { workDir?: string; readOnly?: boolean }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? 'main'
      const workDir =
        options.workDir ?? join(stateRoot(), 'mcp', 'serve', beijingNowText().replaceAll(':', ''))
      // stdout 只走 MCP 协议。这句提示必须走 stderr，否则会把协议流冲坏。
      process.stderr.write(
        `[opsdeck] MCP 已就绪，账号 ${account}，只读 ${options.readOnly === true ? '是' : '否'}，记录落 ${workDir}\n`,
      )
      const { serveMcp } = await import('../../flows/serve-mcp.js')
      const served = await serveMcp({
        account,
        workDir,
        ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
      })
      const shutdown = async (): Promise<void> => {
        await served.close()
        process.exit(0)
      }
      process.once('SIGINT', () => void shutdown())
      process.once('SIGTERM', () => void shutdown())
      // 服务靠 stdin 关闭自行退出。进程在这里挂住，不往下走：
      // 一旦 action 返回，用户输入被关闭，MCP 协议流就断了。
      await new Promise<void>((resolve) => {
        process.stdin.once('end', resolve)
        process.stdin.once('close', resolve)
      })
    })
}
