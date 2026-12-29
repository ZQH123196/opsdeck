/**
 * 内嵌 MCP 的 stdio 入口。
 *
 * MCP 是给 agent 用的灵活路径。命令面只做写死的投稿、编辑、评论动作；
 * 站点改版或遇到没覆盖的页面时，agent 需要一条能自己判断的路。
 *
 * 本文件把它接到标准输入输出上：agent 侧把 `opsdeck mcp` 当 MCP 服务端挂载即可。
 *
 * 四条判据：
 * 1. 与命令面共享同一个专用 Chrome。MCP 不自己启浏览器，也就不用第二份登录态。
 * 2. 未登录时快速退 2，不弹可见窗口：用 requireLogin，不把登录页还原到桌面。
 * 3. 每一次工具调用落记录，落本次运行的独立文件；会话级 control.json 在同目录。
 * 4. stdout 只走 MCP 协议。日志一律走 stderr，混进去会把协议流冲坏。
 */

import { mkdirSync } from 'node:fs'
import { readChromeVersion } from '../console/chrome.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { openTab } from '../console/tabs.js'
import { withErrorContext } from '../errors.js'
import { SITE_HOME_URL } from '../page/site.js'
import { writeMcpSessionControl } from '../state/session-control.js'
import { beijingNowIso } from '../util/time.js'
import { requireLogin } from './login.js'

export interface ServeMcpOptions {
  readonly account: string
  /** 调用记录的落盘目录。calls.jsonl、control.json 与自动命名产物都落这里。 */
  readonly workDir: string
  /** 只读模式：只放行只读工具。 */
  readonly readOnly?: boolean
}

export interface ServedMcp {
  /** 断开客户端、停掉 MCP、关标签页，写会话结束时的 control.json。不关浏览器：登录态要留着。 */
  close(): Promise<void>
}

/**
 * 起一个面向 stdio 的 MCP 服务。
 *
 * 前置：专用 Chrome 在跑且已登录。没登录时先抛错，不让 agent 连上一个没有登录态的浏览器。
 */
export async function serveMcp(options: ServeMcpOptions): Promise<ServedMcp> {
  const readOnly = options.readOnly === true
  const startedAtMilliseconds = Date.now()
  const startedAt = beijingNowIso(startedAtMilliseconds)
  mkdirSync(options.workDir, { recursive: true })
  // 先落一份会话控制文件；异常退出也留痕，正常关闭时覆盖成最终结果。
  writeMcpSessionControl({
    workDir: options.workDir,
    account: options.account,
    readOnly,
    startedAt,
    startedAtMilliseconds,
    ok: false,
  })

  let login
  try {
    login = await requireLogin(options.account)
  } catch (error) {
    const decorated = withErrorContext(error, {
      failedStage: 'login',
      mayHaveSiteSideEffect: false,
      hint: `先由人运行 opsdeck login --account ${options.account} 完成登录，再重新启动 opsdeck mcp。`,
    })
    writeMcpSessionControl({
      workDir: options.workDir,
      account: options.account,
      readOnly,
      startedAt,
      startedAtMilliseconds,
      ok: false,
      error: decorated.message,
      errorCode: decorated.code,
      failedStage: decorated.failedStage ?? 'login',
      mayHaveSiteSideEffect: decorated.mayHaveSiteSideEffect ?? false,
    })
    throw decorated
  }

  const chromeVersion = await readChromeVersion(login.handle.debugBase)
  let tab
  try {
    tab = await openTab(login.handle.debugBase, SITE_HOME_URL, {
      mcpLogDir: options.workDir,
      mcpReadOnly: readOnly,
    })
    if (tab.mcp === undefined) {
      await tab.close()
      throw new Error('MCP 服务没有建起来：内嵌模块返回了空值')
    }
    await tab.mcp.server.connect(new StdioServerTransport())
  } catch (error) {
    const decorated = withErrorContext(error, {
      failedStage: 'mcp-start',
      mayHaveSiteSideEffect: false,
      hint: '检查 MCP 组件与浏览器会话后重试。',
    })
    writeMcpSessionControl({
      workDir: options.workDir,
      account: options.account,
      readOnly,
      startedAt,
      startedAtMilliseconds,
      ok: false,
      error: decorated.message,
      errorCode: decorated.code,
      failedStage: decorated.failedStage ?? 'mcp-start',
      mayHaveSiteSideEffect: decorated.mayHaveSiteSideEffect ?? false,
      chromeVersion,
    })
    throw decorated
  }

  let closed = false
  return {
    close: async () => {
      if (closed) return
      closed = true
      try {
        await tab.close()
      } finally {
        const finishedAtMilliseconds = Date.now()
        writeMcpSessionControl({
          workDir: options.workDir,
          account: options.account,
          readOnly,
          startedAt,
          startedAtMilliseconds,
          finishedAt: beijingNowIso(finishedAtMilliseconds),
          finishedAtMilliseconds,
          ok: true,
          failedStage: null,
          mayHaveSiteSideEffect: false,
          chromeVersion,
        })
      }
    },
  }
}
