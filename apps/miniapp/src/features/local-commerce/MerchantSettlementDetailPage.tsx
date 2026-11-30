import Taro, { useRouter } from '@tarojs/taro'
import { Text, View } from '@tarojs/components'
import { useQuery } from '@tanstack/react-query'
import type { ResponseModelMerchantSettlementDetailRead } from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Icon } from '@/components/Icon'
import { QueryState } from '@/components/QueryState'
import { privateRequest, useSession } from '@/lib/session'
import { formatMerchantDateTime, formatShortOrderNo } from './merchant-scan-handoff'
import './merchant-workbench.scss'

function Content() {
  const session = useSession()
  const settlementId = useRouter().params.id ?? ''

  const detail = useQuery({
    queryKey: ['private', 'merchant-settlement-detail', session.epoch, settlementId],
    enabled: Boolean(settlementId),
    gcTime: 0,
    queryFn: ({ signal }) =>
      privateRequest<ResponseModelMerchantSettlementDetailRead>(`/merchant/settlements/${settlementId}`, { signal }),
  })

  if (!settlementId) return <QueryState title='结算批次链接无效' />
  if (detail.isPending) return <QueryState title='正在读取结算批次详情' />
  if (detail.isError) {
    return (
      <QueryState
        title='结算批次详情读取失败'
        error={detail.error}
        retry={() => { void detail.refetch() }}
      />
    )
  }

  const batch = detail.data
  const paid = batch.status === 'paid'
  const receivables = batch.receivables ?? []
  const events = batch.events ?? []

  function copyReference(value: string) {
    void Taro.setClipboardData({ data: value })
      .then(() => Taro.showToast({ title: '已复制凭据号', icon: 'success' }))
      .catch(() => Taro.showToast({ title: '复制未完成，请重试', icon: 'none' }))
  }

  return (
    <View className='mw-page'>
      <View className='mw-card'>
        <View className='mw-card-head'>
          <Text className='mw-card-title'>结算批次汇总</Text>
          <View className={`merchant-wb-badge ${paid ? 'merchant-wb-badge--success' : 'merchant-wb-badge--info'}`}>
            {paid ? '已线下结清' : '待线下打款'}
          </View>
        </View>

        <View className='mw-amount-line' style={{ marginTop: 0, borderTop: 0, paddingTop: 0 }}>
          <Text className='muted'>批次结算总额（含积分全额）</Text>
          <Text className='mw-amount-main'>¥{batch.amount}</Text>
        </View>

        <View className='mw-divider-top'>
          <View className='mw-kv-row'>
            <Text className='mw-kv-label'>批次编号</Text>
            <Text className='mw-kv-value'>{formatShortOrderNo(batch.id)}</Text>
          </View>
          <View className='mw-kv-row'>
            <Text className='mw-kv-label'>包含核销订单</Text>
            <Text className='mw-kv-value'>{batch.receivable_count ?? receivables.length} 笔</Text>
          </View>
          <View className='mw-kv-row'>
            <Text className='mw-kv-label'>建批时间</Text>
            <Text className='mw-kv-value'>{formatMerchantDateTime(batch.created_at)}</Text>
          </View>
          {batch.paid_at && (
            <View className='mw-kv-row'>
              <Text className='mw-kv-label'>线下打款时间</Text>
              <Text className='mw-kv-value'>{formatMerchantDateTime(batch.paid_at)}</Text>
            </View>
          )}
          {batch.payment_reference && (
            <View className='mw-kv-row'>
              <Text className='mw-kv-label'>线下打款凭据</Text>
              <View className='mw-kv-value'>
                <View className='wrap'>{batch.payment_reference}</View>
                <View style={{ marginTop: '8rpx' }}>
                  <Text
                    className='mw-copy-btn'
                    onClick={() => copyReference(batch.payment_reference ?? '')}
                  >
                    <Icon name='Copy' size={22} />
                    <Text>复制凭据号</Text>
                  </Text>
                </View>
              </View>
            </View>
          )}
          <View className='mw-kv-row'>
            <Text className='mw-kv-label'>完整批次 ID</Text>
            <Text className='mw-kv-value muted'>{batch.id}</Text>
          </View>
        </View>
      </View>

      <View className='mw-card'>
        <View className='mw-card-head'>
          <Text className='mw-card-title'>包含的核销应收明细</Text>
          <Text className='muted'>共 {receivables.length} 笔</Text>
        </View>
        {receivables.length === 0 && <View className='muted'>暂无关联应收明细</View>}
        {receivables.map((item) => (
          <View className='mw-item-row' key={item.id}>
            <View className='mw-card-head' style={{ marginBottom: '8rpx' }}>
              <Text className='muted'>订单 {formatShortOrderNo(item.order_id)}</Text>
              <Text className='price-small'>¥{item.gross_amount}</Text>
            </View>
            {item.items_summary && item.items_summary.length > 0 && (
              <View className='mw-item-name' style={{ fontSize: '26rpx' }}>
                {item.items_summary.join('；')}
              </View>
            )}
            <View className='mw-item-meta'>
              <Text>现金 ¥{item.cash_amount} · 平台积分补贴 ¥{item.points_amount}</Text>
              <Text>{formatMerchantDateTime(item.redeemed_at ?? item.created_at)}</Text>
            </View>
          </View>
        ))}
      </View>

      <View className='mw-card'>
        <View className='mw-card-head'>
          <Text className='mw-card-title'>打款与纠错冲正记录</Text>
          <Text className='muted'>不可变审计记录</Text>
        </View>
        {events.length === 0 ? (
          <View className='muted'>平台尚未登记线下打款记录，完成线下打款后将在此展示凭据与时间。</View>
        ) : (
          events.map((event) => {
            const isReversal = event.kind === 'reversal'
            return (
              <View className='mw-timeline-item' key={event.id}>
                <View className={`mw-timeline-dot${isReversal ? ' mw-timeline-dot--reversal' : ''}`} />
                <View className='mw-card-head' style={{ marginBottom: '6rpx' }}>
                  <Text className='mw-item-name'>
                    {isReversal ? '平台纠错冲正（恢复待打款）' : '平台登记线下打款'}
                  </Text>
                  <Text className={isReversal ? 'status-warning' : 'status-success'}>¥{event.amount}</Text>
                </View>
                <View className='muted'>凭据号：{event.payment_reference}</View>
                <View className='muted'>原打款时间：{formatMerchantDateTime(event.paid_at)}</View>
                <View className='muted'>登记时间：{formatMerchantDateTime(event.created_at)}</View>
                {event.reason && <View className='muted' style={{ marginTop: '6rpx' }}>原因：{event.reason}</View>}
              </View>
            )
          })
        )}
      </View>
    </View>
  )
}

export function MerchantSettlementDetailPage() {
  const session = useSession()
  return (
    <AuthGate>
      <Content key={session.epoch} />
    </AuthGate>
  )
}
