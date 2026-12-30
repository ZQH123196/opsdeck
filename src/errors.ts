/**
 * 错误码与退出码。
 *
 * 错误分类靠显式字段承载，不靠类继承层级。
 * 退出码只有三档：0 成功，1 业务失败，2 需要人工。
 *
 * 需要人工的错误必须带结构化诊断字段：
 * - failedStage：在哪个阶段失败。
 * - mayHaveSiteSideEffect：失败前是否可能已经改到站点或留下站点草稿。
 * - hint：给人看的下一步动作。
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
  | 'COVER_INVALID'
  | 'DUPLICATE_SUBMISSION'
  | 'PAGE_NOT_READY'
  | 'FIELD_WRITE_FAILED'
  | 'VIDEO_UPLOAD_TIMEOUT'
  | 'PUBLISH_REJECTED'
  | 'PUBLISH_UNCONFIRMED'
  | 'EDIT_SAVE_FAILED'
  | 'COMMENT_POST_FAILED'
  | 'COMMENT_TARGET_NOT_FOUND'
  | 'COMMENT_TARGET_AMBIGUOUS'
  | 'COMMENT_DELETE_FAILED'
  | 'REPLY_POST_FAILED'
  | 'READ_FAILED'
  | 'QUEUE_RUN_FAILED'
  | 'HUMAN_REQUIRED'
  | 'UNEXPECTED'

export interface ErrorContext {
  /** 失败阶段，如 preflight / login / open / upload / fill / submit / post-check / queue。 */
  failedStage?: string
  /** 失败前是否可能已产生站点副作用。 */
  mayHaveSiteSideEffect?: boolean
  /** 给人看的可操作提示。 */
  hint?: string
  /** 附加诊断信息，例如队列条目号。只放不含凭据的字段。 */
  details?: Record<string, unknown>
  /** 原始错误链；只在内存诊断中使用，不输出到诊断 JSON。 */
  cause?: unknown
}

export interface DiagnosticReport {
  ok: false
  humanRequired: boolean
  code: OpsdeckErrorCode
  exitCode: ExitCode
  failedStage: string
  reason: string
  mayHaveSiteSideEffect: boolean
  hint: string
  details?: Record<string, unknown>
}

export class OpsdeckError extends Error {
  readonly code: OpsdeckErrorCode
  readonly exitCode: ExitCode
  readonly failedStage: string | undefined
  readonly mayHaveSiteSideEffect: boolean | undefined
  readonly hint: string | undefined
  readonly details: Record<string, unknown> | undefined

  constructor(code: OpsdeckErrorCode, message: string, exitCode: ExitCode = EXIT_BUSINESS_FAILURE, context: ErrorContext = {}) {
    super(message, context.cause === undefined ? undefined : { cause: context.cause })
    this.name = 'OpsdeckError'
    this.code = code
    this.exitCode = exitCode
    this.failedStage = context.failedStage
    this.mayHaveSiteSideEffect = context.mayHaveSiteSideEffect
    this.hint = context.hint
    this.details = context.details
  }
}

export function isOpsdeckError(error: unknown): error is OpsdeckError {
  return error instanceof OpsdeckError
}

/** 默认阶段。新增错误码时在这里补齐默认归类。 */
function defaultStage(code: OpsdeckErrorCode): string {
  switch (code) {
    case 'LOGIN_REQUIRED':
    case 'LOGIN_TIMEOUT':
      return 'login'
    case 'CONFIG_INVALID':
    case 'CONFIG_NOT_FOUND':
    case 'COVER_INVALID':
    case 'DUPLICATE_SUBMISSION':
      return 'preflight'
    case 'QUEUE_RUN_FAILED':
      return 'queue'
    case 'PLATFORM_UNSUPPORTED':
    case 'CHROME_NOT_FOUND':
    case 'CHROME_START_FAILED':
    case 'CDP_UNREACHABLE':
    case 'PORT_OCCUPIED_BY_OTHER':
      return 'session'
    default:
      return 'unknown'
  }
}

function defaultHint(error: OpsdeckError): string {
  if (error.exitCode !== EXIT_HUMAN_REQUIRED) return '查看错误原因并修正后重试。'
  switch (error.code) {
    case 'LOGIN_REQUIRED':
    case 'LOGIN_TIMEOUT':
      return '先由人在专用 Chrome 完成登录，再重新执行命令；不要循环重试登录流程。'
    case 'CONFIG_INVALID':
    case 'CONFIG_NOT_FOUND':
      return '按提示修正投稿配置后重试。'
    case 'COVER_INVALID':
      return '改用带标题的成品封面 PNG/JPEG，并重新运行 opsdeck verify-cover。'
    case 'DUPLICATE_SUBMISSION':
      return '该视频已投稿或已排期。先核对账本；确认需要重投时显式加 --force。'
    case 'PUBLISH_REJECTED':
      return '核对提交响应与站点状态；如已请求投递，先到创作中心确认是否已生成作品，不要直接重投。'
    case 'PUBLISH_UNCONFIRMED':
      return '提交请求可能已经发出。先到创作中心核对，不要直接重投。'
    case 'COMMENT_TARGET_AMBIGUOUS':
      return '用 --rpid <id> 精确指定目标评论后重试；不要盲选第一条。'
    case 'HUMAN_REQUIRED':
      return '按原因人工处理后再重试；不要在需要人工时循环重试。'
    default:
      return '按提示人工处理后再重试。'
  }
}

/** 把一次失败转成机器可读诊断。纯函数；CLI 与队列共用。 */
export function buildDiagnostic(error: OpsdeckError): DiagnosticReport {
  const base = {
    ok: false as const,
    humanRequired: error.exitCode === EXIT_HUMAN_REQUIRED,
    code: error.code,
    exitCode: error.exitCode,
    failedStage: error.failedStage ?? defaultStage(error.code),
    reason: error.message,
    mayHaveSiteSideEffect: error.mayHaveSiteSideEffect ?? false,
    hint: error.hint ?? defaultHint(error),
  }
  return error.details === undefined ? base : { ...base, details: error.details }
}

/** 保留错误原有字段，只补缺失的阶段、副作用与提示；非业务错误包装成 UNEXPECTED。 */
export function withErrorContext(error: unknown, context: ErrorContext): OpsdeckError {
  if (!isOpsdeckError(error)) {
    const message = error instanceof Error ? error.message : String(error)
    return new OpsdeckError('UNEXPECTED', message, EXIT_BUSINESS_FAILURE, {
      failedStage: context.failedStage ?? 'unknown',
      mayHaveSiteSideEffect: context.mayHaveSiteSideEffect ?? false,
      ...(context.hint === undefined ? {} : { hint: context.hint }),
      ...(context.details === undefined ? {} : { details: context.details }),
      cause: error,
    })
  }
  const failedStage = error.failedStage ?? context.failedStage
  const mayHaveSiteSideEffect = error.mayHaveSiteSideEffect ?? context.mayHaveSiteSideEffect
  const hint = error.hint ?? context.hint
  const details =
    error.details === undefined && context.details === undefined
      ? undefined
      : { ...(context.details ?? {}), ...(error.details ?? {}) }
  if (
    failedStage === error.failedStage &&
    mayHaveSiteSideEffect === error.mayHaveSiteSideEffect &&
    hint === error.hint &&
    details === undefined
  ) {
    return error
  }
  return new OpsdeckError(error.code, error.message, error.exitCode, {
    ...(failedStage === undefined ? {} : { failedStage }),
    ...(mayHaveSiteSideEffect === undefined ? {} : { mayHaveSiteSideEffect }),
    ...(hint === undefined ? {} : { hint }),
    ...(details === undefined ? {} : { details }),
    cause: error,
  })
}

/** 投稿配置不合法。修配置是人的事，所以退 2。 */
export function configError(message: string, code: 'CONFIG_INVALID' | 'CONFIG_NOT_FOUND' = 'CONFIG_INVALID'): OpsdeckError {
  return new OpsdeckError(code, message, EXIT_HUMAN_REQUIRED, {
    failedStage: 'preflight',
    mayHaveSiteSideEffect: false,
  })
}

/** 运行环境不支持。换机器或改环境是人的事，所以退 2。 */
export function platformError(message: string): OpsdeckError {
  return new OpsdeckError('PLATFORM_UNSUPPORTED', message, EXIT_HUMAN_REQUIRED, {
    failedStage: 'session',
    mayHaveSiteSideEffect: false,
  })
}

/** 没有登录态。人扫码之后才能继续，所以退 2。 */
export function loginRequiredError(message: string, context: ErrorContext = {}): OpsdeckError {
  return new OpsdeckError('LOGIN_REQUIRED', message, EXIT_HUMAN_REQUIRED, {
    failedStage: context.failedStage ?? 'login',
    mayHaveSiteSideEffect: context.mayHaveSiteSideEffect ?? false,
    ...(context.hint === undefined ? {} : { hint: context.hint }),
    ...(context.details === undefined ? {} : { details: context.details }),
  })
}

/** 需要人工判断。比如审核未过、页面出现站点风控提示。 */
export function humanRequiredError(message: string, context: ErrorContext = {}): OpsdeckError {
  return new OpsdeckError('HUMAN_REQUIRED', message, EXIT_HUMAN_REQUIRED, {
    failedStage: context.failedStage ?? 'unknown',
    mayHaveSiteSideEffect: context.mayHaveSiteSideEffect ?? false,
    ...(context.hint === undefined ? {} : { hint: context.hint }),
    ...(context.details === undefined ? {} : { details: context.details }),
  })
}

/** 页面没到可用状态。重试或等人处理。 */
export function pageNotReadyError(message: string): OpsdeckError {
  return new OpsdeckError('PAGE_NOT_READY', message)
}

/** 字段写入后回读不一致。 */
export function fieldWriteError(message: string): OpsdeckError {
  return new OpsdeckError('FIELD_WRITE_FAILED', message)
}
