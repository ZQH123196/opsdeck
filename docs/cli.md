# opsdeck 命令面

## 1. 约定

命令一律先校验参数，再动浏览器。参数不合法直接退 2，不启动 Chrome。

参数校验覆盖：数字参数必须是正整数，BV 号必须形如 `BV` 加 10 位字母数字，账号名必须匹配 `^[a-z0-9][a-z0-9_-]{0,31}$`。

只有 `upload` 支持预演：`--dry-run` 只校验配置，不动浏览器。其他写操作要么带全参数，要么不跑。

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
| 2 | 未登录、投稿配置不合法、分区或创作声明不在页面选项内、站点拒绝投稿、请求已发出但拿不到作品号 |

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
                        [--delete-match <片段>]
```

| 用法 | 行为 |
|---|---|
| `--read` | 只读，列出评论与条数 |
| `--text` | 发一条顶层评论 |
| `--text --pin` | 发完再置顶 |
| `--pin-match <片段>` | 不发送，只置顶正文含该片段的评论 |
| `--delete-match <片段>` | 删除正文含该片段的评论 |

删除与置顶只认第一个匹配。匹配不到退 2：需要人工确认评论是否已不在。

`--text` 会先过公开文字策略：只谈作品，不谈账号自己。命中禁用词退 2，不打开浏览器。见 `docs/content-policy.md`。

`--text` 遇到站点要求验证码时退 2：评论没有真正发出。

### 2.7 `reply`

在指定评论下回复。回复对象按正文片段匹配。

```
opsdeck reply <bvid> --match <片段> --text <正文>
```

正文同样先过公开文字策略。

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
