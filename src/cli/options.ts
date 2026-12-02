/** 全局选项。所有命令都从 program 的同一份 opts 读。 */

export interface GlobalOptions {
  account?: string
  json?: boolean
}

export const DEFAULT_ACCOUNT = 'main'
