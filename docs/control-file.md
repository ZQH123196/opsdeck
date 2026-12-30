# 写操作控制文件

## 1. 一句话

每次写操作在本次运行目录里落一份 `control.json`：记录什么时间、由哪个版本的 opsdeck（完整 commit）、在什么环境、用什么参数、对哪些源产物做了这次操作。
它只留在本机，不上传站点，不改变站点上的任何公开文字。

## 2. 落点与运行记录的衔接

运行目录在状态目录下（默认 `~/.opsdeck/`，可用 `OPSDECK_HOME` 覆盖）：

```
~/.opsdeck/runs/<kind>/<stamp>/
  record.json   # 既有运行记录：取值、各步耗时、站点响应、结果
  control.json  # 本次控制文件：溯源信息
```

- `kind`：`publish`、`edit`、`comment`、`reply`，与命令面四个写操作流程一一对应；`mcp` 用于 MCP 会话级控制文件。
- `stamp`：北京时间 `YYYYMMDD-HHmmss` 加毫秒尾数，同一秒两次运行不互相覆盖。
- `control.json` 与 `record.json` 同目录生成。`record.json` 新增字段：
  - `controlFile`：本次 `control.json` 的绝对路径。
  - `controlError`：控制文件生成失败时的原因；成功为 `null`。控制文件失败不阻断写操作，也不覆盖业务错误，`record.json` 照常落盘。
  - 投稿/编辑等记录还带 `failedStage` 与 `mayHaveSiteSideEffect`，失败时标注阶段与是否可能已有站点副作用。
- MCP 会话控制文件写在本次 `--work-dir` 下（缺省 `~/.opsdeck/mcp/serve/<stamp>/control.json`），与 `calls.jsonl` 同目录；`kind = "mcp"`，`params` 含 `account`、`workDir`、`readOnly`、`callsLogPath`、`failedStage`、`mayHaveSiteSideEffect`。
- 命令的 `--json` 输出沿用运行记录对象，因此也会带 `controlFile`。

覆盖范围：

- 命令面四个写操作流程（`upload`、`edit`、`comment`、`reply`）都会落控制文件。
- `comment --read` 是纯读诊断，只落 `record.json`，不落写操作 `control.json`；`record.controlFile` 为 `null`。
- 内嵌 MCP 灵活路径：命令内部的 `OPSDECK_MCP=1` 仍只在对应运行目录落调用日志；独立 `opsdeck mcp` 子命令会落会话级 `control.json`。

## 3. 格式（schemaVersion 1）

```json
{
  "schemaVersion": 1,
  "kind": "publish",
  "generatedAt": "2026-12-16T12:00:43+08:00",
  "operation": {
    "startedAt": "2026-12-16T12:00:00+08:00",
    "finishedAt": "2026-12-16T12:00:42+08:00",
    "seconds": 42,
    "ok": true,
    "error": null,
    "errorCode": null
  },
  "producer": {
    "name": "opsdeck",
    "version": "0.1.0-dev.0",
    "commit": "ee198d2e2d750012f6bf54d42a34945c52cc2a38",
    "commitTime": "2026-12-05T03:08:59+08:00",
    "builtAt": "2026-12-16T07:37:07+08:00",
    "dirty": false,
    "source": "build"
  },
  "environment": {
    "platform": "linux",
    "arch": "x64",
    "osRelease": "6.6.87.2-microsoft-standard-WSL2",
    "wsl": true,
    "wslDistro": "Ubuntu",
    "node": "v22.17.0",
    "chrome": "Chrome/158.0.0.0"
  },
  "params": {
    "source": "/abs/path/example.toml",
    "account": "main",
    "videos": ["/abs/path/video.mp4"],
    "cover": "/abs/path/cover.png",
    "title": "标题",
    "partition": "知识",
    "declaration": "含AI生成内容",
    "tags": ["有声书"],
    "description": "简介",
    "visibility": "self",
    "publishMode": "now",
    "scheduleAt": null
  },
  "sources": [
    {
      "role": "publish-config",
      "path": "/abs/path/example.toml",
      "fileName": "example.toml",
      "exists": true,
      "sizeBytes": 812,
      "modifiedAt": "2026-12-16T11:00:00+08:00",
      "sha256": "…64 位十六进制…",
      "upstreamControl": null
    },
    {
      "role": "video",
      "path": "/abs/path/final_ch1.mp4",
      "fileName": "final_ch1.mp4",
      "exists": true,
      "sizeBytes": 1048576,
      "modifiedAt": "2026-12-15T10:00:02+08:00",
      "sha256": "…64 位十六进制…",
      "upstreamControl": {
        "path": "/abs/path/final_书名_now_1-30.xml",
        "fileName": "final_书名_now_1-30.xml",
        "sha256": "…64 位十六进制…",
        "provenance": {
          "schemaVersion": 1,
          "producer": "trans_app",
          "commit": "…40 位十六进制…",
          "commitDate": "2026-12-15T09:00:00+08:00",
          "commitStatus": "resolved",
          "generatedAt": "2026-12-15T10:00:00+08:00",
          "environment": {
            "os": { "platform": "linux", "release": "6.6.87.2-microsoft-standard-WSL2", "arch": "x64" },
            "runtime": { "name": "node", "version": "v22.17.0" },
            "tools": { "ffmpeg": "7.1" }
          },
          "parameters": { "model": "doubao" }
        }
      }
    }
  ],
  "run": {
    "recordFile": "record.json",
    "controlFile": "control.json"
  }
}
```

### 3.1 `producer`：opsdeck 版本与 commit

| 字段 | 含义 |
|---|---|
| `version` | `package.json` 的版本 |
| `commit` | 完整 40 位 commit SHA；未固化时为 `null` |
| `commitTime` | 该 commit 的提交时间；未固化时为 `null` |
| `builtAt` | 构建固化时间；未固化时为 `null` |
| `dirty` | 构建时工作区是否有未提交改动；未知为 `null` |
| `source` | `build`：读到了构建期固化的 `dist/build-info.json`；`unstamped`：从源码直接运行 |

口径与 trans_app 一致：**运行期不读 `.git`**。

- `pnpm build` 在 tsc 之后运行 `scripts/write-build-info.mjs`，把 `version`、完整 `commit`、`commitTime`、`builtAt`、`dirty` 写入 `dist/build-info.json`。`dist/build-info.js` 运行时只读这份文件。
- 从源码直接运行（`pnpm dev`、vitest）时没有 `dist/build-info.json`，记 `source: "unstamped"` 且四个字段为 `null`，不猜、不编造。
- `dirty: true` 表示构建时工作区有未提交改动；`commit` 仍然只是 HEAD 的完整 SHA。

### 3.2 `environment`：运行环境

| 字段 | 含义 |
|---|---|
| `platform` / `arch` | `process.platform` / `process.arch` |
| `osRelease` | 内核 release |
| `wsl` / `wslDistro` | 是否 WSL 与发行版名（取自环境变量 `WSL_DISTRO_NAME`，缺失为 `null`），非 WSL 为 `false` / `null` |
| `node` | Node 版本（`process.version`） |
| `chrome` | 浏览器版本，取自本账号专用 Chrome 的 CDP `/json/version` 的 `Browser` 字段；读不到为 `null` |

### 3.3 `params`：本次参数/配置摘要

按写操作类型记录命令面的输入摘要：

| kind | 字段 |
|---|---|
| `publish` | 投稿配置摘要：`source`、`account`、`videos`、`cover`、`title`、`partition`、`declaration`、`tags`、`description`、`visibility`、`publishMode`、`scheduleAt`、`upstream` |
| `edit` | `bvid`、`account`、`description`、`cover` |
| `comment` | `bvid`、`account`、`text`、`readOnly`、`pin`、`pinMatch`、`delete`、`deleteMatch`、`rpid` |
| `reply` | `bvid`、`account`、`match`、`rpid`、`text` |

脱敏口径（与 trans_app provenance 的敏感键判定一致）：

- 键名按 camelCase / snake_case / kebab-case 拆词后比对；词命中 `cookie`、`token`、`csrf`、`secret`、`password`、`passwd`、`credential`、`credentials`、`authorization`、`session`，或紧凑键名命中 `apikey`、`secretkey`、`accesskey`、`privatekey`、`clientsecret`、`sessdata` 的值一律写成 `"***"`。
- `maxOutputTokens`、`chunkMaxTokens`、`tokenizer` 等合法参数不误判。
- 字符串里 URL 查询串（`?` 或 `&` 之后）的签名参数 `csrf` / `w_rid` / `wts` / `b_wet` / `t` 的值替换成 `***`；普通正文里的同形文本不改。
- 控制文件不写 cookie、凭据、请求头与站点会话信息。

### 3.4 `sources`：源产物与上游溯源

每个源文件一条：

| role | 来源 |
|---|---|
| `publish-config` | 投稿配置 TOML 本身 |
| `video` | 上传的视频文件 |
| `cover` | 投稿封面或编辑替换的封面 |

字段：`path`（绝对路径）、`fileName`、`exists`、`sizeBytes`、`modifiedAt`（北京时间）、`sha256`（流式算，不整段读入内存）、`error`（存在性问题时说明原因）、`upstreamControl`（上游控制文件引用，没有为 `null`）。

**上游控制文件引用**：用于把 opsdeck 的这次操作与 trans_app 产出该源产物的那次构建关联起来。上游约定以 trans_app 已合并的定稿为准：

- 统一溯源块字段（控制文件顶层 `provenance`，或 XML `<Provenance>` 的 CDATA 内 JSON）：

  ```json
  {
    "schemaVersion": 1,
    "producer": "trans_app",
    "commit": "<完整 40 位 SHA> 或 null",
    "commitDate": "<ISO-8601 带偏移> 或 null",
    "commitStatus": "resolved 或 unavailable",
    "generatedAt": "<+08:00 ISO>",
    "environment": {
      "os": { "platform": "…", "release": "…", "arch": "…" },
      "runtime": { "name": "…", "version": "…" },
      "tools": { "…": "…" }
    },
    "parameters": { "…": "本次实际配置/参数，已脱敏" }
  }
  ```

  `commitStatus = "unavailable"` 时 `commit` 与 `commitDate` 必须为 `null`。trans_app 的落点包括：成片同目录同名 `.xml`（`final_<书名>_<模式段>_<起章>-<止章>.xml`）的 `<Provenance>` 元素；`manifest.json`（如 `<manifestRoot>/final-video/<productLine>/<bookName>/manifest.json`）；封面 `<image_gen>/<bookName>/_prompt/cover_base.json` 顶层 `provenance`；其余控制文件（`pipeline-trace.jsonl`、`controlFile.jsonc`、`<新书名>.jsonc`、`index.jsonc`、`.geom.json`、`.segments.json` 等）也带同一块。旧产物可能没有 `provenance`。

- opsdeck 查找顺序（只读，从近到远）：
  1. 源文件同目录同名 `<去扩展名>.xml` 的 `<Provenance>` CDATA（成片说明）。
  2. 源文件同目录：`<源文件名>.control.json`、`<去扩展名>.control.json`、`control.json`、`control.jsonc`、`manifest.json`、`_prompt/cover_base.json`。
  3. 源文件所在目录向上最多三级的 `manifest.json` 与 `_prompt/cover_base.json`（例如真实布局封面 `<image_gen>/<bookName>/cover_<语言>.png` 对应 `<image_gen>/<bookName>/_prompt/cover_base.json`）。
- 解析口径：JSON/JSONC 支持 `//`、`/* */` 注释与尾逗号；XML 读 `<Provenance>` 元素。
  - 顶层 `provenance` 对象或 XML CDATA 必须是 trans_app 定稿形状：`schemaVersion = 1`、`producer = "trans_app"`、`commitStatus` 为 `resolved` / `unavailable`、`generatedAt` 为字符串、`environment` 与 `parameters` 为对象、`commit` 为完整 40 位小写 SHA 或 `null`、`commitDate` 为字符串或 `null`；`resolved` 必须有 commit，`unavailable` 时 commit 与 commitDate 必须为 `null`。命中后**整体引用**该对象（保留全部字段）。
  - 顶层散字段（旧/其他格式）只在同时有完整 40 位 commit（`commit` 或 `commitSha`）与日期字段（`generatedAt` / `producedAt` / `commitDate` / `createdAt` / `date`）时按已知键摘取；只有时间戳或只有 `trace` 对象的文件不认。
  - 普通 JSON/XML（例如带 `generatedAt` 的普通 `manifest.json`）不会被当成上游控制文件，返回 `null`。
  - 命中的文件记 `path`、`fileName`、`sha256` 与摘出的 `provenance`（同样脱敏）。
- 已知边界：`manifest.json` 与 `cover_base.json` 的根目录可能与成片/图片存储根目录不同，opsdeck 只在源文件同目录与祖先目录里找。如果源文件被复制到别的目录（例如成片模式目录里的封面调试副本 `cover_<语言>.<ext>`），可能找不到对应上游控制文件，`upstreamControl` 如实为 `null`，不猜。

## 4. 不做什么

- 控制文件只写本机状态目录，不进入站点上传内容，也不改变 `docs/content-policy.md` 的公开文字策略。
- 不记录 cookie、凭据、请求头或会话信息。
- 运行期不读 `.git`，不把未固化构建伪装成某个 commit。
- 不阻塞业务：控制文件生成失败只写 `record.json` 的 `controlError`。

## 5. 已知限制

- MCP 灵活路径（`OPSDECK_MCP=1`）的写入不经过流程层，不落 `control.json`，只落 MCP 调用日志（`docs/adr/0002-embed-playwright-mcp.md`）。
- 源文件在操作结束后才计算校验摘要；操作期间源文件被改写时，摘要反映的是操作结束时的内容。
- `sha256` 是收尾阶段同步流式读取；CLI 单进程无并发请求，但超大视频会让收尾短暂等待，不影响已完成的站点操作结果。
- `chrome` 版本通过调试端口读取；端口不可达时为 `null`，不阻断记录。
- 未固化构建（`pnpm dev`）的 `producer.commit` 为 `null`；要带 commit 溯源请使用 `pnpm build` 后的 `dist/cli/main.js`。

## 6. 验证

单测覆盖：

- `src/state/control-file.spec.ts`：字段完整性、未固化构建如实留空、参数脱敏、源文件摘要与缺失处理、上游控制文件查找与 JSONC 解析。
- `src/state/run-record.spec.ts`：同目录落 `record.json` + `control.json`、`record.controlFile` 回指、控制文件失败不阻断运行记录。
- `src/build-info.spec.ts`：固化信息读取、缺文件标 `unstamped`、非法/短 SHA 不冒充完整 SHA、损坏 `build-info.json` 直接抛错、`write-build-info.mjs` 在无 git/干净/dirty 下的输出。
- `src/flows/control-input.spec.ts`：四个写操作的控制文件输入摘要与源产物列表。
