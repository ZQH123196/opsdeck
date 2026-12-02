/**
 * 页面选择器。
 *
 * 只放定位串，不放写入逻辑。写入逻辑在对应的页面模型里。
 * 改动这里的任何一条，都要同步 docs/page-model.md。
 */

export const UPLOAD_PAGE_URL = 'https://member.bilibili.com/platform/upload/video/frame'
export const ARCHIVE_MANAGER_URL = 'https://member.bilibili.com/platform/upload-manager/article'
export const ARCHIVE_LIST_ENDPOINT = 'https://member.bilibili.com/platform/upload-manager/ep'

export const EDIT_PAGE_URL_TEMPLATE =
  'https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid={bvid}&aid={aid}'

// 投稿页
export const VIDEO_FILE_INPUT = '.bcc-upload-wrapper input[type=file]'
export const TITLE_INPUT = 'input[placeholder="请输入稿件标题"]'
export const TAG_INPUT = 'input[placeholder="按回车键Enter创建标签"]'
export const TAG_CHIPS = '.label-item-v2-container'
export const DESCRIPTION_EDITOR = '.desc-container .ql-editor'
export const CREATION_DECLARATION_ITEMS = '.statement-content li'
export const PARTITION_CONTROLLER = '.select-controller'
export const PARTITION_ITEMS = '.drop-list-v2-item'
export const VISIBILITY_CONTAINER = '.vu-only-self .check-radio-v2-container'
export const SCHEDULE_SWITCH = '.time-switch-wrp .switch-container'
export const SCHEDULE_SECTION = '.time-container'
export const COVER_EMPTY = '.cover-empty'
export const COVER_DIALOG = '.cover-editor'
export const COVER_INPUT = `${COVER_DIALOG} input[type=file][accept*="image"]`
export const COVER_IMAGE = '.cover-slot .cover-img'
export const SUBMIT_BUTTON = '.submit-add'

/** 可见范围的界面文案。取值与投稿配置里的枚举一一对应。 */
export const VISIBILITY_LABELS = {
  public: '公开可见',
  self: '仅自己可见',
} as const

/** 站点内部的分区标识。页面上的名字与站点分区 ID 不是一回事。 */
export const ARCHIVE_QUERY =
  '/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=6&coop=1&interactive=1'
