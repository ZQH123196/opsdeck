# Playwright MCP 嵌入进程内，工具调用落独立记录

## Status

accepted

## Context

命令面是死板的：只做写死的投稿、编辑、评论、采集动作。站点改版或遇到没覆盖的页面时，
agent 需要一条灵活的路去看现场，而不是等改代码。

Playwright MCP 提供这条路的完整能力：快照、locator 生成、录制、坐标操作、网络与存储工具。

但 MCP 若跑成独立进程，它调用的动作不会进运行记录。agent 做了什么，事后无从回查。

## Decision

1. 用 `@playwright/mcp` 导出的 `createConnection(config, contextGetter)` 嵌入。
   `contextGetter` 交回本进程已经接好的浏览器上下文，MCP 与命令面共享同一个专用 Chrome。
2. 不 fork，不建子模块。MCP 的真实源码在 `microsoft/playwright` 的
   `packages/playwright-core/src/tools/mcp`；仓库 `microsoft/playwright-mcp` 只有打包产物。
3. 记录层包在外层：取内层的工具清单与工具调用处理器，外层先记录再转调。
   读不到处理器时立即失败，不兜底。
4. `@playwright/mcp` 与 `playwright` 版本锁死，两处一起升。
   事实：`@playwright/mcp@0.0.86` 依赖 `playwright@1.66.0-alpha-2026-11-18`。
5. 能力组原样全开：`config,core,devtools,network,pdf,storage,testing,vision`。
6. 默认关闭，由 `OPSDECK_MCP=1` 打开。关掉时进程不加载任何 MCP 工具定义。
7. 记录落 `~/.opsdeck/mcp/<操作>/<时间戳>/calls.jsonl`。按操作分目录：
   MCP 调用属于那一次写操作，不该跨运行聚合。

## Consequences

- MCP 的工具能对命令正在操作的页面做写操作。
- MCP 的写入不经页面层的「写完立刻回读」判据。这是灵活性换来的代价：
  命令面的每一次写入都回读，MCP 的路不复用那条判据。
- 读取 MCP 服务内部请求处理表这件事，依赖 MCP SDK 的内部结构。上游改结构时本仓会立刻失败，
  宁可启动即失败，也不要跑出一个「看起来能记、实际不记」的服务。
- MCP 自带 `session.md`。它与我们的 `calls.jsonl` 并存，我们的记录是权威。
