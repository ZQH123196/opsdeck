import { describe, expect, it } from 'vitest'

import { filterReadOnlyTools, isToolAllowedInReadOnly, readOnlyRejectionText } from './mcp-read-only.js'

describe('MCP 只读工具策略', () => {
  it('放行读取现场的工具，拒绝会改状态或执行脚本的工具', () => {
    expect(isToolAllowedInReadOnly('browser_snapshot')).toBe(true)
    expect(isToolAllowedInReadOnly('browser_take_screenshot')).toBe(true)
    expect(isToolAllowedInReadOnly('browser_network_requests')).toBe(true)
    expect(isToolAllowedInReadOnly('browser_click')).toBe(false)
    expect(isToolAllowedInReadOnly('browser_evaluate')).toBe(false)
    expect(isToolAllowedInReadOnly('browser_navigate')).toBe(false)
    expect(isToolAllowedInReadOnly('browser_storage_state')).toBe(false)
  })

  it('过滤工具清单并给拒绝文案', () => {
    const tools = [
      { name: 'browser_snapshot' },
      { name: 'browser_click' },
      { name: 'browser_console_messages' },
      { name: 'browser_run_code' },
    ]
    expect(filterReadOnlyTools(tools).map((tool) => tool.name)).toEqual([
      'browser_snapshot',
      'browser_console_messages',
    ])
    expect(readOnlyRejectionText('browser_click')).toMatch(/只读模式拒绝工具 browser_click/)
  })
})
