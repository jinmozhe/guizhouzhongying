import Taro from '@tarojs/taro'
import type { PropertyGrantCreate } from '@pinjie/api-client'

/** 物业发分预置常用积分快捷选项，点击仅填入表单，不自动提交。 */
export const QUICK_POINTS_PRESETS = ['50', '100', '200', '500'] as const

/** 物业发分预置常用备注快捷选项，点击仅填入表单，允许继续手改。 */
export const QUICK_NOTE_PRESETS = ['物业费赠分', '活动奖励', '服务补偿', '停车费赠分'] as const

/** 生成按用户隔离的本地待确认发放请求缓存键。 */
export function propertyPendingKey(userId?: string | null): string {
  return `guizhouzhongying.property-pending.${userId ?? ''}`
}

/** 将 11 位中国大陆手机号归一化为 +86 E.164 格式。 */
export function normalizePropertyPhone(value: string): string {
  const text = value.trim()
  return /^1[0-9]{10}$/.test(text) ? `+86${text}` : text
}

/** 校验是否为合法的完整手机号输入（11 位大陆手机号或 E.164 格式）。 */
export function isCompletePropertyPhone(value: string): boolean {
  const normalized = normalizePropertyPhone(value)
  return /^\+[1-9][0-9]{6,14}$/.test(normalized)
}

/** 严格读取本地保存的未确认物业发放请求快照。 */
export function readPropertyPending(key: string): PropertyGrantCreate | null {
  const value: unknown = Taro.getStorageSync(key)
  if (!value) return null
  if (
    typeof value !== 'object'
    || !('request_id' in value) || typeof value.request_id !== 'string'
    || !('user_id' in value) || typeof value.user_id !== 'string'
    || !('phone_e164' in value) || typeof value.phone_e164 !== 'string'
    || !('phone_verified_at' in value) || typeof value.phone_verified_at !== 'string'
    || !('points' in value) || typeof value.points !== 'string'
    || !('note' in value) || typeof value.note !== 'string'
  ) {
    throw new Error('原发放请求无法读取，请联系平台核对记录')
  }
  return {
    request_id: value.request_id,
    user_id: value.user_id,
    phone_e164: value.phone_e164,
    phone_verified_at: value.phone_verified_at,
    points: value.points,
    note: value.note,
  }
}

/** 安全读取本地未确认发放请求，异常时返回明确错误文案而非静默忽略。 */
export function tryReadPropertyPending(userId?: string | null): { value: PropertyGrantCreate | null; error: string } {
  if (!userId) return { value: null, error: '' }
  try {
    return { value: readPropertyPending(propertyPendingKey(userId)), error: '' }
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : '原发放请求读取失败' }
  }
}

/** 格式化大整数积分字符串（添加千分位，不转为 JS Number 避免精度丢失）。 */
export function formatPointsDisplay(raw?: string | number | null): string {
  if (raw === null || raw === undefined) return '0'
  const text = String(raw).trim()
  if (!text) return '0'
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 脱敏展示 E.164 手机号，避免在待恢复请求卡片中明文露出完整号码。 */
export function maskE164Phone(phoneE164?: string | null): string {
  if (!phoneE164) return '未记录'
  const text = phoneE164.trim()
  if (text.startsWith('+86') && text.length === 14) {
    const local = text.slice(3)
    return `${local.slice(0, 3)}****${local.slice(-4)}`
  }
  if (text.length >= 7) return `${text.slice(0, 3)}****${text.slice(-3)}`
  return '****'
}

/** 将 ISO 时间格式化为稳定的中文年月日时分。 */
export function formatPropertyDateTime(raw?: string | null): string {
  if (!raw) return '暂无时间'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
