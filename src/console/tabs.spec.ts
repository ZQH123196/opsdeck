/**
 * 锁死内嵌 MCP 的加载时机：默认不碰 MCP 模块。
 *
 * 判据：OPSDECK_MCP 默认关闭，关掉时进程不加载任何 MCP 工具定义。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./mcp-embed.js', () => {
  throw new Error('mcp-embed 被提前加载')
})

const originalMcp = process.env['OPSDECK_MCP']
const originalHome = process.env['OPSDECK_HOME']

afterEach(() => {
  if (originalMcp === undefined) {
    delete process.env['OPSDECK_MCP']
  } else {
    process.env['OPSDECK_MCP'] = originalMcp
  }
  if (originalHome === undefined) {
    delete process.env['OPSDECK_HOME']
  } else {
    process.env['OPSDECK_HOME'] = originalHome
  }
})

describe('tabs 与内嵌 MCP', () => {
  it('导入 tabs 不触发 mcp-embed 加载', async () => {
    const tabs = await import('./tabs.js')
    expect(typeof tabs.openTab).toBe('function')
    expect(typeof tabs.mcpLogDirFor).toBe('function')
  })

  it('开关关闭时不给出 MCP 目录', async () => {
    const tabs = await import('./tabs.js')
    delete process.env['OPSDECK_MCP']
    expect(tabs.mcpLogDirFor('publish')).toEqual({})
  })

  it('开关打开时给出按操作与启动时刻命名的目录', async () => {
    const tabs = await import('./tabs.js')
    process.env['OPSDECK_MCP'] = '1'
    process.env['OPSDECK_HOME'] = '/tmp/opsdeck-test-home'
    const result = tabs.mcpLogDirFor('publish')
    expect(result.mcpLogDir).toBeDefined()
    expect(result.mcpLogDir?.startsWith('/tmp/opsdeck-test-home/mcp/publish/')).toBe(true)
  })
})
