# opsdeck 命令面

## 1. 约定

命令一律先校验参数，再动浏览器。参数不合法直接退 2，不启动 Chrome。

参数校验覆盖：数字参数必须是正整数，BV 号必须形如 `BV` 加 10 位字母数字，账号名必须匹配 `^[a-z0-9][a-z0-9_-]{0,31}$`。

`upload` 与 `queue run` 支持预演：`--dry-run` 只做前置校验，不打开浏览器、不改站点状态。其他写操作要么带全参数，要么不跑。

每个写操作在运行目录 `~/.opsdeck/runs/<kind>/<stamp>/` 落 `record.json` 与本地控制文件 `control.json`，记录带 `controlFile` 指向后者；格式与脱敏口径见 [control-file.md](control-file.md)。

全局选项：

| 选项 | 默认 | 含义 |
|---|---|---|
| `--account <name>` | `main` | 账号标识。对应专用 Chrome 的一个 profile |
| `--json` | 关 | 以 JSON 输出结果，便于 agent 解析。字段与命令一一对应，失败时退出码照常生效 |

## 2. 命令

### 2.1 `login`

打开专用 Chrome 等人扫码登录。已登录时直接复用会话。

```
opsdeck login [--timeout 1800]
```

| 退出码 | 条件 |
|---|---|
| 0 | 会话已登录 |
| 2 | 超时仍未登录 |

### 2.2 `whoami`

打印当前账号的 UID、昵称、等级、硬币、关注、粉丝。

```
opsdeck whoami
```

### 2.3 `doctor`

检查平台、Chrome、CDP 端口、登录态、状态目录。

```
opsdeck doctor
```

### 2.4 `upload`

按投稿配置走完一次投稿：上传视频、填表、设可见范围、可选定时、投递、确认结果。

```
opsdeck upload <配置.toml> [--dry-run]
```

| 退出码 | 条件 |
|---|---|
| 0 | 投递成功并拿到作品 BV 号 |
| 1 | 页面操作失败，可重试 |
| 2 | 未登录、投稿配置不合法、分区或创作声明不在页面选项内、站点拒绝投稿、提交后未确认结果、请求已发出但拿不到作品号、页面出现人机验证/风控提示 |

### 2.5 `edit`

改指定作品的简介与封面，保存后回读核对。

```
opsdeck edit <bvid> [--desc <文本>] [--desc-file <文件>] [--cover <图片>]
```

`--desc` 与 `--desc-file` 二选一。至少给一项，两项都不给退 2。

### 2.6 `comment`

在作品页发顶层评论、读评论、置顶、删除。全部走浏览器界面。

```
opsdeck comment <bvid> [--text <正文>] [--read]
                        [--pin] [--pin-match <片段>]
                        [--delete] [--delete-match <片段>]
                        [--rpid <id>]
```

| 用法 | 行为 |
|---|---|
| `--read` | 只读，列出评论与条数；不落写操作 `control.json` |
| `--text` | 发一条顶层评论 |
| `--text --pin` | 发完再置顶 |
| `--pin-match <片段>` | 不发送，只置顶正文含该片段的评论；命中多条退 2 |
| `--delete-match <片段>` | 删除正文含该片段的评论；命中多条退 2 |
| `--pin --rpid <id>` | 不发送，置顶 rpid 指定的评论 |
| `--delete --rpid <id>` | 删除 rpid 指定的评论 |

片段匹配基于全量评论列表，不会截断，也不会盲选第一条：命中 0 条退 2；命中 2 条及以上退 2，并列出候选正文片段与 `rpid`，提示改用 `--rpid <id>` 精确指定。`--rpid` 与 `--pin-match` / `--delete-match` / `--text` 互斥；配 `--pin` 或 `--delete` 使用。命中多条时不修改任何评论；参数不合法时不打开浏览器。

`--text` 会先过公开文字策略：只谈作品，不谈账号自己。命中禁用词退 2，不打开浏览器。见 `docs/content-policy.md`。

`--text` 遇到站点要求验证码时退 2：评论没有真正发出。

### 2.7 `reply`

在指定评论下回复。回复对象按正文片段或 `rpid` 精确匹配。

```
opsdeck reply <bvid> (--match <片段> | --rpid <id>) --text <正文>
```

`--match` 与 `--rpid` 二选一且互斥。片段匹配基于全量评论列表：命中 0 条退 2；命中 2 条及以上退 2，并列出候选正文片段与 `rpid`。正文同样先过公开文字策略。

### 2.8 `video`

打印单个作品的详情：标题、状态、发布时间、时长、播放、点赞、评论等。

```
opsdeck video <bvid>
```

### 2.9 `comments`

列出作品的评论。

```
opsdeck comments <bvid> [--limit 20]
```

### 2.10 `stats`

打印账号统计与最近作品。

```
opsdeck stats [--recent 10]
```

### 2.11 `wait`

轮询到作品可访问为止，然后打印状态。

```
opsdeck wait <bvid> [--timeout 600] [--interval 15]
```

| 退出码 | 条件 |
|---|---|
| 0 | 作品已可访问 |
| 2 | 超时，需要人工查看 |

### 2.12 `tui`

打开终端面板。面板复用同一批流程，不另写一套逻辑。

```
opsdeck tui [--config <投稿配置>]
```

面板里的 3 号动作要用 `--config` 指向一份投稿配置。不给时该动作只提示路径。

### 2.13 `verify-cover`

独立核验封面并在状态目录留痕。

```
opsdeck verify-cover <封面路径> [--record <留痕 JSON>]
```

规则见 [cover-verification.md](cover-verification.md)。通过退 0；失败退 2，输出结构化诊断。

### 2.14 `prepare`

读取 trans_app 定稿成片与 `<videoStem>.publish-meta.json`，生成标准 `publish.toml`。

```
opsdeck prepare <成片视频|publish-meta.json> [--out <publish.toml>] [--cover <封面>]
                [--account main] [--visibility self|public] [--mode now|schedule]
                [--at "YYYY-MM-DD HH:MM"] [--partition 知识]
                [--declaration "含AI生成内容"] [--force]
```

- 默认 `visibility = "self"`；默认输出为成片同目录 `<videoStem>.publish.toml`。
- 封面缺省在 trans_app 运行目录祖先里查找 `image-gen/<书名>/cover_<lang>_titled.{png,jpg,jpeg,webp}`；找到后仍走独立封面核验。
- 生成内容包含 `[upstream]` 显式溯源段；写出前校验文字策略、封面与配置字段。
- 输出已存在时默认拒绝，`--force` 覆盖。

### 2.15 `queue`

持久化投稿队列。队列文件与账本位于 `~/.opsdeck/queue.json` 与 `~/.opsdeck/ledger.json`（受 `OPSDECK_HOME` 覆盖）。详见 [queue-and-ledger.md](queue-and-ledger.md)。

```
opsdeck queue add <配置/成片/元数据...> [--force]
opsdeck queue list
opsdeck queue next
opsdeck queue run [--dry-run]
opsdeck queue resume
```

- `add`：批量入队；输入可以是 `publish.toml`、成片视频（同目录 `<videoStem>.publish.toml`）或 `publish-meta.json`。入队前检查配置、文字、封面与防重账本。`--force` 只替代同主键未开始执行的旧 `pending`；若旧条目 `startedAt` 非空仍为 `pending`（上次未收尾），直接退 2 拒绝覆盖。
- `list`：查看暂停状态与全部条目。
- `next`：查看下一条 `pending`，不消费。
- `run`：非交互单次触发，取最早 `pending` 条目执行一次投稿；成功回写 `scheduled` 或 `published`、BV 号与运行记录路径。遇到退出码 2 时把当前条目标为 `human_required` 并暂停队列，不消费后续条目。`--dry-run` 只校验下一条，不入账、不改状态、不打开浏览器。
- `resume`：人工处理完后恢复队列；不会自动重试 `human_required` 条目。
- 输出清晰告警摘要；`--json` 时输出结构化对象或结构化诊断。

### 2.16 `ledger`

查看防重账本或按输入检查是否会被拦截。

```
opsdeck ledger
opsdeck ledger list
opsdeck ledger check <publish.toml|成片|publish-meta.json> [--force]
```

- 主键：`bilibili:<账号>:<源视频 sha256>`。
- 已为 `pending`、`scheduled`、`published`、`human_required`，或失败但可能已有站点副作用的视频，默认拒绝重复投稿；显式 `--force` 放行。
- `ledger check` 只报告是否拦截，不改账本。

### 2.17 结构化失败诊断与 `--json`

业务与人工失败（`OpsdeckError`）都输出机器可读 JSON 诊断：`--json` 时写 stdout，否则写 stderr。参数解析错误在 `--json` 时同样写 stdout 的结构化诊断（非 `--json` 由 Commander 写 stderr）。字段：

| 字段 | 含义 |
|---|---|
| `ok` | 固定 `false` |
| `humanRequired` | 退出码 2 时为 `true` |
| `code` | 具体错误码，如 `HUMAN_REQUIRED`、`LOGIN_REQUIRED`、`COVER_INVALID`、`DUPLICATE_SUBMISSION` |
| `exitCode` | 退出码 |
| `failedStage` | 失败阶段，如 `preflight`、`login`、`open`、`upload`、`fill`、`submit`、`post-check`、`queue` |
| `reason` | 具体原因 |
| `mayHaveSiteSideEffect` | 失败前是否可能已产生站点副作用 |
| `hint` | 给人看的下一步动作 |
| `details` | 可选附加字段，如队列条目号、留痕路径 |

禁止弹可见 Chrome 窗口、禁止绕过人机验证、禁止在退出码 2 下盲目循环重试。`login` 命令除外：它本来就是给人扫码用的显式登录入口。

### 2.18 `mcp` 补充参数

```
opsdeck mcp [--work-dir <path>] [--read-only]
```

- 未登录时走 `requireLogin` 快速退 2，不还原窗口、不弹可见窗口。
- 每次会话在 workDir 写会话级 `control.json`（kind `mcp`），记录账号、只读模式、调用日志路径、起止时间与结果。
- `--read-only` 只放行只读工具：`browser_snapshot`、`browser_take_screenshot`、`browser_console_messages`、`browser_network_requests`、`browser_generate_locator`、`browser_wait_for`；其余工具调用被拒绝并记录。

### 2.19 `upload` 与 `edit` 补充

`upload` 新增选项：

```
opsdeck upload <配置.toml> [--dry-run] [--force] [--draft-policy abort|discard]
```

- `--dry-run`：执行文字策略、封面核验与防重账本检查，不打开浏览器。
- `--force`：显式覆盖防重账本拦截；不绕过文字与封面核验。
- `--draft-policy`：本地未提交草稿弹窗策略，默认 `abort`；`discard` 会点「不用了」清空本地草稿列表，需显式选择。

`edit --cover` 在动浏览器前执行独立封面核验；`edit --desc` 在动浏览器前先按最宽松场景拦截，读取目标作品后按实际可见范围再检查一次。

## 5. 对接 Orca 定时任务

推荐让 Orca 定时任务在目标时段触发一次 `queue run --json`，由队列保证每条只消费一次：

1. 提前准备成片与配置：`opsdeck prepare ...`，再 `opsdeck queue add <配置...>`。
2. 在 Orca 创建定时自动化，prompt 让机器人执行：

   ```bash
   cd <opsdeck 目录> && node dist/cli/main.js queue run --json
   ```

3. 若条目是 `mode = "schedule"`，触发时间必须早于 `publish.at` 至少 5 分钟（例如 `at = "2026-12-02 12:00"` 在 `11:50` 触发）。
4. 按退出码处理：
   - 0：解析 JSON。`kind = "success"` 汇报作品号、状态与运行记录；`kind = "empty"` 安静结束。
   - 2：立即把诊断与 `hint` 报给主人；不要自动重试。若 `details.queuePaused = true`，队列已自动暂停，人工处理后显式执行 `opsdeck queue resume`；并发锁冲突不改变在途执行状态，稍后再触发即可。
   - 1：条目已标记 `failed`，队列不暂停；记录错误，等待人工修正或下次触发。
5. 每次触发只调用一次 `queue run`，不要在 shell 里循环重试。多个发布时段可创建多个 Orca 定时任务或在同一个自动化里只执行一次命令。

Orca 自动化示例（把 `<运营 bot 名>` 与 cron 时段换成实际值；模型沿用当前 bot 配置，不写死模型）：

```bash
orca automations create \
  --name "opsdeck 定时投稿" \
  --bot '<运营 bot 名>' \
  --trigger "50 11,17 * * *" \
  --prompt '在 opsdeck 仓库执行 node dist/cli/main.js queue run --json。按 opsdeck docs/cli.md 的退出码说明处理：0 汇报结果或安静结束；2 报告诊断并停止，不要重试；1 记录失败。'
```
