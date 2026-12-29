/**
 * MCP 只读模式策略。
 *
 * 只读模式不是权限系统，而是自动运营的保险：
 * 只放行读取现场、截图、读控制台与网络记录、生成 locator、等待条件这些工具；
 * 任何可能点击、输入、导航、改状态或执行脚本的工具一律拒绝。
 */

export const MCP_READ_ONLY_ALLOWED_TOOLS: readonly string[] = [
  'browser_snapshot',
  'browser_take_screenshot',
  'browser_console_messages',
  'browser_network_requests',
  'browser_generate_locator',
  'browser_wait_for',
]

const ALLOWED = new Set(MCP_READ_ONLY_ALLOWED_TOOLS)

export function isToolAllowedInReadOnly(toolName: string): boolean {
  return ALLOWED.has(toolName)
}

export function filterReadOnlyTools<T extends { readonly name?: unknown }>(tools: readonly T[]): T[] {
  return tools.filter((tool) => typeof tool.name === 'string' && isToolAllowedInReadOnly(tool.name))
}

export function readOnlyRejectionText(toolName: string): string {
  return `只读模式拒绝工具 ${toolName}：只允许 ${MCP_READ_ONLY_ALLOWED_TOOLS.join(', ')}。去掉 --read-only 前请确认允许修改站点状态。`
}
