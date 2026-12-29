# 独立封面核验

## 1. 定位

独立封面核验是投稿前的独立前置能力，由 `opsdeck verify-cover` 执行。
`upload`、`edit --cover`、`prepare`、`queue add` 同样接入核验；未通过不得进入投稿。

- 核验对象：本次投稿配置指定的封面文件。
- 核验时机：生成或加载投稿配置之后、打开浏览器之前。
- 判据：未通过封面核验退 2，零站点副作用。

## 2. 封面来源

1. 成品带标题封面位于 `apps/server/tmp/image-gen/<书名>/cover_<lang>_titled.png`（实际落点按 trans_app 运行目录）。例如 `大泼猴/cover_zh-Hans_titled.png`、`丰饶之主/cover_zh-Hans_titled.png`。
2. `apps/server/tmp/final-video/tts-single/<书名>/<lang>/singleImage/cover_<lang>.{png,webp}` 是视频合成用的无字背景底图，不是成品封面。路径命中 `final-video/.../cover_*` 一律拒绝。
3. 投稿配置 `files.cover` 必须指向 `image-gen/<书名>/cover_<lang>_titled.png`，或同名成品封面副本 `cover_<lang>_titled.{png,jpg,jpeg}`。扩展名 `.webp` 一律拒绝。
4. 背景：2026-12-24 曾把 `final-video/.../cover_zh-Hans.png` 当作封面投稿，导致稿件缺书名标题。同期误以为成品封面是 `.webp`，实际 `.webp` 是无字底图，成品带标题封面是 PNG。

## 3. 自动化核验内容

| 维度 | 自动判据 |
|---|---|
| 来源 | 拒绝 `final-video/.../cover_*`；文件名必须是 `cover_<lang>_titled.png/jpg/jpeg`；`image-gen/<书名>/...` 或同名成品副本均接受 |
| 格式 | 读文件头；只接受 PNG 或 JPEG；扩展名与文件头一致；拒绝 WebP |
| 像素尺寸 | 能读出宽高；宽 ≥640、高 ≥360；文件非空 |
| 纵横比 | 16:9 或 4:3，容差 2% |
| 落盘留痕 | 记录源路径、文件大小、sha256、格式/尺寸/比例、检查项、核验时间、核验者与总判定 |

画面项（书名标题清晰可见、无缺字/乱码/裁切遮挡、分类标签与角标完整、与书名语言一致）当前不在自动化范围内；`visualReview` 字段如实标注 `automated: false`，由运营人员目检。结构与来源判据全部通过才算 `ok = true`。

## 4. 命令与留痕

```bash
opsdeck verify-cover <封面路径>
opsdeck verify-cover <封面路径> --record /path/to/record.json --json
```

- 独立命令 `verify-cover` 每次核验都写 JSON 留痕；缺省落在 `~/.opsdeck/cover-verifications/<stamp>.json`（受 `OPSDECK_HOME` 覆盖）。
- `upload`、`edit --cover`、`prepare` 在流程前置校验中接入同一套核验；结果写入对应运行记录/命令输出的 `coverVerification` 字段（`upload`/`edit` 的 `record.json`、`prepare` 的 JSON 输出），不额外生成 `cover-verifications/` 文件。`queue add` 复用同一套前置核验，但只在失败时阻断入队，不单独落 `coverVerification` 字段。
- 通过退 0，失败退 2 并输出结构化 JSON 诊断（含 `failedStage`、`reason`、`mayHaveSiteSideEffect: false`、`hint`；独立命令另含留痕路径）。
- `upload --dry-run` 与真实 `upload` 都在动浏览器前执行封面核验；`edit --cover` 在登录前执行；失败直接停止。

## 5. 验收要求

1. 独立命令 `opsdeck verify-cover` 可单独运行，不混在投稿填表步骤里。
2. 来源不合法（尤其 `final-video/.../cover_*`）时直接失败。
3. 格式不支持、读不出尺寸或文件为空时直接失败。
4. 独立 `verify-cover` 每次核验都写入 JSON 留痕；`upload`/`edit`/`prepare` 在运行记录或命令输出中保存 `coverVerification`（含核验时间与文件摘要）；`queue add` 复用核验并在失败时阻断入队。
5. 画面项人工目检不通过时不得进入投稿；运营侧负责维护判据与复核。
