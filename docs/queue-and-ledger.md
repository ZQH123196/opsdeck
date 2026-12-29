# 投稿防重账本与定时排期队列

## 1. 一句话

本地持久化两份状态：防重账本 `~/.opsdeck/ledger.json` 与排期队列 `~/.opsdeck/queue.json`（受 `OPSDECK_HOME` 覆盖）。两者都以「平台 + 账号 + 源视频文件 sha256」作为防重主键。

## 2. 防重规则

- 主键：`bilibili:<account>:<sha256(video)>`。
- 会阻止再次投稿的状态：`pending`、`scheduled`、`published`、`human_required`，以及 `failed` 但 `mayHaveSiteSideEffect = true` 的条目。
- `opsdeck upload`、`opsdeck queue add`、`opsdeck queue run` 共用同一套账本口径；`queue run` 在执行前会再次按账本复查防重，命中则退 2 并暂停队列。
- 显式 `--force` 才允许覆盖拦截；`--force` 不绕过文字策略与封面核验。
- 账本不含 cookie、凭据或站点会话信息。

## 3. 条目状态

| 状态 | 含义 |
|---|---|
| `pending` | 已入队，等待触发 |
| `scheduled` | 投稿成功且配置为定时发布 |
| `published` | 投稿成功且配置为立即发布 |
| `human_required` | 执行时退 2，需要人工处理；队列自动暂停 |
| `failed` | 业务失败（退 1）；队列不暂停 |

队列条目另外记录 `id`、`configPath`、`videoPath`、`videoSha256`、`title`、`visibility`、`publishMode`、`scheduleAt`、`forced`、`startedAt`、`finishedAt`、`bvid`、`runDir`、`failedStage`、`mayHaveSiteSideEffect`、`errorCode`、`error`、`hint`、`createdAt`、`updatedAt`。账本条目另记 `previous`（上一次状态、BV 号、运行目录与更新时间），供 `--force` 覆盖后追溯。

## 4. 命令

```bash
opsdeck queue add <publish.toml|video|publish-meta.json> [...] [--force]
opsdeck queue list [--json]
opsdeck queue next [--json]
opsdeck queue run [--dry-run] [--json]
opsdeck queue resume [--json]
opsdeck ledger [list] [--json]
opsdeck ledger check <publish.toml|video|publish-meta.json> [--force] [--json]
```

- `queue add`：批量入队。输入为成片视频或 `publish-meta.json` 时，读取同目录 `<videoStem>.publish.toml`（由 `opsdeck prepare` 生成）。全部输入先校验，再统一写账本与队列；任一失败整批不入队。显式 `--force` 会把同主键未执行的旧 `pending` 条目标为 `failed`（`SUPERSEDED`，未执行），新条目记为 `forced = true`，并在账本 `previous` 保留旧状态、BV 号与运行目录；若同主键旧条目 `startedAt` 非空仍为 `pending`（上次未收尾），`--force` 直接退 2 拒绝覆盖，需先核对站点并人工处理/收尾后 `queue resume`。
- `queue next`：只查看最早 `pending` 条目，不消费。
- `queue run`：非交互单次触发。每次只处理一条 `pending`；执行期间写队列锁文件并记录 `startedAt`，成功回写状态、BV 号、运行记录路径与账本。执行前再次复查防重账本；上次未收尾（`startedAt` 非空但仍是 `pending`）或账本命中重复按退 2 处理，当前/遗留条目标为 `human_required`，暂停整个队列；并发触发遇到活锁直接退 2，不打断在途执行、不改队列状态。`--dry-run` 只校验下一条配置、前置条件与防重账本，不执行投稿、不改状态；遇未收尾条目或活锁同样退 2。
- `queue resume`：人工处理告警后恢复；不会自动重试 `human_required` 条目。需要重投时重新 `prepare`（如源视频变化）并用 `queue add --force` 入队。

## 5. 对接 Orca 定时任务

推荐由 Orca 定时任务按发布时段触发一次 `queue run --json`，由队列本身保证不重复消费：

```bash
cd <opsdeck 目录> && node dist/cli/main.js queue run --json
```

创建 Orca 自动化（模型沿用当前 bot 配置，不写死模型）：

```bash
orca automations create \
  --name "opsdeck 定时投稿" \
  --bot '<运营 bot 名>' \
  --trigger "50 11,17 * * *" \
  --prompt '在 opsdeck 仓库执行 node dist/cli/main.js queue run --json。按 opsdeck docs/cli.md 的退出码说明处理：0 汇报结果或安静结束；2 报告诊断并停止，不要重试；1 记录失败。'
```

处理口径：

| 退出码 | 行为 | 自动化动作 |
|---|---|---|
| 0 | `success` 或 `empty` | 汇报作品号/状态或安静结束 |
| 1 | 条目 `failed`，队列不暂停 | 记录错误，等待下次触发 |
| 2 | 当前条目 `human_required` 且队列暂停；或并发锁冲突/尚未暂停的 dry-run 拦截 | 转发结构化诊断与 `hint`，停止重试；人工处理后 `queue resume`。并发锁冲突不改变在途执行状态，稍后再触发即可 |

注意：

1. 每次触发只执行一次 `queue run`，不要用 shell 循环重试。
2. `publish.mode = "schedule"` 时，触发必须早于 `publish.at` 至少 5 分钟，否则配置校验会在执行期退 2。例如 `at = "2026-12-02 12:00"` 应在 `11:50` 触发，不要在 `12:00` 才触发。
3. 需要按多个时段发布时，使用多个 Orca 定时任务或在队列中排好 `publish.at`。
4. 自动运营必须遵守公开文字策略与封面核验；`visibility = "public"` 需主人明确批准。
5. 同步/更新账本文件时可读 `ledger check`，不要手工改写 JSON。
