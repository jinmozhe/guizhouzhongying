import { useCallback, useEffect, useRef, useState } from 'react'
import Taro, { useReachBottom } from '@tarojs/taro'
import { Image, Input, Text, View } from '@tarojs/components'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type {
  RedemptionConfirmInput,
  RedemptionPreviewRead,
  ResponseModelMerchantOverviewRead,
  ResponseModelOperationIntentRead,
  ResponseModelPageResultVoucherRead,
  ResponseModelRedemptionPreviewRead,
  ResponseModelVoucherRead,
  VoucherRead,
} from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { QueryState } from '@/components/QueryState'
import { privateRequest, sessionScope, useSession } from '@/lib/session'
import { assetUrl } from '@/platform/media'
import { dangerModalColors } from '@/styles/colors'
import {
  consumePendingScanCode,
  describeItemFallback,
  formatMerchantDateTime,
  formatShortOrderNo,
  formatSpecSummary,
  isScanCancelledError,
  settlementStatusLabel,
} from './merchant-scan-handoff'
import './merchant-workbench.scss'

type DateRange = 'all' | 'today' | '7d' | 'month'

const dateRangeOptions: Array<{ value: DateRange; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: 'month', label: '本月' },
]

/** 商家核销记录页；仅当从商家工作台扫码跳入时在顶部按需展示待确认核销明细与结果卡，不包含手工输码功能。 */
function Content() {
  const session = useSession()
  const [preview, setPreview] = useState<RedemptionPreviewRead>()
  const [previewCode, setPreviewCode] = useState('')
  const [pending, setPending] = useState<RedemptionConfirmInput>()
  const [lastRedeemed, setLastRedeemed] = useState<{ orderId: string; grossAmount: string; redeemedAt: string } | null>(null)
  const [scanNotice, setScanNotice] = useState('')
  const [dateRange, setDateRange] = useState<DateRange>('all')
  const [searchDraft, setSearchDraft] = useState('')
  const [orderSearch, setOrderSearch] = useState('')
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const lock = useRef(false)
  const autoTriggered = useRef(false)

  const overview = useQuery({
    queryKey: ['private', 'merchant-overview', session.epoch],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelMerchantOverviewRead>('/merchant/overview', { signal }),
  })

  const records = useInfiniteQuery({
    queryKey: ['private', 'redemptions', session.epoch, dateRange, orderSearch],
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const searchQuery = orderSearch ? `&order_search=${encodeURIComponent(orderSearch)}` : ''
      return privateRequest<ResponseModelPageResultVoucherRead>(
        `/merchant/redemptions?page=${pageParam}&page_size=10&date_range=${encodeURIComponent(dateRange)}${searchQuery}`,
        { signal },
      )
    },
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  useReachBottom(() => {
    if (records.hasNextPage && !records.isFetchingNextPage) {
      void records.fetchNextPage()
    }
  })

  const lookup = useMutation({
    mutationFn: async (scannedCode: string) => {
      const value = scannedCode.trim()
      if (!value) throw new Error('未识别到有效核销码')
      const result = await privateRequest<ResponseModelRedemptionPreviewRead>('/merchant/redemptions/preview', {
        method: 'POST',
        data: { code: value },
      })
      if (session.epoch !== sessionScope()) return
      setPreview(result)
      setPreviewCode(value)
      setLastRedeemed(null)
    },
  })

  const triggerScanAndPreview = useCallback(async () => {
    setScanNotice('')
    try {
      const result = await Taro.scanCode({ onlyFromCamera: true, scanType: ['qrCode'] })
      const scanned = (result.result || '').trim()
      if (!scanned) {
        setScanNotice('未识别到有效核销码，请重新扫码。')
        return
      }
      setPreview(undefined)
      setPreviewCode('')
      setLastRedeemed(null)
      lookup.mutate(scanned)
    } catch (error) {
      if (!isScanCancelledError(error)) {
        setScanNotice('扫码未完成或相机权限未授权，请检查相机权限后重试。')
      }
    }
  }, [lookup])

  // 若从商家工作台“扫码核销顾客订单”跳入，进入后自动从内存取出核销码并发起预览。
  useEffect(() => {
    if (autoTriggered.current) return
    autoTriggered.current = true
    const handoffCode = consumePendingScanCode(session.epoch)
    if (handoffCode) {
      lookup.mutate(handoffCode)
    }
  }, [lookup, session.epoch])

  const confirm = useMutation({
    mutationFn: async () => {
      if (lock.current || session.epoch !== sessionScope()) return
      lock.current = true
      try {
        let payload = pending
        const grossToDisplay = preview?.order_gross_amount ?? '0.00'
        if (!payload) {
          if (!preview || !previewCode) throw new Error('请重新扫描顾客核销码')
          const summaryText = preview.items.join('；')
          const answer = await Taro.showModal({
            ...dangerModalColors,
            title: '确认整单核销',
            content: `${summaryText}。成交总额 ¥${preview.order_gross_amount}（全额计入应收），确认顾客已消费全部商品？`,
          })
          if (!answer.confirm || session.epoch !== sessionScope()) return
          const intent = await privateRequest<ResponseModelOperationIntentRead>('/checkout/intent')
          if (session.epoch !== sessionScope()) return
          payload = { request_id: intent.request_id, order_id: preview.order_id, code: previewCode }
          setPending(payload)
        }
        const confirmed = await privateRequest<ResponseModelVoucherRead>('/merchant/redemptions/confirm', {
          method: 'POST',
          data: payload,
        })
        if (session.epoch !== sessionScope()) return
        setPending(undefined)
        setPreview(undefined)
        setPreviewCode('')
        setLastRedeemed({
          orderId: confirmed.order_id,
          grossAmount: grossToDisplay,
          redeemedAt: confirmed.redeemed_at ?? new Date().toISOString(),
        })
        void overview.refetch()
        void records.refetch()
        await Taro.showToast({ title: '整单核销成功', icon: 'success' })
      } finally {
        lock.current = false
      }
    },
  })

  const merchantDisabled = overview.data?.is_active === false
  const busy = lookup.isPending || confirm.isPending
  const recordItems: VoucherRead[] = records.data?.pages.flatMap((page) => page.items) ?? []
  const totalRecords = records.data?.pages[0]?.total ?? 0

  return (
    <View className='mw-page'>
      {merchantDisabled && (
        <View className='merchant-wb-alert' style={{ marginTop: 0, marginBottom: '20rpx' }}>
          当前门店已停用，暂停扫码核销；历史核销记录仍可只读查看。
        </View>
      )}

      {lookup.isPending && <QueryState title='正在读取扫码核销订单明细' />}
      {scanNotice && (
        <View className='merchant-wb-alert' style={{ marginTop: 0, marginBottom: '20rpx' }} role='alert'>
          {scanNotice}
        </View>
      )}
      {(lookup.error || confirm.error) && (
        <QueryState title='核销操作未完成，请核对提示' error={lookup.error ?? confirm.error} />
      )}

      {lastRedeemed && (
        <View className='mw-success-banner'>
          <View className='mw-success-title'>
            <Icon name='Check' size={36} />
            <Text>整单核销成功</Text>
          </View>
          <View className='mw-success-desc'>
            订单 {formatShortOrderNo(lastRedeemed.orderId)} 已完成核销，应收 ¥{lastRedeemed.grossAmount} 已入账。
          </View>
          <View className='muted' style={{ marginTop: '8rpx' }}>
            核销时间：{formatMerchantDateTime(lastRedeemed.redeemedAt)}
          </View>
          <View className='mw-action-row'>
            <Button block type='primary' disabled={merchantDisabled || busy} onClick={() => { void triggerScanAndPreview() }}>
              继续扫码核销
            </Button>
            <Button block fill='outline' onClick={() => { void Taro.navigateTo({ url: '/subpackages/local/finance/index' }) }}>
              查看应收账单
            </Button>
          </View>
        </View>
      )}

      {(preview || pending) && (
        <View className='mw-card'>
          <View className='mw-card-head'>
            <Text className='mw-card-title'>待确认核销明细</Text>
            <View className='merchant-wb-badge merchant-wb-badge--info'>整单一次核销</View>
          </View>

          {preview && (
            <>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>核销门店</Text>
                <Text className='mw-kv-value'>{preview.merchant_name}</Text>
              </View>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>订单编号</Text>
                <Text className='mw-kv-value'>{formatShortOrderNo(preview.order_id)}</Text>
              </View>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>订单类型</Text>
                <Text className='mw-kv-value'>{preview.fulfillment_mode === 'home_delivery' ? '送货上门' : '到店核销'}</Text>
              </View>
              {preview.delivery_address && (
                <View className='mw-kv-row'>
                  <Text className='mw-kv-label'>送货地址</Text>
                  <Text className='mw-kv-value'>
                    {preview.delivery_address.receiver_name} · {preview.delivery_address.full_address}
                  </Text>
                </View>
              )}
              {preview.order_created_at && (
                <View className='mw-kv-row'>
                  <Text className='mw-kv-label'>下单时间</Text>
                  <Text className='mw-kv-value'>{formatMerchantDateTime(preview.order_created_at)}</Text>
                </View>
              )}
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>核销有效期至</Text>
                <Text className='mw-kv-value'>{formatMerchantDateTime(preview.expires_at)}</Text>
              </View>

              <View className='mw-divider-top'>
                {preview.item_details && preview.item_details.length > 0
                  ? preview.item_details.map((detail, index) => {
                    const spec = formatSpecSummary(detail.specifications)
                    return (
                      <View className='mw-item-row' key={`${detail.sku_code}-${index}`}>
                        <View className='mw-item-name'>{detail.product_name}</View>
                        <View className='mw-item-meta'>
                          <Text>{spec || '默认规格'} · 单价 ¥{detail.unit_price}</Text>
                          <Text>× {detail.quantity}（¥{detail.line_amount}）</Text>
                        </View>
                      </View>
                    )
                  })
                  : preview.items.map((item, index) => (
                    <View className='mw-item-row' key={`${index}-${item}`}>
                      <View className='mw-item-name'>{item}</View>
                    </View>
                  ))}
              </View>

              <View className='mw-amount-line'>
                <View>
                  <View className='muted'>成交总额（全额计入商家应收）</View>
                  <View className='muted' style={{ marginTop: '4rpx' }}>
                    微信现金 ¥{preview.cash_amount ?? '0.00'} · 积分抵扣 {preview.points_deduction ?? 0} 分
                  </View>
                </View>
                <Text className='mw-amount-main'>¥{preview.order_gross_amount}</Text>
              </View>
            </>
          )}

          <View style={{ marginTop: '24rpx', display: 'flex', flexDirection: 'column', gap: '16rpx' }}>
            <Button
              block
              type='primary'
              disabled={merchantDisabled || busy}
              loading={confirm.isPending}
              onClick={() => confirm.mutate()}
            >
              {pending ? '查询并恢复原核销请求' : '确认顾客已消费，完成整单核销'}
            </Button>
            {!pending && (
              <Button
                block
                fill='outline'
                disabled={busy}
                onClick={() => {
                  setPreview(undefined)
                  setPreviewCode('')
                }}
              >
                取消并返回核销记录
              </Button>
            )}
          </View>
        </View>
      )}

      {overview.data && (
        <View className='mw-stats-grid-3'>
          <View className='mw-stat-box'>
            <Text className='mw-stat-label'>今日核销</Text>
            <Text className='mw-stat-value'>{overview.data.today_redeemed_count} 笔</Text>
            <Text className='mw-stat-sub'>¥{overview.data.today_redeemed_amount}</Text>
          </View>
          <View className='mw-stat-box'>
            <Text className='mw-stat-label'>本月核销</Text>
            <Text className='mw-stat-value'>{overview.data.month_redeemed_count} 笔</Text>
            <Text className='mw-stat-sub'>¥{overview.data.month_redeemed_amount}</Text>
          </View>
          <View className='mw-stat-box'>
            <Text className='mw-stat-label'>累计核销</Text>
            <Text className='mw-stat-value'>{overview.data.total_redeemed_count} 笔</Text>
            <Text className='mw-stat-sub'>¥{overview.data.total_redeemed_amount}</Text>
          </View>
        </View>
      )}

      <View className='mw-filter-row'>
        {dateRangeOptions.map((item) => (
          <View
            key={item.value}
            className={`mw-chip${dateRange === item.value ? ' mw-chip--active' : ''}`}
            onClick={() => setDateRange(item.value)}
          >
            {item.label}
          </View>
        ))}
      </View>

      <View className='mw-search-bar'>
        <Icon name='Search' size={28} />
        <Input
          className='mw-search-input'
          placeholderClass='input-placeholder'
          value={searchDraft}
          placeholder='按订单编号片段搜索'
          confirmType='search'
          onInput={(event) => setSearchDraft(event.detail.value)}
          onConfirm={() => setOrderSearch(searchDraft.trim())}
        />
        {orderSearch && (
          <Text
            className='mw-search-clear'
            onClick={() => {
              setSearchDraft('')
              setOrderSearch('')
            }}
          >
            清除
          </Text>
        )}
        <Text className='mw-search-action' onClick={() => setOrderSearch(searchDraft.trim())}>
          搜索
        </Text>
      </View>

      {records.isPending && <QueryState title='正在读取核销记录' />}
      {records.isError && (
        <QueryState
          title='核销记录读取失败'
          error={records.error}
          retry={() => { void records.refetch() }}
        />
      )}
      {records.data && !records.isError && (
        <>
          <View className='muted' style={{ marginBottom: '16rpx' }}>
            当前条件共 {totalRecords} 笔核销记录
          </View>
          {recordItems.length === 0 && <QueryState title='当前条件下暂无核销记录' />}
          {recordItems.map((row) => {
            const badge = settlementStatusLabel(row.settlement_status)
            const isExpanded = expandedOrderId === row.order_id
            return (
              <View
                className='mw-card'
                key={row.order_id}
                onClick={() => setExpandedOrderId(isExpanded ? null : row.order_id)}
              >
                <View className='mw-card-head'>
                  <View className='ms-order-head-left'>
                    <View className={`merchant-wb-badge ${row.fulfillment_mode === 'home_delivery' ? 'merchant-wb-badge--primary' : 'merchant-wb-badge--info'}`}>
                      {row.fulfillment_mode === 'home_delivery' ? '送货上门' : '到店核销'}
                    </View>
                    <Text className='muted'>订单 {formatShortOrderNo(row.order_id)}</Text>
                  </View>
                  <View className={`merchant-wb-badge merchant-wb-badge--${badge.tone}`}>
                    {badge.text}
                  </View>
                </View>

                {row.item_details && row.item_details.length > 0
                  ? row.item_details.map((detail, idx) => (
                    <View className='mw-item-row' key={`${detail.sku_code}-${idx}`}>
                      <View className='mw-item-name'>{describeItemFallback(detail)}</View>
                      {isExpanded && (
                        <View className='mw-item-meta'>
                          <Text>单价 ¥{detail.unit_price} · 行积分 {detail.points_deduction} 分</Text>
                          <Text>小计 ¥{detail.line_amount}</Text>
                        </View>
                      )}
                    </View>
                  ))
                  : row.items?.map((item, idx) => (
                    <View className='mw-item-row' key={`${row.order_id}-${idx}`}>
                      <View className='mw-item-name'>{item}</View>
                    </View>
                  ))}

                <View className='mw-amount-line'>
                  <View>
                    <View className='muted'>
                      核销：{formatMerchantDateTime(row.redeemed_at)}
                      {row.redemption_method === 'photo_delivery'
                        ? ' · 拍照自动核销'
                        : row.redemption_method === 'merchant_confirm'
                          ? ' · 商家确认送达'
                          : row.redemption_method === 'admin_confirm'
                            ? ' · 平台确认完成'
                            : row.redemption_method === 'code_scan'
                              ? ' · 扫码核销'
                              : ''}
                    </View>
                    <View className='muted' style={{ marginTop: '4rpx' }}>
                      现金 ¥{row.cash_amount ?? '0.00'} · 积分 {row.points_deduction ?? 0} 分
                    </View>
                  </View>
                  <Text className='mw-amount-main'>¥{row.order_gross_amount ?? '0.00'}</Text>
                </View>

                {isExpanded && (
                  <View style={{ marginTop: '12rpx' }}>
                    <View className='muted wrap'>完整订单 ID：{row.order_id}</View>
                    {row.delivery_proof_url && (() => {
                      let fullUrl = ''
                      let thumbUrl = ''
                      try { fullUrl = assetUrl(row.delivery_proof_url) } catch { fullUrl = '' }
                      try { thumbUrl = assetUrl(row.delivery_proof_thumb_url ?? row.delivery_proof_url) } catch { thumbUrl = fullUrl }
                      if (!fullUrl) return null
                      return (
                        <View
                          className='ms-proof-box'
                          onClick={(event) => {
                            event.stopPropagation()
                            void Taro.previewImage({ current: fullUrl, urls: [fullUrl] })
                          }}
                        >
                          <Text className='muted'>送达拍照凭证（点击查看大图）：</Text>
                          <Image className='ms-proof-thumb' src={thumbUrl} mode='aspectFill' webp />
                        </View>
                      )
                    })()}
                    {row.settlement_id && (
                      <View
                        className='mw-link-row'
                        onClick={(event) => {
                          event.stopPropagation()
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
                )}
              </View>
            )
          })}

          {records.hasNextPage && (
            <View className='mw-load-more'>
              <Button
                fill='outline'
                loading={records.isFetchingNextPage}
                onClick={() => { void records.fetchNextPage() }}
              >
                加载更多核销记录
              </Button>
            </View>
          )}
          {!records.hasNextPage && recordItems.length > 0 && (
            <View className='mw-load-more'>已显示全部核销记录</View>
          )}
        </>
      )}
    </View>
  )
}

export function RedemptionPage() {
  const session = useSession()
  return (
    <AuthGate>
      <Content key={session.epoch} />
    </AuthGate>
  )
}
