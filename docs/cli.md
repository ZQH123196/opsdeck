# opsdeck 命令面

## 1. 约定

命令一律先校验参数，再动浏览器。参数不合法直接退 2，不启动 Chrome。

写操作支持预演：`--dry-run` 只校验配置，不动浏览器。

全局选项：

| 选项 | 默认 | 含义 |
|---|---|---|
| `--account <name>` | `main` | 账号标识。对应专用 Chrome 的一个 profile |
| `--json` | 关 | 以 JSON 输出结果，便于 agent 解析 |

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
| 1 | 页面操作失败 |
| 2 | 投稿配置不合法，或投递后被站点拒绝 |

### 2.5 `edit`

改指定作品的简介与封面，保存后回读核对。

```
opsdeck edit <bvid> [--desc <文本>] [--desc-file <文件>] [--cover <图片>]
```

`--desc` 与 `--desc-file` 二选一。不给任何参数时只报告当前取值。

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

删除与置顶只认第一个匹配。匹配不到退 1。

### 2.7 `reply`

在指定评论下回复。回复对象按正文片段匹配。

```
opsdeck reply <bvid> --match <片段> --text <正文>
```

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
opsdeck tui
```
