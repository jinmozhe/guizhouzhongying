import { Image, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useQuery } from '@tanstack/react-query'
import type { ResponseModelVoucherRead } from '@pinjie/api-client'
import { formatChinaDateTime, parseIsoTimestamp } from '@/lib/datetime'
import { privateRequest, useSession } from '@/lib/session'
import { assetUrl } from '@/platform/media'
import { QueryState } from '@/components/QueryState'
import { Button } from '@/components/Button'
import { useEffect, useState } from 'react'

export function Voucher({ orderId }: { orderId: string }) {
  const session = useSession()
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = globalThis.setInterval(() => setNow(Date.now()), 1000); return () => globalThis.clearInterval(timer) }, [])
  const query = useQuery({ queryKey: ['private', 'redemption', session.epoch, orderId], gcTime: 0, queryFn: ({ signal }) => privateRequest<ResponseModelVoucherRead>(`/orders/${orderId}/redemption`, { signal }) })
  if (query.isPending) return <QueryState title='正在读取核销凭证' />
  if (query.isError) return <QueryState title='核销凭证读取失败' error={query.error} retry={() => { void query.refetch() }} />
  const row = query.data
  const isHomeDelivery = row.fulfillment_mode === 'home_delivery'
  const expired = parseIsoTimestamp(row.expires_at) <= now
  const labels: Record<string, string> = {
    available: isHomeDelivery ? '待商家配送' : '待到店核销',
    expired: '已到期，等待自动退款',
    redeemed: row.redemption_method === 'photo_delivery'
      ? '已送达（拍照自动核销）'
      : row.redemption_method === 'merchant_confirm'
        ? '已送达（商家确认完成）'
        : row.redemption_method === 'admin_confirm'
          ? '已完成（平台确认）'
          : '整单已核销',
    refunding: '整单退款中',
    refunded: '已退还原积分及金额',
  }
  const tone = row.status === 'redeemed' || row.status === 'refunded' ? 'success' : expired || row.status === 'refunding' ? 'warning' : 'info'

  let proofFullUrl = ''
  let proofThumbUrl = ''
  if (row.delivery_proof_url) {
    try { proofFullUrl = assetUrl(row.delivery_proof_url) } catch { proofFullUrl = '' }
    try { proofThumbUrl = assetUrl(row.delivery_proof_thumb_url ?? row.delivery_proof_url) } catch { proofThumbUrl = proofFullUrl }
  }

  return <View className='surface'>
    <View className={`section-title status-${tone}`}>{labels[expired && row.status === 'available' ? 'expired' : row.status] ?? row.status}</View>
    {row.status === 'available' && !expired && (isHomeDelivery ? (
      <View className='note'>
        商品将免费配送至您的小区物业代收点（少数情况直接送货到家），送达后商家确认完成，请留意取货。
      </View>
    ) : row.code ? <>
      {row.qr_data_url && <Image src={row.qr_data_url} mode='aspectFit' style={{ width: '400rpx', height: '400rpx', display: 'block', margin: '0 auto' }} />}
      <View className='muted wrap'>{row.code}</View>
      <Button block fill='outline' onClick={() => { if (row.code) void Taro.setClipboardData({ data: row.code }) }}>复制核销码</Button>
      <View className='note'>到店后向商家出示二维码。本码一次核销整单商品，请勿提前泄露。</View>
    </> : null)}
    <View className='muted'>有效期至 {formatChinaDateTime(row.expires_at)}，未使用七天自动退回原积分及现金。</View>
    {row.redeemed_at && <View>核销时间：{formatChinaDateTime(row.redeemed_at)}</View>}
    {proofFullUrl && (
      <View
        style={{ marginTop: '16rpx' }}
        onClick={() => { void Taro.previewImage({ current: proofFullUrl, urls: [proofFullUrl] }) }}
      >
        <View className='muted' style={{ marginBottom: '10rpx' }}>商家送达拍照凭证（点击查看大图）：</View>
        <Image src={proofThumbUrl} mode='aspectFill' webp style={{ width: '240rpx', height: '180rpx', borderRadius: '14rpx' }} />
      </View>
    )}
    <Button fill='outline' loading={query.isFetching} onClick={() => { void query.refetch() }}>刷新凭证状态</Button>
  </View>
}
