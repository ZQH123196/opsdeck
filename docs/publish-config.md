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
```

## 2. 字段

| 段 | 字段 | 必填 | 取值 |
|---|---|---|---|
| `[account]` | `id` | 否 | 账号标识，默认 `main`。对应专用 Chrome 的一个 profile |
| `[files]` | `videos` | 是 | 视频路径列表，恰好 1 个 |
| `[files]` | `cover` | 否 | 封面图路径。不给时由站点从视频抽帧 |
| `[form]` | `title` | 是 | 标题，最多 80 字 |
| `[form]` | `partition` | 是 | 分区名，例如 `知识`。合法取值由页面可选清单决定 |
| `[form]` | `declaration` | 是 | 创作声明，例如 `含AI生成内容`。必须是页面给出的选项之一 |
| `[form]` | `tags` | 是 | 标签列表，最多 10 个，每个最多 20 字 |
| `[form]` | `description` | 否 | 简介，多行 |
| `[publish]` | `visibility` | 是 | `public` 或 `self` |
| `[publish]` | `mode` | 是 | `now` 或 `schedule` |
| `[publish]` | `at` | 条件 | `mode = "schedule"` 时必填。北京时间，形如 `2026-12-02 12:00` |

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
| `mode` 是 `now` 或 `schedule` | 退 2 |
| 定时时间晚于当前 5 分钟 | 退 2 |
| 定时时间不超过当前 15 天 | 退 2 |
| `partition` 与 `declaration` 在页面选项内 | 退 2。取值表由页面实测给出 |

配置字段的静态校验在动浏览器之前完成。分区与创作声明要跟页面选项比对：新版投稿页先选视频，表单与选项才挂载，所以选项核对发生在视频上传完成之后、填表与提交之前。取值不合法时不填表、不提交，但临时视频已经传到站点（未投递）。提交前还会回读全部字段（含可见范围）并核对，任何一项不一致都不提交。`visibility = "self"` 的投稿投递后再读作品列表，必须读到该作品且 `postCheck.onlySelf = 1`；回读缺失或不为 1 都按需要人工处理，不重投。
