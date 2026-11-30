import { useState } from 'react'
import Taro, { useDidShow, useReachBottom } from '@tarojs/taro'
import { Text, View } from '@tarojs/components'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type {
  ReceivableRead,
  ResponseModelMerchantOverviewRead,
  ResponseModelPageResultReceivableRead,
  ResponseModelPageResultSettlementRead,
  SettlementRead,
} from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { QueryState } from '@/components/QueryState'
import { privateRequest, useSession } from '@/lib/session'
import { formatMerchantDateTime, formatShortOrderNo, settlementStatusLabel } from './merchant-scan-handoff'
import './merchant-workbench.scss'

type FinanceTab = 'receivables' | 'settlements'
type ReceivableFilter = 'all' | 'unsettled' | 'settled'
type SettlementFilter = 'all' | 'open' | 'paid'

function Content() {
  const session = useSession()
  const [activeTab, setActiveTab] = useState<FinanceTab>('receivables')
  const [receivableFilter, setReceivableFilter] = useState<ReceivableFilter>('all')
  const [settlementFilter, setSettlementFilter] = useState<SettlementFilter>('all')

  const overview = useQuery({
    queryKey: ['private', 'merchant-overview', session.epoch],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelMerchantOverviewRead>('/merchant/overview', { signal }),
  })

  const receivables = useInfiniteQuery({
    queryKey: ['private', 'merchant-receivables', session.epoch, receivableFilter],
    enabled: activeTab === 'receivables',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const statusQuery = receivableFilter !== 'all' ? `&status=${encodeURIComponent(receivableFilter)}` : ''
      return privateRequest<ResponseModelPageResultReceivableRead>(
        `/merchant/receivables?page=${pageParam}&page_size=10${statusQuery}`,
        { signal },
      )
    },
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  const settlements = useInfiniteQuery({
    queryKey: ['private', 'merchant-settlements', session.epoch, settlementFilter],
    enabled: activeTab === 'settlements',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const statusQuery = settlementFilter !== 'all' ? `&status=${encodeURIComponent(settlementFilter)}` : ''
      return privateRequest<ResponseModelPageResultSettlementRead>(
        `/merchant/settlements?page=${pageParam}&page_size=10${statusQuery}`,
        { signal },
      )
    },
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  useDidShow(() => {
    void overview.refetch()
  })

  useReachBottom(() => {
    if (activeTab === 'receivables' && receivables.hasNextPage && !receivables.isFetchingNextPage) {
      void receivables.fetchNextPage()
    } else if (activeTab === 'settlements' && settlements.hasNextPage && !settlements.isFetchingNextPage) {
      void settlements.fetchNextPage()
    }
  })

  const receivableItems: ReceivableRead[] = receivables.data?.pages.flatMap((page) => page.items) ?? []
  const settlementItems: SettlementRead[] = settlements.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <View className='mw-page'>
      <View className='mw-card'>
        <View className='mw-card-head'>
          <Text className='mw-card-title'>财务应收概览</Text>
          {overview.data && (
            <View className={`merchant-wb-badge ${overview.data.is_active ? 'merchant-wb-badge--success' : 'merchant-wb-badge--warning'}`}>
              {overview.data.is_active ? '正常结算' : '门店已停用'}
            </View>
          )}
        </View>

        {overview.isPending && <QueryState title='正在汇总应收数据' />}
        {overview.isError && (
          <QueryState title='应收概览读取失败' error={overview.error} retry={() => { void overview.refetch() }} />
        )}
        {overview.data && !overview.isError && (
          <View className='mw-stats-grid-2'>
            <View className='mw-stat-box mw-stat-box--tint'>
              <Text className='mw-stat-label'>待平台对账</Text>
              <Text className='mw-stat-value mw-stat-value--price'>¥{overview.data.unsettled_amount}</Text>
            </View>
            <View className='mw-stat-box mw-stat-box--tint'>
              <Text className='mw-stat-label'>待线下打款</Text>
              <Text className='mw-stat-value mw-stat-value--price'>¥{overview.data.pending_payout_amount}</Text>
            </View>
            <View className='mw-stat-box mw-stat-box--tint'>
              <Text className='mw-stat-label'>已线下结清</Text>
              <Text className='mw-stat-value mw-stat-value--success'>¥{overview.data.paid_amount}</Text>
            </View>
            <View className='mw-stat-box mw-stat-box--tint'>
              <Text className='mw-stat-label'>累计全额应收</Text>
              <Text className='mw-stat-value'>¥{overview.data.total_receivable_amount}</Text>
            </View>
          </View>
        )}

        <View className='note' style={{ marginBottom: 0 }}>
          核销后按含积分完整成交额登记应收，不扣手续费或推荐佣金；平台承担积分补贴与返佣，结算由平台在线下完成打款并登记凭据。
        </View>
      </View>

      <View className='mw-tabs'>
        <View
          className={`mw-tab${activeTab === 'receivables' ? ' mw-tab--active' : ''}`}
          onClick={() => setActiveTab('receivables')}
        >
          核销应收明细
        </View>
        <View
          className={`mw-tab${activeTab === 'settlements' ? ' mw-tab--active' : ''}`}
          onClick={() => setActiveTab('settlements')}
        >
          平台结算批次
        </View>
      </View>

      {activeTab === 'receivables' && (
        <>
          <View className='mw-filter-row'>
            {[
              { value: 'all' as const, label: '全部应收' },
              { value: 'unsettled' as const, label: '待对账' },
              { value: 'settled' as const, label: '已入对账批次' },
            ].map((item) => (
              <View
                key={item.value}
                className={`mw-chip${receivableFilter === item.value ? ' mw-chip--active' : ''}`}
                onClick={() => setReceivableFilter(item.value)}
              >
                {item.label}
              </View>
            ))}
          </View>

          {receivables.isPending && <QueryState title='正在读取核销应收' />}
          {receivables.isError && (
            <QueryState title='应收读取失败' error={receivables.error} retry={() => { void receivables.refetch() }} />
          )}
          {receivables.data && !receivables.isError && (
            <>
              {receivableItems.length === 0 && <QueryState title='当前条件下暂无核销应收' />}
              {receivableItems.map((row) => {
                const status = settlementStatusLabel(
                  row.settlement_status ?? (row.settlement_id ? 'open' : 'unsettled'),
                )
                return (
                  <View className='mw-card' key={row.id}>
                    <View className='mw-card-head'>
                      <Text className='muted'>订单 {formatShortOrderNo(row.order_id)}</Text>
                      <View className={`merchant-wb-badge merchant-wb-badge--${status.tone}`}>{status.text}</View>
                    </View>

                    {row.items_summary && row.items_summary.length > 0 && (
                      <View style={{ marginBottom: '12rpx' }}>
                        {row.items_summary.map((summary, index) => (
                          <View className='mw-item-name' key={`${row.id}-${index}`} style={{ fontSize: '26rpx', marginBottom: '4rpx' }}>
                            {summary}
                          </View>
                        ))}
                      </View>
                    )}

                    <View className='mw-amount-line'>
                      <View>
                        <View className='muted'>消费者现金 ¥{row.cash_amount}</View>
                        <View style={{ marginTop: '6rpx' }}>
                          <Text className='mw-points-tag'>平台积分补贴 ¥{row.points_amount}</Text>
                        </View>
                      </View>
                      <Text className='mw-amount-main'>¥{row.gross_amount}</Text>
                    </View>

                    <View className='muted' style={{ marginTop: '12rpx' }}>
                      核销时间：{formatMerchantDateTime(row.redeemed_at ?? row.created_at)}
                    </View>

                    {row.settlement_id && (
                      <View
                        className='mw-link-row'
                        onClick={() => {
                          void Taro.navigateTo({
                            url: `/subpackages/local/settlement-detail/index?id=${row.settlement_id}`,
                          })
                        }}
                      >
                        <Text>查看所属结算批次详情</Text>
                        <Icon name='ArrowRight' size={24} />
                      </View>
                    )}
                  </View>
                )
              })}

              {receivables.hasNextPage && (
                <View className='mw-load-more'>
                  <Button
                    fill='outline'
                    loading={receivables.isFetchingNextPage}
                    onClick={() => { void receivables.fetchNextPage() }}
                  >
                    加载更多应收明细
                  </Button>
                </View>
              )}
              {!receivables.hasNextPage && receivableItems.length > 0 && (
                <View className='mw-load-more'>已显示全部核销应收</View>
              )}
            </>
          )}
        </>
      )}

      {activeTab === 'settlements' && (
        <>
          <View className='mw-filter-row'>
            {[
              { value: 'all' as const, label: '全部批次' },
              { value: 'open' as const, label: '待线下打款' },
              { value: 'paid' as const, label: '已线下结清' },
            ].map((item) => (
              <View
                key={item.value}
                className={`mw-chip${settlementFilter === item.value ? ' mw-chip--active' : ''}`}
                onClick={() => setSettlementFilter(item.value)}
              >
                {item.label}
              </View>
            ))}
          </View>

          {settlements.isPending && <QueryState title='正在读取结算批次' />}
          {settlements.isError && (
            <QueryState title='结算批次读取失败' error={settlements.error} retry={() => { void settlements.refetch() }} />
          )}
          {settlements.data && !settlements.isError && (
            <>
              {settlementItems.length === 0 && <QueryState title='当前条件下暂无结算批次' />}
              {settlementItems.map((row) => {
                const paid = row.status === 'paid'
                return (
                  <View
                    className='mw-card'
                    key={row.id}
                    onClick={() => {
                      void Taro.navigateTo({ url: `/subpackages/local/settlement-detail/index?id=${row.id}` })
                    }}
                  >
                    <View className='mw-card-head'>
                      <Text className='muted'>批次 {formatShortOrderNo(row.id)}</Text>
                      <View className={`merchant-wb-badge ${paid ? 'merchant-wb-badge--success' : 'merchant-wb-badge--info'}`}>
                        {paid ? '已线下结清' : '待线下打款'}
                      </View>
                    </View>

                    <View className='mw-amount-line' style={{ marginTop: 0, borderTop: 0, paddingTop: 0 }}>
                      <View>
                        <View className='muted'>包含核销订单 {row.receivable_count ?? 0} 笔</View>
                        <View className='muted' style={{ marginTop: '4rpx' }}>
                          建批时间：{formatMerchantDateTime(row.created_at)}
                        </View>
                      </View>
                      <Text className='mw-amount-main'>¥{row.amount}</Text>
                    </View>

                    {row.payment_reference && (
                      <View className='muted' style={{ marginTop: '10rpx' }}>
                        线下打款凭据：{row.payment_reference}
                      </View>
                    )}
                    {row.paid_at && (
                      <View className='muted' style={{ marginTop: '4rpx' }}>
                        线下打款时间：{formatMerchantDateTime(row.paid_at)}
                      </View>
                    )}

                    <View className='mw-link-row'>
                      <Text>查看批次订单明细与打款记录</Text>
                      <Icon name='ArrowRight' size={24} />
                    </View>
                  </View>
                )
              })}

              {settlements.hasNextPage && (
                <View className='mw-load-more'>
                  <Button
                    fill='outline'
                    loading={settlements.isFetchingNextPage}
                    onClick={() => { void settlements.fetchNextPage() }}
                  >
                    加载更多结算批次
                  </Button>
                </View>
              )}
              {!settlements.hasNextPage && settlementItems.length > 0 && (
                <View className='mw-load-more'>已显示全部结算批次</View>
              )}
            </>
          )}
        </>
      )}
    </View>
  )
}

export function MerchantFinancePage() {
  const session = useSession()
  return (
    <AuthGate>
      <Content key={session.epoch} />
    </AuthGate>
  )
}
