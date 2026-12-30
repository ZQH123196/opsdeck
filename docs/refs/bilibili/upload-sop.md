# B 站投稿标准操作规程

适用于 `opsdeck upload`。所有写操作走专用 Chrome 的浏览器界面，不调用非官方内部接口。

## 1. 输入产物前置清单

1. 视频：恰好 1 个本地文件，路径存在、是普通文件、非零字节。站点推荐 MP4 / MOV / MKV。
2. 封面：可选。必须使用成品带标题封面 `image-gen/<书名>/cover_<lang>_titled.png`。该文件已含书名大字、分类标签与左上角角标，本身是 PNG。
   - 禁止使用 `final-video/.../cover_<lang>.*` 无字背景底图。
   - B 站封面弹窗只接受 PNG 或 JPEG，不接受 `.webp`。无字底图可能是 `.webp`，成品带标题封面是 PNG。
   - 投稿前运行 `opsdeck verify-cover <封面>`，按 [独立封面核验](../../cover-verification.md) 完成来源、格式尺寸与画面目检；`upload` 也在动浏览器前自动核验并把结果写入运行记录；未通过不得进入投稿。
   - 配置里填封面时，提交前页面封面必须非空，否则退 2 停止提交；配置里不填封面时由站点从视频抽帧，不强制做封面非空断言。
3. 投稿配置 TOML：取值写在文件里，不写操作步骤。
   - `[account] id`：账号标识，默认 `main`。
   - `[files] videos`：绝对路径或相对配置文件路径。只放 1 个。
   - `[files] cover`：可选，成品带标题封面路径（`image-gen/<书名>/cover_<lang>_titled.png`，PNG / JPEG）。
   - `[form] title`：非空，最多 80 字。公开稿件的文字遵守公开文字策略。
   - `[form] partition`：必须是页面分区选项之一。
   - `[form] declaration`：必须是页面创作声明选项之一。
   - `[form] tags`：至少 1 个，最多 10 个，每个最多 20 字，不重复。
   - `[form] description`：可选多行文本。
   - `[publish] visibility`：`self` 或 `public`。内部核验只能用 `self`；改成 `public` 需要主人明确批准。
   - `[publish] mode`：`now` 或 `schedule`。`schedule` 时 `at` 是北京时间，晚于当前 5 分钟且不超过 15 天。

## 2. 标准执行顺序

1. 检查专用 Chrome 与登录态。

   ```bash
   pnpm dev doctor
   ```

   - 退出码 0 才继续。
   - 退出码 2 且登录态失败：立即停止上传，上报需要人工扫码登录。不要反复重试。
   - 首次在干净的专用 Chrome 上运行时，端口检查可能先报 FAIL，随后登录检查才启动 Chrome。再运行一次 `doctor` 确认全部通过。

2. 完成独立封面核验：

   ```bash
   pnpm dev verify-cover <封面.png>
   ```

   - 确认封面来自 `image-gen/<书名>/cover_<lang>_titled.png`，不是 `final-video/.../cover_<lang>.*` 无字底图，不是 `.webp`。
   - 检查 PNG / JPEG 格式、尺寸与画面：书名标题清晰可见，无缺字、无裁切遮挡。
   - 独立命令的核验结果自动落盘留痕；投稿运行记录里保存 `coverVerification`；未通过不得进入投稿。

3. 校验投稿配置，不动浏览器。

   ```bash
   pnpm dev upload <配置.toml> --dry-run
   ```

   - 退出码 2：改配置，不进入上传。

4. 核对配置硬底线。

   - 内部核验必须 `visibility = "self"`。
   - 标题、简介与标签按可见范围执行分场景文字策略（见 `docs/content-policy.md`）；自测稿件可标明「测试稿件」。
   - 配置未通过文字、封面或防重账本检查时直接退 2，不打开浏览器。

5. 执行上传。

   ```bash
   pnpm dev upload <配置.toml>
   ```

   流程顺序：

   1. 检查登录态，未登录退 2。
   2. 打开专用 Chrome 的投稿页，新标签页后台运行，窗口不弹出。
   3. 如果出现「本地浏览器存在 N 个未提交的视频」弹窗：默认策略 `abort` 立即退 2 并上报。确认草稿都是旧测试后，显式传 `--draft-policy discard` 清空本地草稿列表；不确定来源时停下来上报。
   4. 选择视频文件，等待上传完成。
   5. 读取页面分区与创作声明选项，核对配置取值。
   6. 依次填写标题、简介、创作声明、分区、标签（先清推荐标签再添加自定义标签）、可见范围、封面、定时。
   7. 提交前回读全部字段并核对：标题、简介、分区、创作声明、标签、可见范围、配置指定封面时的封面非空、定时开关与时间一致性；任何一项不一致都不提交。
   8. 提交并抓取提交请求与应答，读取 `bvid`，在作品列表核对；自见稿件断言读到该作品且 `postCheck.onlySelf = 1`，回读缺失或不等于 1 都立即按需要人工处理。
   9. 在运行目录落 `record.json` 与 `control.json`。

6. 回读核验。

   ```bash
   pnpm dev video <bvid> --json
   pnpm dev stats --recent 5
   ```

   - 确认作品已生成 BV 号，标题与配置一致。
   - 仅自己可见的判据：`record.json` 的 `postCheck.onlySelf = 1`，或创作中心作品列表显示「仅自己可见」。
   - 对外链接：`https://www.bilibili.com/video/<bvid>`。仅自己可见期间，主人登录创作中心后台直接核验。
   - 运行记录：`~/.opsdeck/runs/publish/<stamp>/record.json`。
   - 控制文件：同目录 `control.json`，格式见 [control-file.md](../../control-file.md)。

7. 留痕检查。

   - 需要带完整 opsdeck commit 的控制文件时，先用 `pnpm build`，再运行 `node dist/cli/main.js upload <配置.toml>`。`pnpm dev` 运行源码，`control.json` 的 `producer.commit` 为 `null`。
   - 不把 cookie、凭据、请求头或签名参数写进 配置、报告或仓库。

## 3. 投稿配置模板

```toml
[account]
id = "main"

[files]
videos = ["/absolute/path/video.mp4"]
cover = "/absolute/path/image-gen/书名/cover_zh-Hans_titled.png"

[form]
title = "书名 第1章"
partition = "知识"
declaration = "含AI生成内容"
tags = ["小说", "成长"]
description = """第一段简介。

第二段简介。"""

[publish]
visibility = "self"
mode = "now"
```

## 4. 退出码与处理

| 码 | 含义 | 处理 |
|---|---|---|
| 0 | 投递成功并拿到 BV 号 | 回读核验，保存记录与控制文件路径 |
| 1 | 页面操作失败，可重试 | 看 `record.json` 的 `error` / `errorCode`，修正后重试 |
| 2 | 需要人工 | 停止自动重试，按原因处理 |

退出码 2 的常见原因与处理：

| 原因 | 处理 |
|---|---|
| 未登录或登录超时 | 主人扫码登录；未批准前停止上传 |
| 平台不支持或找不到 Chrome | 检查 WSL2 与 Windows Chrome |
| 投稿配置不合法 | 改 TOML，重新 `--dry-run` |
| 分区或创作声明不在页面选项内 | 用报错信息里的可选值更新配置 |
| 站点拒绝投稿 | 读结构化诊断里的 `reason` 与 `hint`；确认是否已投递后再处理 |
| 文字/封面/防重账本拦截 | 按诊断修正；封面与文字不可用 `--force` 绕过；确认重投才用 `--force` |
| 本地未提交草稿弹窗 | 确认草稿来源后用 `--draft-policy discard`，或人工处理 |
| 提交请求已发出但没拿到作品号 | 先到创作中心核对是否已投递，不要直接重投 |
| 可见范围回读不一致 | 不提交，检查页面与配置后重试 |
| 投递后作品列表没读到或 `onlySelf` 不是 1 | 立即到创作中心核对，停止重试并上报 |

## 5. 人工介入点

1. 登录态失效：需要人在专用 Chrome 里扫码登录。
2. 本地未提交视频弹窗：当前需要人确认草稿来源后再选「继续编辑」或「不用了」。
3. 封面来源或格式不合法：成品带标题封面是 `image-gen/<书名>/cover_<lang>_titled.png`（PNG）。误选 `final-video/.../cover_<lang>.*` 无字底图或 `.webp` 时，改选成品封面，不要把无字底图转格式后使用。
4. 封面画面目检（书名标题、无缺字裁切、分类角标与语言一致）由运营人员按 [cover-verification.md](../../cover-verification.md) 人工确认；结构与来源项已自动化，未通过不得投稿。
5. 需要公开投稿：必须由主人明确批准并把 `visibility` 改为 `public`。
6. 退出码 2 时：按结构化诊断的 `hint` 处理；队列条目自动暂停，不消费后续条目，不要循环重试。
