import { useEffect, useRef, useState } from 'react'
import Taro, { useReachBottom, useRouter, useShareAppMessage } from '@tarojs/taro'
import { Button as NativeButton, Text, View } from '@tarojs/components'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type {
  MerchantPendingOrderRead,
  MerchantStoreProductRead,
  ResponseModelMerchantStoreRead,
  ResponseModelOperationIntentRead,
  ResponseModelPageResultMerchantPendingOrderRead,
  ResponseModelPageResultMerchantStoreProductRead,
  ResponseModelRedemptionBatchConfirmRead,
  ResponseModelVoucherRead,
} from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { ProductImage } from '@/components/ProductImage'
import { QueryState } from '@/components/QueryState'
import { ApiError } from '@/lib/api'
import { queryClient } from '@/lib/query'
import { privateDeliveryProofUpload, privateRequest, sessionScope, useSession } from '@/lib/session'
import { dangerModalColors } from '@/styles/colors'
import {
  describeItemFallback,
  formatMerchantDateTime,
  formatRemainDuration,
  formatShortOrderNo,
  isScanCancelledError,
} from './merchant-scan-handoff'
import './merchant-workbench.scss'

type StoreTab = 'pending' | 'products'
type PendingSort = 'expiring' | 'newest'
type PendingModeFilter = 'all' | 'home_delivery' | 'local'

const MAX_BATCH_CONFIRM = 20

/** 将元金额字符串汇总为精确两位小数，避免浮点累加误差。 */
function sumGrossAmounts(items: MerchantPendingOrderRead[]): string {
  const totalCents = items.reduce((acc, item) => acc + Math.round(Number(item.order_gross_amount) * 100), 0)
  return (totalCents / 100).toFixed(2)
}

/** 提取简洁规格标题（如“2-3 人餐”或“大份 / 微辣”），无规格时兜底“默认规格”。 */
function formatSkuLabel(specifications: Record<string, string> | undefined): string {
  if (!specifications) return '默认规格'
  const values = Object.values(specifications).map((item) => item.trim()).filter(Boolean)
  return values.length > 0 ? values.join(' / ') : '默认规格'
}

/** 拆分价格整数与小数部分，用于大中小号价格红排版。 */
function splitPriceParts(price: string): { intPart: string; decPart: string } {
  const cleaned = price.trim()
  const dotIndex = cleaned.indexOf('.')
  if (dotIndex === -1) return { intPart: cleaned || '0', decPart: '' }
  return { intPart: cleaned.slice(0, dotIndex) || '0', decPart: cleaned.slice(dotIndex) }
}

function productStatusBadge(status: MerchantStoreProductRead['status']): { text: string; tone: 'success' | 'warning' } {
  if (status === 'on_sale') return { text: '在售', tone: 'success' }
  if (status === 'off_sale') return { text: '已下架', tone: 'warning' }
  return { text: '草稿', tone: 'warning' }
}

function Content() {
  const session = useSession()
  const router = useRouter()
  const directBatchEntry = router.params.batch === '1'
  const initialTab: StoreTab = directBatchEntry ? 'pending' : (router.params.tab === 'products' ? 'products' : 'pending')
  const initialMode: PendingModeFilter = directBatchEntry
    ? 'home_delivery'
    : (router.params.mode === 'home_delivery' || router.params.mode === 'local' ? router.params.mode : 'all')
  const [activeTab, setActiveTab] = useState<StoreTab>(initialTab)
  const [pendingSort, setPendingSort] = useState<PendingSort>('expiring')
  const [modeFilter, setModeFilter] = useState<PendingModeFilter>(initialMode)
  const [photoBusyOrderId, setPhotoBusyOrderId] = useState<string | null>(null)
  const [batchMode, setBatchMode] = useState(directBatchEntry)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const [actionNotice, setActionNotice] = useState('')
  const pendingPhotoRequests = useRef<Record<string, { requestId: string; proofAssetId: string }>>({})
  const pendingBatchRequest = useRef<{ requestId: string; orderIds: string[]; key: string } | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (directBatchEntry) {
      void Taro.setNavigationBarTitle({ title: '批量核销' }).catch(() => undefined)
    }
  }, [directBatchEntry])

  useEffect(() => {
    const timer = globalThis.setInterval(() => setNowMs(Date.now()), 60000)
    return () => globalThis.clearInterval(timer)
  }, [])

  const store = useQuery({
    queryKey: ['private', 'merchant-store', session.epoch],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelMerchantStoreRead>('/merchant/store', { signal }),
  })

  const pendingOrders = useInfiniteQuery({
    queryKey: ['private', 'merchant-pending-orders', session.epoch, pendingSort, modeFilter],
    enabled: activeTab === 'pending',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const modeQuery = modeFilter !== 'all' ? `&fulfillment_mode=${encodeURIComponent(modeFilter)}` : ''
      return privateRequest<ResponseModelPageResultMerchantPendingOrderRead>(
        `/merchant/pending-orders?page=${pageParam}&page_size=10&sort=${pendingSort}${modeQuery}`,
        { signal },
      )
    },
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  const photoConfirm = useMutation({
    mutationFn: async (order: MerchantPendingOrderRead) => {
      if (!store.data?.is_active || photoBusyOrderId) return
      setActionNotice('')
      setPhotoBusyOrderId(order.order_id)
      try {
        let cached = pendingPhotoRequests.current[order.order_id]
        if (!cached) {
          const media = await Taro.chooseMedia({
            count: 1,
            mediaType: ['image'],
            sourceType: ['camera', 'album'],
            sizeType: ['compressed'],
          })
          const filePath = media.tempFiles?.[0]?.tempFilePath
          if (!filePath || session.epoch !== sessionScope()) return
          const answer = await Taro.showModal({
            ...dangerModalColors,
            title: '确认拍照送达并自动核销',
            content: `订单 ${formatShortOrderNo(order.order_id)}（成交总额 ¥${order.order_gross_amount}）确认已送达小区物业或顾客处？提交照片后将自动完成整单核销并计入商家应收，不可撤销。`,
          })
          if (!answer.confirm || session.epoch !== sessionScope()) return
          const uploaded = await privateDeliveryProofUpload(filePath)
          if (session.epoch !== sessionScope()) return
          const intent = await privateRequest<ResponseModelOperationIntentRead>('/checkout/intent')
          if (session.epoch !== sessionScope()) return
          cached = { requestId: intent.request_id, proofAssetId: uploaded.id }
          pendingPhotoRequests.current[order.order_id] = cached
        }
        await privateRequest<ResponseModelVoucherRead>('/merchant/redemptions/photo-confirm', {
          method: 'POST',
          data: {
            request_id: cached.requestId,
            order_id: order.order_id,
            proof_asset_id: cached.proofAssetId,
          },
        })
        if (session.epoch !== sessionScope()) return
        delete pendingPhotoRequests.current[order.order_id]
        await Promise.all([
          store.refetch(),
          pendingOrders.refetch(),
          queryClient.invalidateQueries({ queryKey: ['private', 'merchant-overview'] }),
          queryClient.invalidateQueries({ queryKey: ['private', 'redemptions'] }),
        ])
        await Taro.showToast({ title: '拍照送达核销成功', icon: 'success' })
      } catch (error) {
        if (!isScanCancelledError(error)) {
          setActionNotice(error instanceof Error ? error.message : '拍照核销未完成，请核对订单状态后重试')
        }
      } finally {
        setPhotoBusyOrderId(null)
      }
    },
  })

  const batchConfirm = useMutation({
    mutationFn: async (targets: MerchantPendingOrderRead[]) => {
      if (!store.data?.is_active || photoBusyOrderId || targets.length === 0) return
      setActionNotice('')
      const orderIds = targets.map((item) => item.order_id)
      const selectionKey = [...orderIds].sort().join(',')
      const totalGross = sumGrossAmounts(targets)
      const answer = await Taro.showModal({
        ...dangerModalColors,
        title: '确认批量送达并完成核销',
        content: `已选 ${orderIds.length} 笔送货上门订单，合计成交总额 ¥${totalGross}（全额计入商家应收）。确认均已送达小区物业或顾客处？提交后立即完成且不可撤销。`,
      })
      if (!answer.confirm || session.epoch !== sessionScope()) return
      let cached = pendingBatchRequest.current
      if (!cached || cached.key !== selectionKey) {
        const intent = await privateRequest<ResponseModelOperationIntentRead>('/checkout/intent')
        if (session.epoch !== sessionScope()) return
        cached = { requestId: intent.request_id, orderIds, key: selectionKey }
        pendingBatchRequest.current = cached
      }
      try {
        const result = await privateRequest<ResponseModelRedemptionBatchConfirmRead>('/merchant/redemptions/batch-confirm', {
          method: 'POST',
          data: {
            request_id: cached.requestId,
            order_ids: cached.orderIds,
          },
        })
        if (session.epoch !== sessionScope()) return
        pendingBatchRequest.current = null
        setSelectedOrderIds([])
        if (!directBatchEntry) setBatchMode(false)
        await Promise.all([
          store.refetch(),
          pendingOrders.refetch(),
          queryClient.invalidateQueries({ queryKey: ['private', 'merchant-overview'] }),
          queryClient.invalidateQueries({ queryKey: ['private', 'redemptions'] }),
        ])
        await Taro.showToast({ title: `已批量完成 ${result.confirmed_count} 笔订单`, icon: 'success' })
      } catch (error) {
        if (session.epoch !== sessionScope()) return
        if (error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)) {
          // 服务端明确拒绝（整批事务已回滚）：清理原批次请求号并刷新列表，方便商家剔除冲突单后重提。
          pendingBatchRequest.current = null
          void Promise.all([store.refetch(), pendingOrders.refetch()])
        }
        setActionNotice(error instanceof Error ? error.message : '批量确认送达未完成，请核对订单状态后重试')
      }
    },
  })

  function exitBatchMode() {
    setBatchMode(false)
    setSelectedOrderIds([])
    pendingBatchRequest.current = null
  }

  function enterBatchMode() {
    if (!store.data?.is_active || photoBusyOrderId || batchConfirm.isPending) return
    setActionNotice('')
    setModeFilter('home_delivery')
    setSelectedOrderIds([])
    pendingBatchRequest.current = null
    setBatchMode(true)
  }

  function toggleOrderSelection(orderId: string) {
    if (batchConfirm.isPending) return
    setActionNotice('')
    setSelectedOrderIds((previous) => {
      if (previous.includes(orderId)) {
        pendingBatchRequest.current = null
        return previous.filter((item) => item !== orderId)
      }
      if (previous.length >= MAX_BATCH_CONFIRM) {
        void Taro.showToast({ title: `单次最多批量完成 ${MAX_BATCH_CONFIRM} 笔订单`, icon: 'none' })
        return previous
      }
      pendingBatchRequest.current = null
      return [...previous, orderId]
    })
  }

  const storeProducts = useInfiniteQuery({
    queryKey: ['private', 'merchant-store-products', session.epoch],
    enabled: activeTab === 'products',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      privateRequest<ResponseModelPageResultMerchantStoreProductRead>(
        `/merchant/products?page=${pageParam}&page_size=10`,
        { signal },
      ),
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  useReachBottom(() => {
    if (activeTab === 'pending' && pendingOrders.hasNextPage && !pendingOrders.isFetchingNextPage) {
      void pendingOrders.fetchNextPage()
    } else if (activeTab === 'products' && storeProducts.hasNextPage && !storeProducts.isFetchingNextPage) {
      void storeProducts.fetchNextPage()
    }
  })

  // 配置转发卡片：引导微信好友或老顾客直接进入公开门店主页下单到店核销。
  useShareAppMessage(() => {
    const info = store.data
    if (!info) {
      return { title: '众赢生活到店精选', path: '/pages/home/index' }
    }
    return {
      title: `${info.name} · 欢迎线上选购到店核销`,
      path: `/subpackages/local/merchant/index?id=${info.id}`,
    }
  })

  const pendingItems: MerchantPendingOrderRead[] = pendingOrders.data?.pages.flatMap((page) => page.items) ?? []
  const productItems: MerchantStoreProductRead[] = storeProducts.data?.pages.flatMap((page) => page.items) ?? []
  const hasPendingOrders = pendingItems.length > 0 || (pendingOrders.isPending && (store.data?.pending_voucher_count ?? 0) > 0)
  const selectableHomeDeliveryOrders = pendingItems.filter((item) => item.fulfillment_mode === 'home_delivery')
  const selectableIdSet = new Set(selectableHomeDeliveryOrders.map((item) => item.order_id))
  const effectiveSelectedIds = selectedOrderIds.filter((id) => selectableIdSet.has(id))
  const selectedOrders = selectableHomeDeliveryOrders.filter((item) => effectiveSelectedIds.includes(item.order_id))
  const selectedTotalGross = sumGrossAmounts(selectedOrders)
  const maxSelectableCount = Math.min(selectableHomeDeliveryOrders.length, MAX_BATCH_CONFIRM)
  const isAllSelectableChecked = maxSelectableCount > 0 && effectiveSelectedIds.length >= maxSelectableCount

  function handleToggleSelectAll() {
    if (batchConfirm.isPending || maxSelectableCount === 0) return
    setActionNotice('')
    pendingBatchRequest.current = null
    if (isAllSelectableChecked) {
      setSelectedOrderIds([])
      return
    }
    const nextIds = selectableHomeDeliveryOrders.slice(0, MAX_BATCH_CONFIRM).map((item) => item.order_id)
    setSelectedOrderIds(nextIds)
    if (selectableHomeDeliveryOrders.length > MAX_BATCH_CONFIRM) {
      void Taro.showToast({ title: `已选中前 ${MAX_BATCH_CONFIRM} 笔待送货订单`, icon: 'none' })
    }
  }

  return (
    <View className={`mw-page${activeTab === 'pending' && batchMode ? ' mw-page--batch' : ''}`}>
      {!directBatchEntry && store.isPending && <QueryState title='正在读取门店资料' />}
      {store.isError && (
        <QueryState title='门店资料读取失败' error={store.error} retry={() => { void store.refetch() }} />
      )}
      {directBatchEntry && store.data && !store.data.is_active && (
        <View className='merchant-wb-alert' style={{ marginTop: 0, marginBottom: '20rpx' }}>
          当前门店已停用，暂停批量核销。
        </View>
      )}

      {!directBatchEntry && store.data && !store.isError && (
        <View className='ms-card'>
          <View className='ms-head'>
            <View className={`ms-logo${store.data.logo_url ? '' : ' ms-logo--placeholder'}`}>
              {store.data.logo_url
                ? <ProductImage url={store.data.logo_url} mode='aspectFit' />
                : <Icon name='Store' size={52} />}
            </View>
            <View className='ms-head-info'>
              <Text className='ms-name'>{store.data.name}</Text>
              <View className={`ms-status-badge ${store.data.is_active ? 'merchant-wb-badge--success' : 'merchant-wb-badge--warning'}`}>
                {store.data.is_active ? '营业中' : '已停用'}
              </View>
            </View>
          </View>

          <View className='ms-kpi-strip'>
            <View className='ms-kpi-col' onClick={() => setActiveTab('products')}>
              <View className='ms-kpi-val'>
                <Text className='ms-kpi-num'>{store.data.on_sale_product_count}</Text>
                <Text className='ms-kpi-unit'>件</Text>
              </View>
              <Text className='ms-kpi-label'>在售商品</Text>
            </View>
            <View className='ms-kpi-col ms-kpi-col--divider' onClick={() => setActiveTab('pending')}>
              <View className='ms-kpi-val'>
                <Text className='ms-kpi-num'>{store.data.pending_voucher_count}</Text>
                <Text className='ms-kpi-unit'>单</Text>
              </View>
              <Text className='ms-kpi-label'>待核销</Text>
            </View>
          </View>

          <View className='ms-info-list'>
            <View className='ms-info-row'>
              <Text className='ms-info-label'>营业时间</Text>
              <Text className='ms-info-val ms-info-val--num'>{store.data.business_hours || '待平台补充'}</Text>
            </View>
            <View className='ms-info-row'>
              <Text className='ms-info-label'>公开联系电话</Text>
              <Text className='ms-info-val ms-info-val--num'>{store.data.public_phone || '待平台补充'}</Text>
            </View>
            <View className='ms-info-row'>
              <Text className='ms-info-label'>线下地址</Text>
              <Text className='ms-info-val'>{store.data.address || '待平台补充'}</Text>
            </View>

            {store.data.has_coordinates ? (
              <View className='ms-info-row'>
                <Text className='ms-info-label'>地图导航坐标</Text>
                <Text className='ms-info-val'>已配置</Text>
              </View>
            ) : (
              <View className='ms-coord-alert'>
                <View className='ms-coord-left'>
                  <Icon name='Warning' size={30} />
                  <Text>地图导航坐标</Text>
                </View>
                <View className='ms-coord-right'>
                  <Text className='ms-coord-status'>未配置</Text>
                  <Text className='ms-coord-sub'>消费者无法一键导航</Text>
                </View>
              </View>
            )}

            <View className='ms-info-row'>
              <Text className='ms-info-label'>门店相册</Text>
              <Text className='ms-info-val ms-info-val--num'>{store.data.album_image_count} 张</Text>
            </View>
            <View className='ms-info-row ms-info-row--last'>
              <Text className='ms-info-label'>核销授权手机</Text>
              <Text className='ms-info-val ms-info-val--num'>{store.data.auth_phone_masked}</Text>
            </View>
          </View>

          <View className='ms-action-row'>
            <NativeButton
              className='ms-preview-btn'
              onClick={() => {
                void Taro.navigateTo({ url: `/subpackages/local/merchant/index?id=${store.data.id}` })
              }}
            >
              <Icon name='Eye' size={30} />
              <Text>预览公开主页</Text>
            </NativeButton>
            <NativeButton className='ms-share-btn' openType='share'>
              <Icon name='Share' size={28} />
              <Text>转发店铺</Text>
            </NativeButton>
          </View>

          <View
            className='ms-help-row'
            onClick={() => { void Taro.navigateTo({ url: '/subpackages/service/help/index' }) }}
          >
            <View className='ms-help-text'>
              <Text className='ms-help-muted'>资料、相册或商品库存需修改？</Text>
              <Text className='ms-help-link'>联系平台运营</Text>
            </View>
            <Icon className='ms-help-arrow' name='ArrowRight' size={24} />
          </View>
        </View>
      )}

      {!directBatchEntry && (
        <View className='ms-tabs'>
          <View
            className={`ms-tab${activeTab === 'pending' ? ' ms-tab--active' : ''}`}
            onClick={() => setActiveTab('pending')}
          >
            待核销备货（{store.data ? store.data.pending_voucher_count : 0}）
          </View>
          <View
            className={`ms-tab${activeTab === 'products' ? ' ms-tab--active' : ''}`}
            onClick={() => {
              exitBatchMode()
              setActiveTab('products')
            }}
          >
            在售商品（{store.data ? store.data.on_sale_product_count : 0}）
          </View>
        </View>
      )}

      {activeTab === 'pending' && (
        <>
          {!directBatchEntry && (
            <View className='ms-mode-bar'>
              <View className='ms-mode-chips'>
                <View
                  className={`ms-sort-chip${modeFilter === 'all' ? ' ms-sort-chip--active' : ''}`}
                  onClick={() => {
                    exitBatchMode()
                    setModeFilter('all')
                  }}
                >
                  全部待核销
                </View>
                <View
                  className={`ms-sort-chip${modeFilter === 'home_delivery' ? ' ms-sort-chip--active' : ''}`}
                  onClick={() => setModeFilter('home_delivery')}
                >
                  送货上门
                </View>
                <View
                  className={`ms-sort-chip${modeFilter === 'local' ? ' ms-sort-chip--active' : ''}`}
                  onClick={() => {
                    exitBatchMode()
                    setModeFilter('local')
                  }}
                >
                  到店核销
                </View>
              </View>
              {store.data?.is_active && (
                <NativeButton
                  className={`ms-batch-toggle${batchMode ? ' ms-batch-toggle--active' : ''}`}
                  disabled={!!photoBusyOrderId || batchConfirm.isPending}
                  onClick={() => {
                    if (batchMode) exitBatchMode()
                    else enterBatchMode()
                  }}
                >
                  <Text>{batchMode ? '取消批量' : '批量完成'}</Text>
                </NativeButton>
              )}
            </View>
          )}

          {actionNotice && (
            <View className='merchant-wb-alert' style={{ marginTop: 0, marginBottom: '20rpx' }} role='alert'>
              {actionNotice}
            </View>
          )}

          {hasPendingOrders && (
            <>
              <View className='ms-safety-banner'>
                <Icon className='ms-safety-icon' name='ShieldCheck' size={32} />
                <Text className='ms-safety-text'>
                  {directBatchEntry
                    ? '请选择已送达小区物业或顾客处的送货上门订单（单次最多 20 笔，免拍照），勾选后点击底部「批量确认送达」即可完成。如需单笔拍照留证，请前往「我的门店」操作；到店核销单继续扫码核销。'
                    : '送货上门订单大多送至小区物业代收点自取，少数直接送货到家。单笔支持拍照留证自动核销，也可点击「批量完成」多选送货上门订单免拍照快捷完成。到店核销单继续隐藏手机号，需顾客到店出示二维码扫码核销。'}
                </Text>
              </View>

              <View className='ms-sort-row'>
                <View
                  className={`ms-sort-chip${pendingSort === 'expiring' ? ' ms-sort-chip--active' : ''}`}
                  onClick={() => setPendingSort('expiring')}
                >
                  临近到期优先
                </View>
                <View
                  className={`ms-sort-chip${pendingSort === 'newest' ? ' ms-sort-chip--active' : ''}`}
                  onClick={() => setPendingSort('newest')}
                >
                  最新下单优先
                </View>
              </View>
            </>
          )}

          {pendingOrders.isPending && <QueryState title='正在读取待核销订单' />}
          {pendingOrders.isError && (
            <QueryState
              title='待核销订单读取失败'
              error={pendingOrders.error}
              retry={() => { void pendingOrders.refetch() }}
            />
          )}
          {pendingOrders.data && !pendingOrders.isError && (
            <>
              {pendingItems.length === 0 && (
                <View className='ms-empty'>
                  <View className='ms-empty-circle'>
                    <Icon name='Order' size={52} />
                  </View>
                  <View className='ms-empty-title'>
                    {modeFilter === 'home_delivery'
                      ? '当前暂无待送货上门订单'
                      : modeFilter === 'local'
                        ? '当前暂无待到店核销订单'
                        : '当前暂无待核销订单'}
                  </View>
                  <View className='ms-empty-sub'>顾客付款后，新订单将第一时间显示在这里</View>
                </View>
              )}
              {pendingItems.map((order) => {
                const remain = formatRemainDuration(order.expires_at, nowMs)
                const isHomeDelivery = order.fulfillment_mode === 'home_delivery'
                const addr = order.delivery_address
                const photoSubmitting = photoBusyOrderId === order.order_id
                const isBatchSelectable = batchMode && isHomeDelivery
                const isSelected = isBatchSelectable && effectiveSelectedIds.includes(order.order_id)
                return (
                  <View
                    className={`mw-card${isBatchSelectable ? ' ms-card--selectable' : ''}${isSelected ? ' ms-card--selected' : ''}`}
                    key={order.order_id}
                    onClick={() => {
                      if (isBatchSelectable) toggleOrderSelection(order.order_id)
                    }}
                  >
                    <View className='mw-card-head'>
                      <View className='ms-order-head-left'>
                        {isBatchSelectable && (
                          <View className={`ms-select-check${isSelected ? ' ms-select-check--checked' : ''}`}>
                            {isSelected && <Icon name='Check' size={22} />}
                          </View>
                        )}
                        <View className={`merchant-wb-badge ${isHomeDelivery ? 'merchant-wb-badge--primary' : 'merchant-wb-badge--info'}`}>
                          {isHomeDelivery ? '送货上门' : '到店核销'}
                        </View>
                        <Text className='muted'>
                          {order.buyer_display_name || '微信顾客'} · {formatShortOrderNo(order.order_id)}
                        </Text>
                      </View>
                      <View className={`merchant-wb-badge ${remain.urgent ? 'merchant-wb-badge--warning' : 'merchant-wb-badge--info'}`}>
                        {remain.text}
                      </View>
                    </View>

                    {isHomeDelivery && addr && (
                      <View className='ms-delivery-box'>
                        <View className='ms-delivery-row'>
                          <Icon name='Location' size={28} />
                          <View className='ms-delivery-content'>
                            <View className='ms-delivery-contact'>
                              <Text className='ms-delivery-name'>{addr.receiver_name}</Text>
                              <Text className='ms-delivery-mobile'>{addr.mobile}</Text>
                            </View>
                            <View className='ms-delivery-addr'>{addr.full_address}</View>
                          </View>
                        </View>
                      </View>
                    )}

                    {order.item_details && order.item_details.length > 0
                      ? order.item_details.map((detail, idx) => (
                        <View className='mw-item-row' key={`${detail.sku_code}-${idx}`}>
                          <View className='mw-item-name'>{describeItemFallback(detail)}</View>
                          <View className='mw-item-meta'>
                            <Text>单价 ¥{detail.unit_price}</Text>
                            <Text>小计 ¥{detail.line_amount}</Text>
                          </View>
                        </View>
                      ))
                      : order.items?.map((item, idx) => (
                        <View className='mw-item-row' key={`${order.order_id}-${idx}`}>
                          <View className='mw-item-name'>{item}</View>
                        </View>
                      ))}

                    <View className='mw-amount-line'>
                      <View>
                        <View className='muted'>支付：{formatMerchantDateTime(order.paid_at)}</View>
                        <View className='muted' style={{ marginTop: '4rpx' }}>
                          现金 ¥{order.cash_amount} · 积分 {order.points_deduction} 分
                        </View>
                      </View>
                      <Text className='mw-amount-main'>¥{order.order_gross_amount}</Text>
                    </View>

                    {isHomeDelivery && !batchMode && (
                      <View className='ms-delivery-actions'>
                        {addr?.mobile && (
                          <NativeButton
                            className='ms-delivery-btn ms-delivery-btn--outline'
                            onClick={() => {
                              void Taro.makePhoneCall({ phoneNumber: addr.mobile })
                                .catch(() => Taro.showToast({ title: '拨号未完成，可重新点击', icon: 'none' }))
                            }}
                          >
                            <Icon name='Phone' size={26} />
                            <Text>拨号</Text>
                          </NativeButton>
                        )}
                        <NativeButton
                          className='ms-delivery-btn ms-delivery-btn--primary'
                          disabled={!store.data?.is_active || !!photoBusyOrderId || batchConfirm.isPending}
                          loading={photoSubmitting}
                          onClick={() => photoConfirm.mutate(order)}
                        >
                          <Icon name='Photograph' size={26} />
                          <Text>{photoSubmitting ? '核销中…' : '拍照核销'}</Text>
                        </NativeButton>
                      </View>
                    )}
                  </View>
                )
              })}

              {pendingOrders.hasNextPage && (
                <View className='mw-load-more'>
                  <Button
                    fill='outline'
                    loading={pendingOrders.isFetchingNextPage}
                    onClick={() => { void pendingOrders.fetchNextPage() }}
                  >
                    加载更多待核销订单
                  </Button>
                </View>
              )}
              {!pendingOrders.hasNextPage && pendingItems.length > 0 && (
                <View className='mw-load-more'>已显示全部待核销备货订单</View>
              )}
            </>
          )}

          {batchMode && (
            <View className='ms-batch-bar'>
              <View
                className='ms-batch-select-all'
                onClick={handleToggleSelectAll}
              >
                <View className={`ms-select-check${isAllSelectableChecked ? ' ms-select-check--checked' : ''}`}>
                  {isAllSelectableChecked && <Icon name='Check' size={22} />}
                </View>
                <Text className='ms-batch-select-label'>全选</Text>
              </View>
              <View className='ms-batch-summary'>
                <View className='ms-batch-count'>已选 {selectedOrders.length} 单（最多 {MAX_BATCH_CONFIRM}）</View>
                <View className='ms-batch-amount'>合计 ¥{selectedTotalGross}</View>
              </View>
              <NativeButton
                className='ms-batch-submit-btn'
                disabled={!store.data?.is_active || selectedOrders.length === 0 || batchConfirm.isPending}
                loading={batchConfirm.isPending}
                onClick={() => batchConfirm.mutate(selectedOrders)}
              >
                <Text>{batchConfirm.isPending ? '提交中…' : `批量确认送达（${selectedOrders.length}）`}</Text>
              </NativeButton>
            </View>
          )}
        </>
      )}

      {activeTab === 'products' && (
        <>
          {storeProducts.isPending && <QueryState title='正在读取在售商品' />}
          {storeProducts.isError && (
            <QueryState
              title='在售商品读取失败'
              error={storeProducts.error}
              retry={() => { void storeProducts.refetch() }}
            />
          )}
          {storeProducts.data && !storeProducts.isError && (
            <>
              {productItems.length === 0 && (
                <View className='ms-empty'>
                  <View className='ms-empty-circle'>
                    <Icon name='Store' size={52} />
                  </View>
                  <View className='ms-empty-title'>当前暂无上架的到店商品</View>
                  <View className='ms-empty-sub'>平台运营上架本店商品后，将展示在这里</View>
                </View>
              )}
              {productItems.map((product) => {
                const skus = product.skus ?? []
                const isSingleSku = skus.length === 1
                const singleSku = isSingleSku ? skus[0] : null
                const coverUrl = product.cover_thumb_url ?? product.cover_url
                const statusInfo = productStatusBadge(product.status)
                const singlePrice = singleSku ? splitPriceParts(singleSku.price) : null
                const singleLowStock = singleSku ? singleSku.available_stock <= 10 : false

                return (
                  <View
                    className='ms-prod-card'
                    key={product.id}
                    onClick={() => { void Taro.navigateTo({ url: `/subpackages/catalog/detail/index?id=${product.id}` }) }}
                  >
                    <View className='ms-prod-head'>
                      <View className={`ms-prod-thumb${coverUrl ? '' : ' ms-prod-thumb--placeholder'}`}>
                        {coverUrl
                          ? <ProductImage url={coverUrl} />
                          : <Icon name='Photograph' size={52} />}
                      </View>

                      {isSingleSku && singleSku && singlePrice ? (
                        <View className='ms-prod-info'>
                          <View className='ms-prod-title-row'>
                            <Text className='ms-prod-name'>{product.name}</Text>
                            <View className={`ms-prod-status ${statusInfo.tone === 'success' ? 'merchant-wb-badge--success' : 'merchant-wb-badge--warning'}`}>
                              {statusInfo.text}
                            </View>
                          </View>

                          <View className='ms-prod-single-meta'>
                            <Text className={singleLowStock ? 'ms-stock-warn' : 'ms-stock-normal'}>
                              {singleSku.available_stock === 0 ? '已售罄' : `库存 ${singleSku.available_stock} 件`}
                            </Text>
                            {singleSku.max_points_deduction > 0 && (
                              <>
                                <Text className='ms-meta-sep'>|</Text>
                                <Text className='ms-prod-single-points'>
                                  最多可抵 {singleSku.max_points_deduction} 积分
                                </Text>
                              </>
                            )}
                          </View>

                          <View className='ms-price-line'>
                            <Text className='ms-price-sym'>¥</Text>
                            <Text className='ms-price-int'>{singlePrice.intPart}</Text>
                            {singlePrice.decPart && <Text className='ms-price-dec'>{singlePrice.decPart}</Text>}
                          </View>
                        </View>
                      ) : (
                        <View className='ms-prod-info'>
                          <View className='ms-prod-title-row'>
                            <Text className='ms-prod-name'>{product.name}</Text>
                            <View className={`ms-prod-status ${statusInfo.tone === 'success' ? 'merchant-wb-badge--success' : 'merchant-wb-badge--warning'}`}>
                              {statusInfo.text}
                            </View>
                          </View>

                          <View className='ms-prod-tags'>
                            {skus.length > 0 && (
                              <Text className='ms-prod-tag'>{skus.length} 个规格</Text>
                            )}
                            <Text className='ms-prod-tag'>可售库存 {product.total_available_stock} 件</Text>
                          </View>
                        </View>
                      )}
                    </View>

                    {!isSingleSku && skus.length > 0 && (
                      <View className='ms-sku-list'>
                        {skus.map((sku) => {
                          const priceParts = splitPriceParts(sku.price)
                          const lowStock = sku.available_stock <= 10
                          return (
                            <View className='ms-sku-card' key={sku.id}>
                              <View className='ms-sku-main'>
                                <View className='ms-sku-title'>{formatSkuLabel(sku.specifications)}</View>
                                {sku.max_points_deduction > 0 && (
                                  <View className='ms-sku-points-pill'>
                                    <Icon name='Jingdou' size={24} />
                                    <Text>最多可抵 {sku.max_points_deduction} 积分</Text>
                                  </View>
                                )}
                              </View>
                              <View className='ms-sku-side'>
                                <View className='ms-price-line ms-price-line--right'>
                                  <Text className='ms-price-sym'>¥</Text>
                                  <Text className='ms-price-int'>{priceParts.intPart}</Text>
                                  {priceParts.decPart && <Text className='ms-price-dec'>{priceParts.decPart}</Text>}
                                </View>
                                <Text className={lowStock ? 'ms-stock-warn' : 'ms-stock-normal'}>
                                  {sku.available_stock === 0 ? '已售罄' : `库存 ${sku.available_stock} 件`}
                                </Text>
                              </View>
                            </View>
                          )
                        })}
                      </View>
                    )}
                  </View>
                )
              })}

              {storeProducts.hasNextPage && (
                <View className='mw-load-more'>
                  <Button
                    fill='outline'
                    loading={storeProducts.isFetchingNextPage}
                    onClick={() => { void storeProducts.fetchNextPage() }}
                  >
                    加载更多在售商品
                  </Button>
                </View>
              )}
              {!storeProducts.hasNextPage && productItems.length > 0 && (
                <View className='mw-load-more'>已显示全部在售商品</View>
              )}
            </>
          )}
        </>
      )}
    </View>
  )
}

export function MerchantStorePage() {
  const session = useSession()
  return (
    <AuthGate>
      <Content key={session.epoch} />
    </AuthGate>
  )
}
