import { colors, modalColors, richTextStyle } from '@/styles/colors'
import { useCallback, useEffect, useState } from 'react'
import Taro, { useDidHide, useDidShow, usePullDownRefresh } from '@tarojs/taro'
import { Button as NativeButton, Input, ScrollView, Swiper, SwiperItem, Text, View } from '@tarojs/components'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Popup } from '@nutui/nutui-react-taro/dist/es/packages/popup/popup'
import '@nutui/nutui-react-taro/dist/es/packages/popup/style'
import type { PublicProductDetailRead, PublicSkuRead, ResponseModelPublicProductDetailRead, ResponseModelPageResultProductReviewRead } from '@pinjie/api-client'
import { getPublic, ApiError } from '@/lib/api'
import { queryClient } from '@/lib/query'
import { formatChinaDate } from '@/lib/datetime'
import { priceLabel } from '@/lib/money'
import { previewImages } from '@/platform/media'
import { ProductImage } from '@/components/ProductImage'
import { QueryState } from '@/components/QueryState'
import { phoneReady, sessionScope } from '@/lib/session'
import { beginAuthentication, consumeProductIntent } from '@/lib/auth-navigation'
import { addToCart, useCartBadge } from '@/features/cart'
import { maxDeductiblePoints, ProductPointsTag } from '@/features/catalog'
import { startCheckout } from '@/features/checkout'
import { MerchantCard } from '@/features/local-commerce'
import { canSelect, matchingSkus, resolvedSku, specGroups } from './domain/sku'
import type { Selection } from './domain/sku'
import './detail.scss'

type PurchasePayload = {
  targetIntent: 'cart' | 'buy' | 'select'
  targetSku: PublicSkuRead | undefined
  targetSelection: Selection
  targetQuantityText: string
  fromSheet: boolean
}

function isValidQuantity(text: string): boolean {
  return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 99
}

function showActionErrorModal(error: unknown, fallback = '操作未完成，请稍后重试') {
  const message = error instanceof Error && error.message.trim() ? error.message.trim() : fallback
  const content = error instanceof ApiError && error.requestId
    ? `${message}\n追踪编号：${error.requestId}`
    : message
  void Taro.showModal({
    ...modalColors,
    title: '操作未完成',
    content,
    showCancel: false,
    confirmText: '我知道了',
  }).catch(() => undefined)
}

function Reviews({ productId, visible }: { productId: string; visible: boolean }) {
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: ['catalog-detail', productId, 'reviews', page],
    queryFn: ({ signal }) => getPublic<ResponseModelPageResultProductReviewRead>(`/products/${productId}/reviews?page=${page}&page_size=10`, signal),
    gcTime: 0, enabled: visible,
  })
  return <View className='surface'>
    <View className='section-title'>商品评价{query.data ? `（${query.data.total}）` : ''}</View>
    {query.isPending && <QueryState title={query.fetchStatus === 'paused' ? '等待网络连接' : '正在加载评价'} />}
    {query.isError && <QueryState title='评价加载失败' error={query.error} retry={() => { void query.refetch() }} />}
    {query.data && !query.isError && <>
      {!query.data.items.length && <View className='muted'>暂无公开评价</View>}
      {query.data.items.map((review) => <View key={review.id} className='review-row'>
        <View className='muted'>{review.rating} / 5 分 · {formatChinaDate(review.published_at)}</View>
        <View>{review.content}</View>
      </View>)}
      {query.data.total > 10 && <View className='category-strip'>
        <Button fill='outline' disabled={page === 1 || query.isFetching} onClick={() => setPage(page - 1)}>上一页评价</Button>
        <Button fill='outline' disabled={page * 10 >= query.data.total || query.isFetching} onClick={() => setPage(page + 1)}>下一页评价</Button>
      </View>}
    </>}
  </View>
}

function DetailContent({ product, visible }: { product: PublicProductDetailRead; visible: boolean }) {
  const activeSkus = product.skus.filter((sku) => sku.is_active)
  // 仅有一个可售 SKU 时（含默认规格或单一规格属性），支持免弹层直通加购与立即购买
  const singleSku = activeSkus.length === 1 ? activeSkus[0] : undefined
  const initialSelection: Selection = singleSku ? { ...singleSku.specifications } : {}
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<Selection>(initialSelection)
  const [quantity, setQuantity] = useState('1')
  const [confirmed, setConfirmed] = useState<{ selection: Selection; quantity: string }>({ selection: initialSelection, quantity: '1' })
  const groups = specGroups(product.skus)
  const selectedSku = resolvedSku(product.skus, selection) ?? singleSku
  const displaySelection = open ? selection : confirmed.selection
  const displaySku = resolvedSku(product.skus, displaySelection) ?? singleSku
  const displaySkus = displaySku ? [displaySku] : matchingSkus(product.skus, displaySelection)
  const price = displaySku ? `¥${displaySku.price}` : priceLabel(displaySkus.map((sku) => sku.price))
  const priceClassName = price.startsWith('¥') ? 'price' : 'price price-unavailable'
  const points = maxDeductiblePoints(product.fulfillment_mode, displaySkus)
  const validQuantity = isValidQuantity(quantity)
  const canSell = activeSkus.length > 0
  const hasDescription = product.description_format === 'restricted_html_v1'
    && Boolean(product.description.replace(/<[^>]*>|&nbsp;/g, '').trim())
  const [intent, setIntent] = useState<'cart' | 'buy' | 'select'>('select')
  const [actionNotice, setActionNotice] = useState('')
  const [unknownCart, setUnknownCart] = useState(false)
  const { badge, isError: cartReadFailed } = useCartBadge()
  const cartLabel = `购物车${badge ? `，${badge} 件商品` : ''}${cartReadFailed ? '，数量刷新失败' : ''}`
  const restorePurchase = useCallback(() => {
    if (!phoneReady()) return
    const pending = consumeProductIntent(product.id)
    if (!pending) return
    const sku = product.skus.find((item) => item.id === pending.skuId && item.is_active)
    if (!sku) { setActionNotice('原规格已不可用，请重新选择'); return }
    setSelection({ ...sku.specifications }); setQuantity(String(pending.quantity)); setIntent(pending.action)
    setConfirmed({ selection: { ...sku.specifications }, quantity: String(pending.quantity) }); setOpen(true)
    setActionNotice('账户已就绪，请核对规格和数量后确认操作')
  }, [product])
  useDidShow(restorePurchase)
  useEffect(restorePurchase, [restorePurchase])
  const action = useMutation({
    mutationFn: async ({ targetIntent, targetSku, targetSelection, targetQuantityText }: PurchasePayload) => {
      if (!targetSku || !isValidQuantity(targetQuantityText)) throw new Error('请完整选择规格和数量')
      if (targetIntent === 'select') {
        setConfirmed({ selection: { ...targetSelection }, quantity: targetQuantityText })
        setOpen(false)
        return
      }
      const epoch = sessionScope()
      if (!phoneReady()) {
        setConfirmed({ selection: { ...targetSelection }, quantity: targetQuantityText })
        setOpen(false)
        await beginAuthentication(`/subpackages/catalog/detail/index?id=${product.id}`, true,
          { productId: product.id, skuId: targetSku.id, quantity: Number(targetQuantityText), action: targetIntent })
        return
      }
      if (targetIntent === 'cart') {
        if (unknownCart) throw new Error('请先前往购物车核对上一次添加结果，再决定是否重试')
        let cartRefreshed: boolean
        try {
          const result = await addToCart({ sku_id: targetSku.id, quantity: Number(targetQuantityText) })
          cartRefreshed = result.cartRefreshed
        }
        catch (error) {
          if (!(error instanceof ApiError) || error.kind === 'network' || error.kind === 'protocol' || error.status >= 500) setUnknownCart(true)
          throw error
        }
        if (epoch !== sessionScope()) return
        setOpen(false)
        const successNotice = '已加入购物车'
        setActionNotice(cartRefreshed ? '' : `${successNotice}，数量暂未刷新，请打开购物车查看。`)
        try {
          await Taro.showToast({
            title: cartRefreshed ? successNotice : '已加购，数量待刷新',
            icon: cartRefreshed ? 'success' : 'none',
            duration: 1500,
            mask: false,
          })
        } catch {
          if (cartRefreshed && epoch === sessionScope()) setActionNotice(successNotice)
        }
      } else if (targetIntent === 'buy') {
        const previewUrl = targetSku.image_url || product.images[0]
        await startCheckout(
          [{ sku_id: targetSku.id, quantity: Number(targetQuantityText) }],
          product.product_type,
          previewUrl ? { previews: { [targetSku.id]: previewUrl } } : undefined,
        )
      }
    },
    onError: (error, variables) => {
      if (!variables.fromSheet) {
        showActionErrorModal(error, '操作未完成，请稍后重试')
      }
    },
  })
  function begin(next: 'cart' | 'buy') {
    setIntent(next)
    setActionNotice('')
    action.reset()
    // 单规格商品直通：免弹层，按默认规格与已选数量（默认 1 件）直接加购或结算
    if (singleSku) {
      const targetQuantityText = isValidQuantity(confirmed.quantity) ? confirmed.quantity : '1'
      action.mutate({
        targetIntent: next,
        targetSku: singleSku,
        targetSelection: { ...singleSku.specifications },
        targetQuantityText,
        fromSheet: false,
      })
      return
    }
    openSheet()
  }
  function openCart() {
    void Taro.switchTab({ url: '/pages/cart/index' })
      .catch(() => Taro.showToast({ title: '购物车打开失败，请重试', icon: 'none' }))
  }
  function openSheet() { setSelection({ ...confirmed.selection }); setQuantity(confirmed.quantity); setOpen(true) }
  function select(name: string, value: string) {
    const next = { ...selection }
    if (next[name] === value) delete next[name]
    else next[name] = value
    setSelection(next)
    setQuantity('1')
  }
  const missingGroups = groups.filter((group) => !selection[group.name]).map((group) => group.name)
  const matchedSheetSkus = matchingSkus(product.skus, selection)
  const sheetPrice = selectedSku ? `¥${selectedSku.price}` : priceLabel(matchedSheetSkus.map((sku) => sku.price))
  const sheetPriceClassName = sheetPrice.startsWith('¥') ? 'sku-price' : 'sku-price price-unavailable'
  const matchedUniqueImageSku = !selectedSku && Object.keys(selection).length > 0
    ? (() => {
        const withImages = matchedSheetSkus.filter((sku) => Boolean(sku.image_url))
        const distinctUrls = new Set(withImages.map((sku) => sku.image_url))
        return distinctUrls.size === 1 ? withImages[0] : undefined
      })()
    : undefined
  const activeSheetImageSku = selectedSku ?? matchedUniqueImageSku
  const fallbackThumbUrl = product.cover_thumb_url || product.images[0]
  const fallbackFullUrl = product.images[0]
  const sheetThumbUrl = activeSheetImageSku?.image_thumb_url || activeSheetImageSku?.image_url || fallbackThumbUrl
  const sheetPreviewUrl = activeSheetImageSku?.image_url || fallbackFullUrl
  const sheetSummary = selectedSku
    ? `已选：${Object.values(selectedSku.specifications).join(' · ') || '默认规格'} · ${validQuantity ? quantity : 1} 件`
    : missingGroups.length
      ? `请选择${missingGroups.join('、')}`
      : '请选择规格'
  const sheetSubmitDisabled = !selectedSku || !validQuantity || action.isPending || intent === 'cart' && unknownCart
  const sheetSubmitText = !selectedSku
    ? '请选择完整规格'
    : intent === 'cart'
      ? '确认加入购物车'
      : intent === 'buy'
        ? (groups.length ? '确认规格并结算' : '立即结算')
        : (groups.length ? '确认规格' : '确认数量')
  const minusDisabled = !validQuantity || Number(quantity) <= 1
  const plusDisabled = !validQuantity || Number(quantity) >= 99
  const directCartLoading = action.isPending && action.variables?.fromSheet === false && action.variables?.targetIntent === 'cart'
  const directBuyLoading = action.isPending && action.variables?.fromSheet === false && action.variables?.targetIntent === 'buy'
  return <View className='detail-page'>
    {product.images.length ? <Swiper className='detail-hero' indicatorDots indicatorActiveColor={colors.primary} indicatorColor={colors.secondary}>
      {product.images.map((url) => <SwiperItem key={url}><ProductImage url={url} mode='aspectFit' style={{ height: '100%' }} onClick={() => { void previewImages(product.images, url) }} /></SwiperItem>)}
    </Swiper> : <QueryState title='暂无商品主图' />}
    <View className='detail-body'>
      <View className='surface'>
        <View className='detail-price-row'>
          <View className={priceClassName}>{price}</View>
          <ProductPointsTag points={points} maximum />
        </View>
        {displaySku?.market_price && <View className='muted'>市场价 <Text className='detail-market-price'>¥{displaySku.market_price}</Text></View>}
        <View className='title'>{product.name}</View>
        <Text className='label label-info'>到店消费·整单核销·1积分抵1元</Text>
        {!canSell && <View className='note'>当前暂无可售规格</View>}
      </View>
      <View className='surface'>
        <View className='spec-entry' onClick={() => { if (canSell) { setIntent('select'); action.reset(); openSheet() } }}>
          <View><Text className='muted'>规格 </Text>{displaySku ? Object.values(displaySku.specifications).join(' / ') || '默认规格' : '请选择规格'}{displaySku ? ` · ${confirmed.quantity} 件` : ''}</View>
          <View className='icon-label'><Text>{canSell ? '选择' : '不可售'}</Text>{canSell && <Icon name='ArrowRight' size={24} />}</View>
        </View>
      </View>
      {product.merchant_id && <MerchantCard merchantId={product.merchant_id} />}
      {product.attributes.some((item) => !item.is_variant) && <View className='surface'>
        <View className='section-title'>商品参数</View>
        {product.attributes.filter((item) => !item.is_variant).map((item) => <View className='attribute-row' key={item.id}>
          <Text className='muted'>{item.name_snapshot}</Text>
          <Text>{Array.isArray(item.value) ? item.value.map((value) => item.display_snapshot?.[value] ?? value).join('、') : item.value ? item.display_snapshot?.[item.value] ?? item.value : '未提供'}{item.value && item.unit_snapshot ? ` ${item.unit_snapshot}` : ''}</Text>
        </View>)}
      </View>}
      {hasDescription && <View className='surface'>
        <View className='section-title'>商品说明</View>
        <mp-html content={product.description} selectable copy-link={false} use-anchor={false} container-style={richTextStyle} />
      </View>}
      <View className='section-title'>商品详情</View>
      {!product.detail_images.length && <View className='surface muted'>暂无详情图片</View>}
      {product.detail_images.map((image) => <View className='detail-slice' key={image.url} style={{ paddingTop: `${image.height / image.width * 100}%` }}>
        <ProductImage url={image.url} mode='widthFix' onClick={() => { void previewImages(product.detail_images.map((item) => item.url), image.url) }} />
      </View>)}
      <Reviews productId={product.id} visible={visible} />
      {actionNotice && <View className='note note-warning'>{actionNotice}</View>}
      {action.error && <QueryState title='操作未完成' error={action.error} detail='加购超时请先到购物车核对结果，勿盲目重复添加。' />}
      {unknownCart && <Button block fill='outline' onClick={() => { void Taro.switchTab({ url: '/pages/cart/index' }) }}>查询购物车确认添加结果</Button>}
    </View>
    <View className='detail-actions'>
      <Button className='detail-cart-entry' ariaLabel={cartLabel} onClick={openCart}>
        <View className='detail-cart-content'>
          <View className='detail-cart-icon'>
            <Icon name='Cart' size={44} />
            {badge && <Text className='detail-cart-badge'>{badge}</Text>}
          </View>
          <Text>购物车</Text>
        </View>
      </Button>
      <Button className='detail-purchase-action' fill='outline' disabled={!canSell || action.isPending} loading={directCartLoading} onClick={() => begin('cart')}>加入购物车</Button>
      <Button className='detail-purchase-action' type='primary' disabled={!canSell || action.isPending} loading={directBuyLoading} onClick={() => begin('buy')}>立即购买</Button>
    </View>
    <Popup className='sku-popup' visible={open} position='bottom' round closeable onClose={() => setOpen(false)} style={{ maxHeight: '80vh' }}>
      <View className='sku-sheet'>
        <View className='sku-header'>
          {sheetThumbUrl
            ? <View className='sku-thumb' onClick={() => { if (sheetPreviewUrl) void previewImages([sheetPreviewUrl], sheetPreviewUrl) }}><ProductImage url={sheetThumbUrl} mode='aspectFill' style={{ width: '100%', height: '100%' }} /></View>
            : <View className='sku-thumb sku-thumb--fallback'><Text className='sku-thumb-text'>{product.name}</Text></View>}
          <View className='sku-header-info'>
            <View className={sheetPriceClassName}>{sheetPrice}</View>
            <View className='sku-name'>{product.name}</View>
            <View className='sku-selected-hint'>{sheetSummary}</View>
          </View>
        </View>
        <ScrollView scrollY className='sku-scroll'>
          {groups.map((group) => {
            const unselected = !selection[group.name]
            return <View className='sku-group' key={group.name}>
              <View className='sku-group-head'>
                <Text className='sku-group-title'>{group.name}</Text>
                {unselected && <Text className='sku-required-badge'>必选</Text>}
              </View>
              <View className='spec-options'>{group.values.map((value) => {
                const active = selection[group.name] === value
                const available = active || canSelect(product.skus, selection, group.name, value)
                return <NativeButton
                  key={value}
                  className={`spec-pill ${active ? 'spec-pill--active' : ''} ${!available ? 'spec-pill--disabled' : ''}`}
                  disabled={!available}
                  onClick={() => select(group.name, value)}
                >
                  {active && <Icon name='Check' className='spec-pill-check' size={28} />}
                  <Text>{value}{!available ? '（不可选）' : ''}</Text>
                </NativeButton>
              })}</View>
            </View>
          })}
          {!!groups.length && <View className='sku-tip'>点击已选规格可取消，再选择其他组合。</View>}
          <View className='sku-group sku-qty-group'>
            <View className='sku-qty-row'>
              <Text className='sku-group-title'>购买数量</Text>
              <View className='quantity-control'>
                <NativeButton
                  className={`qty-btn ${minusDisabled ? 'qty-btn--disabled' : ''}`}
                  ariaLabel='减少数量'
                  disabled={minusDisabled}
                  onClick={() => setQuantity(String(Number(quantity) - 1))}
                >
                  <Icon name='Minus' size={28} />
                </NativeButton>
                <Input
                  className='qty-input'
                  placeholderClass='input-placeholder'
                  type='number'
                  value={quantity}
                  maxlength={3}
                  onInput={(event) => setQuantity(event.detail.value)}
                  ariaLabel='规格预览数量'
                />
                <NativeButton
                  className={`qty-btn ${plusDisabled ? 'qty-btn--disabled' : ''}`}
                  ariaLabel='增加数量'
                  disabled={plusDisabled}
                  onClick={() => setQuantity(String(Number(quantity) + 1))}
                >
                  <Icon name='Plus' size={28} />
                </NativeButton>
              </View>
            </View>
            {!validQuantity && <View className='note'>请输入 1 至 99 的整数预览数量</View>}
            <View className='sku-tip'>可购买数量和库存由服务端确认。</View>
          </View>
          {action.error && <QueryState title='操作未完成' error={action.error} detail='加购超时请先到购物车核对结果，再决定是否重试。' />}
        </ScrollView>
        <View className='sku-footer'>
          {unknownCart && <Button block fill='outline' onClick={() => { setOpen(false); void Taro.switchTab({ url: '/pages/cart/index' }) }}>查询购物车确认结果</Button>}
          <NativeButton
            className={`sku-submit-btn ${sheetSubmitDisabled ? 'sku-submit-btn--disabled' : ''}`}
            loading={action.isPending}
            disabled={sheetSubmitDisabled}
            onClick={() => action.mutate({
              targetIntent: intent,
              targetSku: selectedSku,
              targetSelection: selection,
              targetQuantityText: quantity,
              fromSheet: true,
            })}
          >
            {sheetSubmitText}
          </NativeButton>
        </View>
      </View>
    </Popup>
  </View>
}

export function ProductDetail({ productId }: { productId?: string }) {
  const [visible, setVisible] = useState(true)
  const valid = !!productId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId)
  useDidShow(() => { setVisible(true) })
  useDidHide(() => { setVisible(false); void queryClient.cancelQueries({ queryKey: ['catalog-detail', productId] }) })
  const query = useQuery({ queryKey: ['catalog-detail', productId, 'product'], enabled: valid && visible,
    queryFn: ({ signal }) => getPublic<ResponseModelPublicProductDetailRead>(`/products/${productId}`, signal) })
  usePullDownRefresh(() => {
    void queryClient.invalidateQueries({ queryKey: ['catalog-detail', productId] }).finally(() => Taro.stopPullDownRefresh())
  })
  if (!valid) return <QueryState title='商品链接无效' detail='请返回商品列表重新选择' />
  if (query.isPending) return <QueryState title={query.fetchStatus === 'paused' ? '等待网络连接' : '正在加载商品'} />
  if (query.isError) return <QueryState title={query.error instanceof ApiError && query.error.status === 404 ? '商品不存在或已下架' : '商品加载失败'} error={query.error} retry={() => { void query.refetch() }} />
  return <DetailContent key={query.data.id} product={query.data} visible={visible} />
}
