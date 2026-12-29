/** 身份与体检命令：login、whoami、doctor。 */

import type { Command } from 'commander'

import { accountPort, resolveChromeExecutable } from '../../console/chrome.js'
import { probeCdp } from '../../console/chrome.js'
import { detectWsl, isNativeWindows } from '../../console/platform.js'
import { ensureDir, logsRoot, runsRoot, stateRoot } from '../../config/paths.js'
import { OpsdeckError } from '../../errors.js'
import { checkLogin, ensureLoggedIn } from '../../flows/login.js'
import { readAccount } from '../../read/account.js'
import { formatCount } from '../../util/time.js'
import { formatFields, printJson, printLine } from '../output.js'
import { parseCount, type GlobalOptions } from '../options.js'

export function registerSessionCommands(program: Command): void {
  program
    .command('login')
    .description('打开专用 Chrome 等人扫码登录。已登录时直接复用会话。')
    .option('--timeout <seconds>', '等待人登录的秒数', '1800')
    .action(async (options: { timeout: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? 'main'
      const timeoutSeconds = parseCount(options.timeout, '--timeout')
      const report = await ensureLoggedIn(account, {
        timeoutMs: timeoutSeconds * 1_000,
        onLoginRequired: (handle) => {
          if (global.json !== true) {
            printLine('专用 Chrome 未登录。窗口已还原，请在里面扫码登录。')
            printLine(`profile：${handle.profileDir}`)
          }
        },
      })
      if (global.json) {
        printJson({ account, loggedIn: true, uname: report.uname, mid: report.mid })
        return
      }
      printLine(`账号 ${account} 已登录：${report.uname ?? '-'}（UID ${report.mid ?? '-'}）`)
      printLine(`profile：${report.handle.profileDir}`)
    })

  program
    .command('whoami')
    .description('显示当前账号。')
    .action(async (_options: unknown, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? 'main'
      const summary = await readAccount(account)
      if (global.json) {
        printJson(summary)
        return
      }
      printLine(
        formatFields([
          ['UID', String(summary.uid)],
          ['昵称', summary.name],
          ['等级', String(summary.level)],
          ['硬币', formatCount(summary.coins)],
          ['关注', formatCount(summary.following)],
          ['粉丝', formatCount(summary.follower)],
          ['大会员', summary.vip ? '是' : '否'],
        ]),
      )
    })

  program
    .command('doctor')
    .description('检查平台、Chrome、CDP 端口、登录态与状态目录。')
    .action(async (_options: unknown, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const account = global.account ?? 'main'
      const rows: Array<[string, string, string]> = []
      const add = (name: string, ok: boolean, detail: string): void => {
        rows.push([name, ok ? 'OK' : 'FAIL', detail])
      }

      add(
        '平台',
        isNativeWindows() || detectWsl(),
        isNativeWindows() ? 'windows' : detectWsl() ? 'wsl2' : process.platform,
      )

      try {
        add('Chrome', true, resolveChromeExecutable())
      } catch (error) {
        add('Chrome', false, error instanceof Error ? error.message : String(error))
      }

      try {
        ensureDir(stateRoot())
        ensureDir(runsRoot())
        ensureDir(logsRoot())
        add('状态目录', true, stateRoot())
      } catch (error) {
        add('状态目录', false, error instanceof Error ? error.message : String(error))
      }

      const port = (() => {
        try {
          return accountPort(account)
        } catch {
          return 0
        }
      })()
      const debugBase = `http://127.0.0.1:${port}`
      const cdpUp = port !== 0 && (await probeCdp(debugBase))
      add('CDP 端口', cdpUp, cdpUp ? `${debugBase} 已就绪` : `${debugBase} 未监听，命令会自动启动`)

      try {
        const report = await checkLogin(account)
        add('登录态', report.loggedIn, report.loggedIn ? `${report.uname ?? '-'}（UID ${report.mid ?? '-'}）` : '未登录，运行 opsdeck login')
      } catch (error) {
        add('登录态', false, error instanceof Error ? error.message : String(error))
      }

      // 体检有失败项就是需要人工，退 2，不要让人以为一切正常。
      const failed = rows.some(([, status]) => status === 'FAIL')
      if (global.json) {
        const checks = Object.fromEntries(rows.map(([name, status, detail]) => [name, { status, detail }]))
        if (failed) {
          throw new OpsdeckError('HUMAN_REQUIRED', '体检有失败项，按 details.checks 处理。', 2, {
            failedStage: 'doctor',
            mayHaveSiteSideEffect: false,
            hint: '按体检失败项处理后重试。',
            details: { checks },
          })
        }
        printJson(checks)
        return
      }
      printLine(formatFields(rows.map(([name, status, detail]) => [name, `${status}  ${detail}`])))
      if (failed) {
        throw new OpsdeckError('HUMAN_REQUIRED', '体检有失败项，按上表处理。', 2, {
          failedStage: 'doctor',
          mayHaveSiteSideEffect: false,
          hint: '按体检失败项处理后重试。',
        })
      }
    })
}
