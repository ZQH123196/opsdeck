# 投稿配置

## 1. 形状

一次投稿的全部取值写在同一个 TOML 文件里。配置只放取值，不放操作步骤。

```toml
[account]
id = "main"

[files]
videos = ["/path/to/video.mp4"]
cover = "/path/to/cover.png"

[form]
title = "丰饶之主 第1章 有声书"
partition = "知识"
declaration = "含AI生成内容"
tags = ["有声书", "小说"]
description = """多行简介"""

[publish]
visibility = "self"
mode = "schedule"
at = "2026-12-02 12:00"

[upstream]
producer = "trans_app"
meta_file = "/abs/path/final_书名_singleImage_1-25.publish-meta.json"
video_file = "/abs/path/final_书名_singleImage_1-25.mp4"
book_name = "书名"
target_lang = "zh-Hans"
product_line = "tts-single"
chapter_start = 1
chapter_end = 25
tier = "S"
voice_gender = "男声"
meta_generated_at = "2026-12-28T12:00:00+08:00"
meta_sha256 = "<64 位十六进制 sha256>"
```

## 2. 字段

| 段 | 字段 | 必填 | 取值 |
|---|---|---|---|
| `[account]` | `id` | 否 | 账号标识，默认 `main`。对应专用 Chrome 的一个 profile |
| `[files]` | `videos` | 是 | 视频路径列表，恰好 1 个 |
| `[files]` | `cover` | 否 | 封面图路径。给了时提交前必须读到非空封面地址；不给时由站点从视频抽帧，不强制封面非空断言 |
| `[form]` | `title` | 是 | 标题，最多 80 字 |
| `[form]` | `partition` | 是 | 分区名，例如 `知识`。合法取值由页面可选清单决定 |
| `[form]` | `declaration` | 是 | 创作声明，例如 `含AI生成内容`。必须是页面给出的选项之一 |
| `[form]` | `tags` | 是 | 标签列表，最多 10 个，每个最多 20 字 |
| `[form]` | `description` | 否 | 简介，多行 |
| `[publish]` | `visibility` | 是 | `public` 或 `self` |
| `[publish]` | `mode` | 是 | `now` 或 `schedule` |
| `[publish]` | `at` | 条件 | `mode = "schedule"` 时必填。北京时间，形如 `2026-12-02 12:00` |
| `[upstream]` | 整段 | 否 | 上游 trans_app 溯源。由 `opsdeck prepare` 写入；旧配置可省略 |

## 3. 路径写法

1. 绝对路径原样使用。
2. 相对路径按配置文件所在目录解析。
3. `$HOME/` 开头按用户主目录解析。
4. `$OPSDECK_HOME/` 开头按状态根解析。

文件必须存在、是普通文件、非零字节。校验在读配置阶段完成，不等到上传。

## 4. 校验规则

| 规则 | 不满足时 |
|---|---|
| `videos` 恰好 1 个 | 退 2。多 P 投稿未实现 |
| 标题非空且不超过 80 字 | 退 2 |
| 标签去空白后非空且不重复 | 退 2 |
| 标签不超过 10 个，每个不超过 20 字 | 退 2 |
| `visibility` 是 `public` 或 `self` | 退 2 |
| 文字符合 `docs/content-policy.md` 对应场景词表 | 退 2。`upload --dry-run` 同样拦截 |
| 配置了封面时独立封面核验通过 | 退 2。未通过不启动浏览器；`cover` 可省略，但提交前页面 `coverUrl` 必须非空 |
| 源视频 + 账号 + 平台不在防重账本拦截状态 | 退 2。显式 `upload --force` 可覆盖 |
| `mode` 是 `now` 或 `schedule` | 退 2 |
| 定时时间晚于当前 5 分钟 | 退 2 |
| 定时时间不超过当前 15 天 | 退 2 |
| `partition` 与 `declaration` 在页面选项内 | 退 2。取值表由页面实测给出 |

配置字段的静态校验在动浏览器之前完成。分区与创作声明要跟页面选项比对：新版投稿页先选视频，表单与选项才挂载，所以选项核对发生在视频上传完成之后、填表与提交之前。取值不合法时不填表、不提交，但临时视频已经传到站点（未投递），因此该失败记为 `failedStage = "fill"`、`mayHaveSiteSideEffect = true`。提交前还会回读全部字段（含可见范围）并核对，任何一项不一致都不提交。`visibility = "self"` 的投稿投递后再读作品列表，必须读到该作品且 `postCheck.onlySelf = 1`；回读缺失或不为 1 都按需要人工处理，不重投。

## 5. 上游溯源段

`[upstream]` 只由 `opsdeck prepare` 生成，供事后核对投稿配置与 trans_app 定稿产物的对应关系：

| 字段 | 含义 |
|---|---|
| `producer` | 固定 `trans_app` |
| `meta_file` | `publish-meta.json` 绝对路径 |
| `video_file` | 成片绝对路径 |
| `book_name` / `target_lang` / `product_line` | 书名、目标语言、产品线 |
| `chapter_start` / `chapter_end` | 起止章节号 |
| `tier` / `voice_gender` | 评级与旁白声线 |
| `meta_generated_at` | 元数据生成时间 |
| `meta_sha256` | `publish-meta.json` 文件 sha256 |

## 6. 前置硬拦截与提交前核对

1. 加载配置时做静态字段校验，不启动浏览器。
2. 正式上传与 `--dry-run` 都执行文字策略、封面核验与防重账本检查；`--force` 只覆盖防重拦截，不绕过文字与封面规则。
3. 提交前回读全部表单字段：标题、简介、分区、创作声明、标签、可见范围、配置指定封面时的封面非空、定时开关与时间一致性。任一不一致不提交。
4. 遇到未提交草稿弹窗默认停止并退 2；确认可丢弃旧草稿时显式传 `--draft-policy discard`。
5. 任何需要人工的场景退 2，并输出结构化诊断；不做自动重试。
