/**
 * 内嵌 MCP 的模块依赖。
 *
 * 判据：构建产物入口不能因为一条依赖分类或导入后缀错误在启动期崩溃。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

describe('内嵌 MCP 的模块依赖', () => {
  const source = readFileSync(fileURLToPath(new URL('./mcp-embed.ts', import.meta.url)), 'utf8')
  const serveSource = readFileSync(fileURLToPath(new URL('../flows/serve-mcp.ts', import.meta.url)), 'utf8')
  const packageJson = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
  ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

  it('按规范 ESM 子路径导入 MCP SDK 类型与服务器', () => {
    expect(source).toContain("'@modelcontextprotocol/sdk/types.js'")
    expect(source).toContain("'@modelcontextprotocol/sdk/server/index.js'")
    expect(serveSource).toContain("'@modelcontextprotocol/sdk/server/stdio.js'")
    expect(source).not.toContain("'@modelcontextprotocol/sdk/types'")
    expect(source).not.toContain("'@modelcontextprotocol/sdk/server'")
    expect(source).not.toContain('CallToolResultSchema')
  })

  it('MCP SDK 列在运行期依赖里', () => {
    expect(packageJson.dependencies?.['@modelcontextprotocol/sdk']).toBe('^1.25.2')
    expect(packageJson.devDependencies?.['@modelcontextprotocol/sdk']).toBeUndefined()
  })
})
