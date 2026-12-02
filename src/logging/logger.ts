/**
 * 结构化日志。一行一条 JSON，便于事后 grep 与汇总。
 *
 * 命令类操作在执行前记录完整命令，成功与失败都记。
 * 时间一律北京时间，格式由 util/time.ts 统一给出。
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { beijingNowIso } from '../util/time.js'

export type LogLevel = 'info' | 'warn' | 'error'

export interface LogSink {
  write(line: string): void
}

export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void
  warn(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

function emit(sink: LogSink, level: LogLevel, event: string, fields?: Record<string, unknown>): void {
  const line = JSON.stringify({ time: beijingNowIso(), level, event, ...fields })
  sink.write(line)
}

export function createLogger(sink: LogSink): Logger {
  return {
    info: (event, fields) => emit(sink, 'info', event, fields),
    warn: (event, fields) => emit(sink, 'warn', event, fields),
    error: (event, fields) => emit(sink, 'error', event, fields),
  }
}

export function createStderrLogger(): Logger {
  return createLogger({ write: (line) => process.stderr.write(`${line}\n`) })
}

export function createJsonlFileLogger(filePath: string): Logger {
  mkdirSync(dirname(filePath), { recursive: true })
  return createLogger({ write: (line) => appendFileSync(filePath, `${line}\n`, 'utf8') })
}

/** 一个事件同时写多个出口。用于「写文件存档 + 打屏」这类组合。 */
export function createFanoutLogger(...loggers: Logger[]): Logger {
  return {
    info: (event, fields) => {
      for (const logger of loggers) logger.info(event, fields)
    },
    warn: (event, fields) => {
      for (const logger of loggers) logger.warn(event, fields)
    },
    error: (event, fields) => {
      for (const logger of loggers) logger.error(event, fields)
    },
  }
}
