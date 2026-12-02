/**
 * 错误码与退出码。
 *
 * 错误分类靠显式字段承载，不靠类继承层级。
 * 退出码只有三档：0 成功，1 业务失败，2 需要人工。
 */

export type ExitCode = 0 | 1 | 2

export const EXIT_OK = 0
export const EXIT_BUSINESS_FAILURE = 1
export const EXIT_HUMAN_REQUIRED = 2

/** 全部业务错误码。新增时同时决定它的退出码。 */
export type OpsdeckErrorCode =
  | 'PLATFORM_UNSUPPORTED'
  | 'CHROME_NOT_FOUND'
  | 'CHROME_START_FAILED'
  | 'CDP_UNREACHABLE'
  | 'PORT_OCCUPIED_BY_OTHER'
  | 'LOGIN_REQUIRED'
  | 'LOGIN_TIMEOUT'
  | 'CONFIG_NOT_FOUND'
  | 'CONFIG_INVALID'
  | 'PAGE_NOT_READY'
  | 'FIELD_WRITE_FAILED'
  | 'VIDEO_UPLOAD_TIMEOUT'
  | 'PUBLISH_REJECTED'
  | 'PUBLISH_UNCONFIRMED'
  | 'EDIT_SAVE_FAILED'
  | 'COMMENT_POST_FAILED'
  | 'COMMENT_TARGET_NOT_FOUND'
  | 'COMMENT_DELETE_FAILED'
  | 'REPLY_POST_FAILED'
  | 'READ_FAILED'
  | 'HUMAN_REQUIRED'

export class OpsdeckError extends Error {
  readonly code: OpsdeckErrorCode
  readonly exitCode: ExitCode

  constructor(code: OpsdeckErrorCode, message: string, exitCode: ExitCode = EXIT_BUSINESS_FAILURE) {
    super(message)
    this.name = 'OpsdeckError'
    this.code = code
    this.exitCode = exitCode
  }
}

export function isOpsdeckError(error: unknown): error is OpsdeckError {
  return error instanceof OpsdeckError
}

/** 投稿配置不合法。修配置是人的事，所以退 2。 */
export function configError(message: string, code: 'CONFIG_INVALID' | 'CONFIG_NOT_FOUND' = 'CONFIG_INVALID'): OpsdeckError {
  return new OpsdeckError(code, message, EXIT_HUMAN_REQUIRED)
}

/** 运行环境不支持。换机器或改环境是人的事，所以退 2。 */
export function platformError(message: string): OpsdeckError {
  return new OpsdeckError('PLATFORM_UNSUPPORTED', message, EXIT_HUMAN_REQUIRED)
}

/** 没有登录态。人扫码之后才能继续，所以退 2。 */
export function loginRequiredError(message: string): OpsdeckError {
  return new OpsdeckError('LOGIN_REQUIRED', message, EXIT_HUMAN_REQUIRED)
}

/** 需要人工判断。比如审核未过、页面出现站点风控提示。 */
export function humanRequiredError(message: string): OpsdeckError {
  return new OpsdeckError('HUMAN_REQUIRED', message, EXIT_HUMAN_REQUIRED)
}

/** 页面没到可用状态。重试或等人处理。 */
export function pageNotReadyError(message: string): OpsdeckError {
  return new OpsdeckError('PAGE_NOT_READY', message)
}

/** 字段写入后回读不一致。 */
export function fieldWriteError(message: string): OpsdeckError {
  return new OpsdeckError('FIELD_WRITE_FAILED', message)
}
