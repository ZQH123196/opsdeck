# 页面模型

## 1. 形状

每个页面一份模型。模型只回答两件事：这个页面上有哪些字段，怎么写、怎么读。

字段的写法固定三步：

1. 用选择器定位。
2. 写入取值。
3. 立刻回读。回读与期望不一致即失败，不继续下一步。

模型不读投稿配置。取值由流程层传进来。

## 2. 投稿页

站点把投稿页实现在一个 Vue 2 微应用里。三类控件各有各的写法。

| 控件类型 | 字段 | 写法 |
|---|---|---|
| 原生输入框 | 标题 | 原生 setter 加 input 事件 |
| 富文本编辑器 | 简介 | 聚焦后全选，再走 CDP 插入文本 |
| 自定义组件 | 标签 | 先清理推荐标签，再键盘回车添加；失败改调 `setCustomTag` 并检查结果 |
| 自绘控件 | 创作声明、分区、可见范围 | 点节点，或直接改组件状态 |
| 弹窗向导 | 封面 | 选图、裁 4:3、同步 16:9，点两次「完成」 |
| 表单字段 | 定时 | 打开开关，写表单的秒级时间戳 |

### 2.1 字段与选择器

| 字段 | 选择器 | 回读 |
|---|---|---|
| 视频文件输入 | `.bcc-upload-wrapper input[type=file]` | 上传进度与作品卡片 |
| 标题 | `input[placeholder="请输入稿件标题"]` | 表单 `title` |
| 简介 | `.desc-container .ql-editor` | 表单 `desc` |
| 标签输入 | `input[placeholder="按回车键Enter创建标签"]` | 标签块文本集合 |
| 草稿弹窗 | `.entrance-tip`（文案「本地浏览器存在 N 个未提交的视频」） | 显式探测；默认停止退 2 |
| 标签块 | `.label-item-v2-container` | 同上 |
| 创作声明组件 | `.statement-content .bcc-select` | 组件 `selectedLabel` |
| 创作声明项 | `.statement-content li` | 同上 |
| 分区组件 | `.video-human-type` | 组件 `selected.name` 与 `$props.value` |
| 分区面板入口 | `.select-controller` | 点击后读 `.select-container` 组件 `$data.dropComp` |
| 分区下拉组件 | `.select-container` | 组件 `$data.dropComp`（面板是否打开） |
| 分区项 | `.drop-list-v2-item[title="<分区名>"]` | 组件 `selected.name` |
| 可见范围 | `.vu-only-self .check-radio-v2-container` | 选项内 `.check-radio-v2-box-checked` 选中态；读不到为 `null`，不回退 record |
| 封面空位 | `.cover-empty` | 封面块背景图地址 |
| 封面块 | `.cover-slot .cover-img` | 同上 |
| 封面弹窗输入 | `.cover-editor input[type=file][accept*="image"]` | 弹窗关闭且封面地址变化 |
| 定时开关 | `.time-switch-wrp .switch-container` | 类名含 `active`；快照字段 `scheduleActive` |
| 定时区域 | `.time-container` | 区域文本含目标时间 |
| 提交按钮 | `.submit-add` | 成功文案或表单消失 |

### 2.2 表单状态怎么读

页面没有稳定的可读状态接口，只能读 Vue 实例：

1. 新版投稿页先显示上传入口，选定视频后表单组件才挂载。表单就绪判据是标题输入框与分区组件出现。
2. 找 `$data` 同时含 `tid`、`title`、`custom_tags` 的组件，它持有表单。
3. 分区与创作声明各有一个组件实例，从组件自己的状态读。
4. 可见范围只读 `.vu-only-self .check-radio-v2-container` 内选中态：对应选项里有 `.check-radio-v2-box-checked`。两个选项都读不到时返回 `null` 并让流程失败；`$data.record` 数组在投稿页可能是 `video-entrance` 的本地草稿队列，不用于可见范围判据。
5. `$data.record` 的最后一个元素可作稿件记录兜底读 `videoFiles` 与 `submittedPartition`。编辑页上该数组可能仍是无关草稿，字段缺失时如实为 `null` 或空。

读之前必须先判字段类型。快照字段 `scheduleActive` 用于提交前核对定时开关与 `publishMode` 一致；`coverUrl` 非空也必须在提交前核对。

### 2.3 草稿弹窗与标签顺序

1. 打开投稿页后显式探测 `.entrance-tip` 中的「本地浏览器存在 N 个未提交的视频」。默认策略 `abort` 直接退 2；只有显式 `--draft-policy discard` 才点「不用了」清空本地草稿并复核弹窗消失。
2. 标签先调用 `dropTags([])` 清理平台自动灌入的推荐标签，再逐个添加配置标签；最后按配置白名单清理新增推荐项。
3. 键盘路径失败时调用组件 `setCustomTag`，必须检查返回值与调用后回读；找不到方法、返回 `false` 或抛错都继续尝试 DOM 聚焦输入加回车；两条兜底路径都回读不到时显式报 `FIELD_WRITE_FAILED`，不静默跳过。

## 3. 评论区

评论区是 Web Components。`document.querySelector` 看不见内容，要逐层进 `shadowRoot`。

| 元素 | 位置 |
|---|---|
| 评论区根 | `bili-comments` |
| 评论卡片 | `bili-comments` 影子根下的 `bili-comment-thread-renderer` |
| 顶层编辑器 | `bili-comment-box` → `bili-comment-rich-textarea` → `contenteditable` |
| 操作条 | 卡片内的 `bili-comment-action-buttons-renderer` |
| 评论条数 | `bili-comments-header-renderer` 的文本 |

操作条按钮顺序不固定，按文案找「回复」，按位置取最后一个可见按钮当「更多」。

评论卡片尽量从节点属性、组件数据或 `reply-<rpid>` 节点 id 读 `rpid`。全量列表按卡片顺序读出 `rpid` 与卡片文本。置顶、删除、回复匹配目标时由流程层先在全量列表里解析：命中多条退 2 并列出候选片段与 `rpid`，或用 `--rpid` 精确指定；页面脚本按 `rpid` 找卡片，读不到 `rpid` 时只接受唯一文本匹配，命中多条返回空，绝不取第一条。

## 4. 编辑页

编辑页与投稿页是同一套表单。两处差异：

1. 地址要带 `type=edit`、`bvid`、`aid`，且必须先访问过创作中心页面。
2. 页面先渲染空壳再灌数据。就绪判据是标题输入框已有值。

## 5. 实测事实

站点行为、耗时、站点自动改写等实测结论放 `docs/refs/bilibili/`，不写在本文件。
