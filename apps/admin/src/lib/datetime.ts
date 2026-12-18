// 全站统一中国标准时间（UTC+8）解析与格式化工具，不依赖浏览器本地时区。

const CHINA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

// 严格匹配后端标准带时区 ISO 8601 时间字符串，防止误伤普通文本。
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function normalizeIsoString(raw: string): string {
  // 统一截断超过 3 位的小数秒，避免旧运行环境解析微秒精度失败。
  return raw.trim().replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, "$1");
}

export function isIsoDateTimeString(value: unknown): value is string {
  return typeof value === "string" && ISO_DATE_TIME_PATTERN.test(value.trim());
}

export function parseIsoTimestamp(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;
  return Date.parse(normalizeIsoString(trimmed));
}

// 按中国标准时间（UTC+8）格式化为全站统一的 YYYY-MM-DD HH:mm:ss。
export function formatChinaDateTime(value: string | null | undefined, emptyText = "-"): string {
  if (!value) return emptyText;
  const ms = parseIsoTimestamp(value);
  if (!Number.isFinite(ms)) return value;
  const china = new Date(ms + CHINA_UTC_OFFSET_MS);
  const year = china.getUTCFullYear();
  const month = pad2(china.getUTCMonth() + 1);
  const day = pad2(china.getUTCDate());
  const hour = pad2(china.getUTCHours());
  const minute = pad2(china.getUTCMinutes());
  const second = pad2(china.getUTCSeconds());
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

// 供排期等紧凑区间展示使用，固定中国标准时间（UTC+8），格式为 YYYY-MM-DD HH:mm。
export function formatChinaDateTimeMinute(value: string | null | undefined, emptyText = "-"): string {
  if (!value) return emptyText;
  const ms = parseIsoTimestamp(value);
  if (!Number.isFinite(ms)) return value;
  const china = new Date(ms + CHINA_UTC_OFFSET_MS);
  const year = china.getUTCFullYear();
  const month = pad2(china.getUTCMonth() + 1);
  const day = pad2(china.getUTCDate());
  const hour = pad2(china.getUTCHours());
  const minute = pad2(china.getUTCMinutes());
  return `${year}-${month}-${day} ${hour}:${minute}`;
}
