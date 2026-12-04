/**
 * 内嵌 MCP 的 stdio 入口。
 *
 * MCP 是给 agent 用的灵活路径。命令面只做写死的投稿、编辑、评论动作；
 * 站点改版或遇到没覆盖的页面时，agent 需要一条能自己判断的路。
 *
 * 本文件把它接到标准输入输出上：agent 侧把 `opsdeck mcp` 当 MCP 服务端挂载即可。
 *
 * 三条判据：
 *
 * 1. 与命令面共享同一个专用 Chrome。MCP 不自己启浏览器，也就不用第二份登录态。
 * 2. 每一次工具调用都落记录，落本次运行的独立文件。
 * 3. stdout 只走 MCP 协议。日志一律走 stderr，混进去会把协议流冲坏。
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { openTab } from '../console/tabs.js'
import { SITE_HOME_URL } from '../page/site.js'
import { ensureLoggedIn } from './login.js'

export interface ServeMcpOptions {
  readonly account: string
  /** 调用记录的落盘目录。calls.jsonl 与自动命名产物都落这里。 */
  readonly workDir: string
}

export interface ServedMcp {
  /** 断开客户端、停掉 MCP、关标签页。不关浏览器：登录态要留着。 */
  close(): Promise<void>
}

/**
 * 起一个面向 stdio 的 MCP 服务。
 *
 * 前置：专用 Chrome 在跑且已登录。没登录时先抛错，不让 agent 连上一个没有登录态的浏览器。
 */
export async function serveMcp(options: ServeMcpOptions): Promise<ServedMcp> {
  const login = await ensureLoggedIn(options.account)
  const tab = await openTab(login.handle.debugBase, SITE_HOME_URL, { mcpLogDir: options.workDir })
  if (tab.mcp === undefined) {
    await tab.close()
    throw new Error('MCP 服务没有建起来：内嵌模块返回了空值')
  }
  await tab.mcp.server.connect(new StdioServerTransport())
  return {
    close: async () => {
      await tab.close()
    },
  }
}
