# opsdeck 分层

## 1. 一句话

opsdeck 把「按配置操作站点」拆成三层：会话层连浏览器，页面层写字段，流程层编排并落运行记录。

## 2. 三层与判据

| 层 | 回答什么问题 | 不知道什么 |
|---|---|---|
| 会话层 | 浏览器在哪，怎么连，怎么开标签页 | 不知道是投稿还是评论 |
| 页面层 | 这个页面上有哪些字段，怎么写，怎么写后回读 | 不知道业务规则，不落盘 |
| 流程层 | 这次操作按什么顺序做，失败怎么办，记录什么 | 不知道选择器怎么写 |

每层只回答一个问题。跨层的知识必须落在对应的那一层。

## 3. 硬性判据

1. 页面层不读投稿配置，流程层不碰选择器。
2. 每个字段写完立刻回读。回读不一致就算失败，不继续下一步。
3. 只读采集也走浏览器页面。不引入第三方站点库，不自实现签名。
4. 写操作产出运行记录与本地控制文件。没有运行记录的写操作视为没做完；控制文件不上传站点，见 `docs/control-file.md`。
5. 读接口不导航标签页。接口 JSON 一律在页面内 fetch 取，标签页只停真实页面。
6. 专用 Chrome 的窗口全程不可见。启动参数把窗口创建在屏幕外，就绪后一次性设为「最小化 + 屏幕内还原位置」。
7. 会话层只对外暴露行为级端口。`send(method, params)` 与 `waitEvent(method)` 不离层。
8. 抓应答先登记、后动作。顺序写反会漏掉应答。
9. MCP 的写入不经「写完立刻回读」判据。它属于灵活路径，与命令面的判据不同源。

## 4. 浏览器通道

会话层内部由五个文件组成，各自只回答一个问题。

| 文件 | 回答什么 |
|---|---|
| `src/console/chrome.ts` | 浏览器在不在、是不是本账号的 profile、怎么启动、怎么关 |
| `src/console/tabs.ts` | 标签页与窗口：开、关、还原、最小化 |
| `src/console/browser-cdp.ts` | 调试端点级的一次性 CDP 命令怎么发：取连接地址、发命令 |
| `src/console/playwright-channel.ts` | 怎么驱动一个页面 |
| `src/console/mcp-embed.ts` | 怎么把 MCP 嵌进来并记录它的调用 |

判据：页面层、流程层、读采集层只依赖 `src/console/ports.ts` 的端口。
它们不 import 通道实现，也不 import Playwright。

判据：`chrome.ts` 保留。它管启动、端口分配、profile 核对，与通道实现无关。
关浏览器、读进程表这类装配层手写 CDP 集中在 `browser-cdp.ts`，一次性连接用完即关。

判据：通道必须能在最小化窗口里工作。
实测事实：最小化后 rAF 降到每秒 2 帧但没停，点击照常成功。数据见
《最小化窗口里的实测结论》。四个反节流开关保留作零成本保险，不是必需品。

## 5. 文档地图

| 文档 | 内容 |
|---|---|
| `docs/cli.md` | 命令面契约 |
| `docs/page-model.md` | 页面模型的字段与选择器 |
| `docs/publish-config.md` | 投稿配置字段表 |
| `docs/refs/bilibili/` | 站点实测事实 |
| `docs/content-policy.md` | 公开文字硬约束 |
| `docs/control-file.md` | 写操作本地控制文件：落点、字段、上游溯源与脱敏口径 |
| `docs/cover-verification.md` | 独立封面核验规则、命令与留痕 |
| `docs/queue-and-ledger.md` | 防重账本、排期队列与 Orca 定时触发范式 |
| `docs/refs/playwright/` | Playwright 与 MCP 的地址、锁定版本、反节流开关 |
| `docs/adr/0001-playwright-browser-channel.md` | 通道为什么换成 Playwright |
| `docs/adr/0002-embed-playwright-mcp.md` | MCP 为什么嵌入、记录怎么接 |
| `docs/adr/0003-single-platform-bilibili-scope.md` | 为什么当前只做 B 站单平台、不提前抽多平台适配器 |
