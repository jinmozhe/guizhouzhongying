import { useEffect, useState } from 'react'
import Taro, { useReachBottom, useShareAppMessage } from '@tarojs/taro'
import { Button as NativeButton, Text, View } from '@tarojs/components'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type {
  MerchantPendingOrderRead,
  MerchantStoreProductRead,
  ResponseModelMerchantStoreRead,
  ResponseModelPageResultMerchantPendingOrderRead,
  ResponseModelPageResultMerchantStoreProductRead,
} from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { ProductImage } from '@/components/ProductImage'
import { QueryState } from '@/components/QueryState'
import { privateRequest, useSession } from '@/lib/session'
import {
  describeItemFallback,
  formatMerchantDateTime,
  formatRemainDuration,
  formatShortOrderNo,
} from './merchant-scan-handoff'
import './merchant-workbench.scss'

type StoreTab = 'pending' | 'products'
type PendingSort = 'expiring' | 'newest'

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
  const [activeTab, setActiveTab] = useState<StoreTab>('pending')
  const [pendingSort, setPendingSort] = useState<PendingSort>('expiring')
  const [nowMs, setNowMs] = useState(() => Date.now())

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
    queryKey: ['private', 'merchant-pending-orders', session.epoch, pendingSort],
    enabled: activeTab === 'pending',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      privateRequest<ResponseModelPageResultMerchantPendingOrderRead>(
        `/merchant/pending-orders?page=${pageParam}&page_size=10&sort=${pendingSort}`,
        { signal },
      ),
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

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

  return (
    <View className='mw-page'>
      {store.isPending && <QueryState title='正在读取门店资料' />}
      {store.isError && (
        <QueryState title='门店资料读取失败' error={store.error} retry={() => { void store.refetch() }} />
      )}

      {store.data && !store.isError && (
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

      <View className='ms-tabs'>
        <View
          className={`ms-tab${activeTab === 'pending' ? ' ms-tab--active' : ''}`}
          onClick={() => setActiveTab('pending')}
        >
          待核销备货（{store.data ? store.data.pending_voucher_count : 0}）
        </View>
        <View
          className={`ms-tab${activeTab === 'products' ? ' ms-tab--active' : ''}`}
          onClick={() => setActiveTab('products')}
        >
          在售商品（{store.data ? store.data.on_sale_product_count : 0}）
        </View>
      </View>

      {activeTab === 'pending' && (
        <>
          {hasPendingOrders && (
            <>
              <View className='ms-safety-banner'>
                <Icon className='ms-safety-icon' name='ShieldCheck' size={32} />
                <Text className='ms-safety-text'>
                  以下为已付款、待顾客到店消费的订单摘要，供提前备货。为保障交易安全，不展示核销码及买家手机号，需顾客到店出示二维码完成核销。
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

          {pendingOrders.isPending && <QueryState title='正在读取待核销备货单' />}
          {pendingOrders.isError && (
            <QueryState
              title='待核销备货单读取失败'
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
                  <View className='ms-empty-title'>当前暂无待到店核销订单</View>
                  <View className='ms-empty-sub'>顾客付款后，备货摘要会显示在这里</View>
                </View>
              )}
              {pendingItems.map((order) => {
                const remain = formatRemainDuration(order.expires_at, nowMs)
                return (
                  <View className='mw-card' key={order.order_id}>
                    <View className='mw-card-head'>
                      <Text className='muted'>
                        {order.buyer_display_name || '微信顾客'} · {formatShortOrderNo(order.order_id)}
                      </Text>
                      <View className={`merchant-wb-badge ${remain.urgent ? 'merchant-wb-badge--warning' : 'merchant-wb-badge--info'}`}>
                        {remain.text}
                      </View>
                    </View>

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
