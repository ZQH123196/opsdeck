# opsdeck

运营工具箱。它按一份投稿配置驱动专用 Chrome，把投稿、编辑、评论这些写操作走完，并把站点的结果读回来。

## 定位

opsdeck 是运营工具箱，不是全自动运营器。

它只做两件事：按配置把站点操作走完，以及把站点结果读回来。
选题、写稿、剪视频、什么时候发，全部由人或 agent 决定。

agent 调用命令面完成动作，人可以直接用命令或 TUI。
模型不可用时，人仍然能完成全部动作。

## 它解决什么问题

1. 投稿接口带签名，签名算法会变。浏览器路径让页面自己算签名。
2. 每天手动上传、改简介、回评论，重复且耗时。
3. 运营动作要留痕。每次写操作都要能在事后核对。

写操作全部走浏览器界面。站点看到的是正常浏览器，不是一个伪造的请求。

## 当前状态

命令面已接通，投稿、编辑、评论、回复与只读采集都在真实站点上跑过。

| 能力 | 状态 |
|---|---|
| 专用 Chrome 会话 | 可用 |
| 浏览器通道：Playwright over CDP，最小化窗口可用 | 可用；单测与 typecheck 绿，真机未验证 |
| 内嵌 Playwright MCP（`OPSDECK_MCP=1`），`mcp` 子命令走 stdio | 可用；支持 `--read-only`、会话级 `control.json`，未登录快速退 2 |
| 投稿（按配置，含封面与定时） | 可用 |
| 编辑（简介、封面） | 可用 |
| 评论（发、读、置顶、删除、回复） | 可用 |
| 只读采集（作品、评论、账号） | 可用 |
| trans_app 定稿适配（`prepare`） | 可用；读取 `publish-meta.json` 生成含 `[upstream]` 的 `publish.toml` |
| 防重账本与定时排期队列（`ledger` / `queue`） | 可用；按源视频 sha256 + 账号 + 平台防重，退 2 自动暂停队列 |
| 封面核验 | 可用：`verify-cover` 与 `upload` / `edit --cover` / `prepare` / `queue add` 前置拦截；画面项仍由运营人员目检 |
| TUI | 可用 |

实测记录与站点事实见 [docs/refs/bilibili/site-facts.md](docs/refs/bilibili/site-facts.md)。

## 快速开始

```bash
pnpm install

# 1. 打开专用 Chrome 扫码登录
pnpm dev login

# 2. 体检
pnpm dev doctor

# 3. 核验封面并预演投稿（只做前置校验；先把 example.toml 改成自己的）
pnpm dev verify-cover /path/to/image-gen/书名/cover_zh-Hans_titled.png
pnpm dev upload profiles/example.toml --dry-run

# 3.1 从 trans_app 定稿产物生成 publish.toml，再批量入队
pnpm dev prepare /path/to/final_书名.mp4 --out /path/to/publish.toml
pnpm dev queue add /path/to/publish.toml
pnpm dev queue run --dry-run

# 4. 真投一次
pnpm dev upload profiles/example.toml

# 5. 其它动作
pnpm dev edit BV1xxxxxxxxx --desc "新简介"
pnpm dev comment BV1xxxxxxxxx --text "正文"
pnpm dev reply BV1xxxxxxxxx --match "目标片段" --text "回复正文"
pnpm dev video BV1xxxxxxxxx
pnpm dev comments BV1xxxxxxxxx
pnpm dev stats
pnpm dev tui

# 6. 给 agent 用：把内嵌 MCP 挂到 stdio（agent 侧当 MCP 服务端挂载）
OPSDECK_MCP=1 pnpm dev mcp [--read-only]
```

状态目录默认在 `~/.opsdeck/`，可用 `OPSDECK_HOME` 覆盖。每次写操作在 `runs/<kind>/<stamp>/` 下落一份运行记录 `record.json`，并在同目录落一份不上传的本地控制文件 `control.json`（opsdeck commit、环境、参数与源产物摘要，见 [docs/control-file.md](docs/control-file.md)）。

## 分层

```
命令面 / TUI
     ↓
流程层：投稿、编辑、评论、读采集
     ↓
页面层：每个页面一个模型，字段写入后回读
     ↓
会话层：Chrome 进程与 CDP 会话
```

分层判据见 [docs/architecture.md](docs/architecture.md)。

## 平台

只支持 WSL2 加 Windows Chrome。其他平台启动即报错，退出码 2。

原因：Chrome 的 user-data-dir 必须落 Windows 本地盘；文件输入要 Windows 路径；窗口控制靠 PowerShell 与 Win32。

专用 Chrome 的窗口全程不可见。启动参数把窗口创建在屏幕外，CDP 就绪后再一次性设成「最小化 + 屏幕内还原位置」。用户看不到窗口弹出，需要时点任务栏打开即可。Chrome 没有「启动即最小化」的参数：它建好主窗口后会自己激活一次，把最小化状态顶掉。

WSL 下 CDP 只能监听 `0.0.0.0`，且没有认证。同一台机器上能连到该端口的人可以完全控制这个专用 Chrome 的 profile。
工具不导出 cookie、不写凭据文件，运行记录里的签名参数落盘前已脱敏；但端口暴露本身要由使用者自己控制。

## 文字策略与前置拦截

评论与回复只谈作品本身，不透露账号身份、运营计划、制作进度与承诺。
公开投稿与仅自己可见测试稿使用分场景词表；投稿、编辑、入队前同时执行文字、封面与防重检查。
见 [docs/content-policy.md](docs/content-policy.md)、[docs/cover-verification.md](docs/cover-verification.md)、[docs/queue-and-ledger.md](docs/queue-and-ledger.md)。

## 非目标

- 字幕上传。字幕已经烧录进视频。
- 多 P 投稿。
- 合集、草稿、专栏。
- 选题搜索与打分。
- 多账号矩阵。代码保留 `--account`，但只验证单账号。
- GitHub Actions。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 业务失败，可重试或改参数后重跑 |
| 2 | 需要人工：未登录、平台不支持、投稿配置不合法、审核未过 |

## 文档

- [分层](docs/architecture.md)
- [写操作控制文件](docs/control-file.md)
- [命令面](docs/cli.md)
- [投稿配置](docs/publish-config.md)
- [独立封面核验](docs/cover-verification.md)
- [防重账本与定时排期队列](docs/queue-and-ledger.md)
- [公开文字策略](docs/content-policy.md)
- [B 站投稿标准操作规程](docs/refs/bilibili/upload-sop.md)
- [页面模型](docs/page-model.md)

## License

MIT
