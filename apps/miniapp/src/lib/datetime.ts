// 小程序全站统一中国标准时间（UTC+8）解析与格式化工具。
// 采用纯 UTC+8 毫秒偏移算法，不依赖 Intl 时区表与设备系统时区，兼容微信 iOS/Android 基础库。

const CHINA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function normalizeIsoString(raw: string): string {
  // 截断超过 3 位的小数秒，避免旧版 iOS JSCore 解析 6 位微秒 ISO 字符串返回 NaN。
  return raw.trim().replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, '$1')
}

export function parseIsoTimestamp(value: string | null | undefined): number {
  if (!value) return Number.NaN
  const trimmed = value.trim()
  if (!trimmed) return Number.NaN
  return Date.parse(normalizeIsoString(trimmed))
}

function toChinaDateParts(value: string | null | undefined): {
  year: number
  month: string
  day: string
  hour: string
  minute: string
  second: string
} | null {
  const ms = parseIsoTimestamp(value)
  if (!Number.isFinite(ms)) return null
  const china = new Date(ms + CHINA_UTC_OFFSET_MS)
  return {
    year: china.getUTCFullYear(),
    month: pad2(china.getUTCMonth() + 1),
    day: pad2(china.getUTCDate()),
    hour: pad2(china.getUTCHours()),
    minute: pad2(china.getUTCMinutes()),
    second: pad2(china.getUTCSeconds()),
  }
}

/** 中国标准时间（UTC+8）完整格式：YYYY-MM-DD HH:mm:ss */
export function formatChinaDateTime(value: string | null | undefined, emptyText = '-'): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return value
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

/** 中国标准时间（UTC+8）到分格式：YYYY-MM-DD HH:mm */
export function formatChinaDateTimeMinute(value: string | null | undefined, emptyText = '-'): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return value
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

/** 中国标准时间（UTC+8）日期格式：YYYY-MM-DD（替代易跨日出错的 ISO slice(0, 10)） */
export function formatChinaDate(value: string | null | undefined, emptyText = '-'): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return value
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** 中国标准时间（UTC+8）短时间格式：MM-DD HH:mm */
export function formatChinaShortDateTime(value: string | null | undefined, emptyText = '-'): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return value
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

/** 中国标准时间（UTC+8）时分格式：HH:mm */
export function formatChinaHourMinute(value: string | null | undefined, emptyText = ''): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return emptyText
  return `${parts.hour}:${parts.minute}`
}

/** 中国标准时间（UTC+8）时分秒格式：HH:mm:ss */
export function formatChinaHourMinuteSecond(value: string | null | undefined, emptyText = ''): string {
  if (!value) return emptyText
  const parts = toChinaDateParts(value)
  if (!parts) return emptyText
  return `${parts.hour}:${parts.minute}:${parts.second}`
}
