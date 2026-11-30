import type { MerchantOrderItemSummaryRead } from '@pinjie/api-client'

// 纯内存一次性扫码中转区：避免把高敏核销码拼进路由 URL、日志或本地缓存。
let pendingScanCode = ''
let pendingScanEpoch = -1

export function stashPendingScanCode(code: string, epoch: number) {
  pendingScanCode = code.trim()
  pendingScanEpoch = epoch
}

export function consumePendingScanCode(epoch: number): string {
  const value = pendingScanEpoch === epoch ? pendingScanCode : ''
  pendingScanCode = ''
  pendingScanEpoch = -1
  return value
}

export function clearPendingScanCode() {
  pendingScanCode = ''
  pendingScanEpoch = -1
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatMerchantDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function formatShortOrderNo(orderId: string): string {
  const cleaned = orderId.replace(/-/g, '').toUpperCase()
  if (cleaned.length <= 12) return cleaned
  return `${cleaned.slice(0, 6)}...${cleaned.slice(-6)}`
}

export function formatSpecSummary(specifications: Record<string, string> | undefined): string {
  if (!specifications) return ''
  const entries = Object.entries(specifications).filter(([, value]) => Boolean(value))
  return entries.map(([key, value]) => `${key}: ${value}`).join(' / ')
}

export function formatRemainDuration(expiresAt: string, nowMs: number): { text: string; urgent: boolean } {
  const target = Date.parse(expiresAt)
  if (!Number.isFinite(target)) return { text: '', urgent: false }
  const diffMs = target - nowMs
  if (diffMs <= 0) return { text: '已到期，等待系统退款', urgent: true }
  const hourMs = 60 * 60 * 1000
  const dayMs = 24 * hourMs
  if (diffMs < dayMs) {
    const hours = Math.max(1, Math.ceil(diffMs / hourMs))
    return { text: `剩余约 ${hours} 小时到期`, urgent: true }
  }
  const days = Math.floor(diffMs / dayMs)
  const remainHours = Math.ceil((diffMs % dayMs) / hourMs)
  return {
    text: remainHours > 0 ? `剩余 ${days} 天 ${remainHours} 小时` : `剩余 ${days} 天`,
    urgent: false,
  }
}

export function isScanCancelledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const message = 'errMsg' in error && typeof error.errMsg === 'string'
    ? error.errMsg
    : 'message' in error && typeof error.message === 'string'
      ? error.message
      : ''
  return message.toLowerCase().includes('cancel')
}

export function settlementStatusLabel(status: 'unsettled' | 'open' | 'paid' | null | undefined): {
  text: string
  tone: 'info' | 'warning' | 'success'
} {
  if (status === 'paid') return { text: '已线下结清', tone: 'success' }
  if (status === 'open') return { text: '已组批待打款', tone: 'info' }
  return { text: '待平台对账', tone: 'warning' }
}

export function describeItemFallback(item: MerchantOrderItemSummaryRead): string {
  const spec = formatSpecSummary(item.specifications)
  return spec ? `${item.product_name}（${spec}） × ${item.quantity}` : `${item.product_name} × ${item.quantity}`
}
