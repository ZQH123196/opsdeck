/**
 * 时间与数值格式化。
 *
 * 全项目固定北京时间。站点返回的时间戳是秒，配置文件里的时间是人写的文本。
 * 北京自 1991 年起没有夏令时，所以这里用固定 +08:00，不引入时区库。
 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const BEIJING_OFFSET_SECONDS = 8 * 60 * 60

const MINUTE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/
const SECOND_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

/** 把毫秒时间戳转成北京时间的各字段。用 UTC 读法读出的是偏移后的值。 */
function beijingParts(milliseconds: number): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
} {
  const shifted = new Date(milliseconds + BEIJING_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  }
}

/** `2026-12-02T16:41:57+08:00`。日志时间戳。 */
export function beijingNowIso(milliseconds = Date.now()): string {
  const { year, month, day, hour, minute, second } = beijingParts(milliseconds)
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+08:00`
}

/** `2026-12-02 16:41:57`。给人看的当前时间。 */
export function beijingNowText(milliseconds = Date.now()): string {
  const { year, month, day, hour, minute, second } = beijingParts(milliseconds)
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`
}

/** 站点秒级时间戳 → `2026-12-02 16:41`。取不到给 `-`。 */
export function formatEpochSeconds(seconds: number | null | undefined): string {
  if (!seconds) return '-'
  const { year, month, day, hour, minute } = beijingParts(seconds * 1000)
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`
}

/**
 * 北京时间文本 → 秒级时间戳。
 * 接受 `YYYY-MM-DD HH:mm` 与带秒的形式。格式不对直接抛错，不做猜测。
 */
export function parseBeijingText(text: string): number {
  const trimmed = text.trim()
  const withSecond = SECOND_PATTERN.exec(trimmed)
  if (withSecond) {
    const [, year, month, day, hour, minute, second] = withSecond
    return toEpochSeconds(
      Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second), text,
    )
  }
  const withMinute = MINUTE_PATTERN.exec(trimmed)
  if (withMinute) {
    const [, year, month, day, hour, minute] = withMinute
    return toEpochSeconds(Number(year), Number(month), Number(day), Number(hour), Number(minute), 0, text)
  }
  throw new Error(`时间格式不对：${text}。要写成 2026-12-02 12:00`)
}

function toEpochSeconds(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  source: string,
): number {
  const utcMilliseconds = Date.UTC(year, month - 1, day, hour, minute, second)
  // Date.UTC 会把越界值滚到下一个月或下一天。回算一次，对不上就是非法日期。
  const roundTrip = new Date(utcMilliseconds)
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() + 1 !== month ||
    roundTrip.getUTCDate() !== day ||
    roundTrip.getUTCHours() !== hour ||
    roundTrip.getUTCMinutes() !== minute ||
    roundTrip.getUTCSeconds() !== second
  ) {
    throw new Error(`日期不存在：${source}`)
  }
  return Math.floor(utcMilliseconds / 1000) - BEIJING_OFFSET_SECONDS
}

/** 播放数等计数。`12345` → `1.2万`。 */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined) return '-'
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)}万`
  return String(value)
}

/** 时长秒数。`3725` → `1:02:05`。 */
export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds) return '-'
  const total = Math.trunc(seconds)
  const remainder = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(remainder)}`
  }
  return `${minutes}:${pad(remainder)}`
}

