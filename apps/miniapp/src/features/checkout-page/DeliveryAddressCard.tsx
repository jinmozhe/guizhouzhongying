import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import { Button as NativeButton, Input, Picker, Switch, Text, View } from '@tarojs/components'
import { useMutation } from '@tanstack/react-query'
import { areaList } from '@vant/area-data'
import type {
  AddressInput,
  AddressRead,
  CheckoutQuote,
  ResponseModelAddressRead,
} from '@pinjie/api-client'
import { Icon } from '@/components/Icon'
import { QueryState } from '@/components/QueryState'
import { queryClient } from '@/lib/query'
import { privateRequest, sessionScope, useSession } from '@/lib/session'
import { colors } from '@/styles/colors'

const provinces = Object.entries(areaList.province_list)
function citiesOf(provinceIndex: number) {
  const prefix = provinces[provinceIndex]?.[0].slice(0, 2)
  if (!prefix) return []
  return Object.entries(areaList.city_list).filter(([code]) => code.slice(0, 2) === prefix)
}
function districtsOf(provinceIndex: number, cityIndex: number) {
  const prefix = citiesOf(provinceIndex)[cityIndex]?.[0].slice(0, 4)
  if (!prefix) return []
  return Object.entries(areaList.county_list).filter(([code]) => code.slice(0, 4) === prefix)
}

function maskMobile(mobile: string): string {
  const cleaned = mobile.trim()
  if (/^1\d{10}$/.test(cleaned)) {
    return `${cleaned.slice(0, 3)} **** ${cleaned.slice(-4)}`
  }
  if (cleaned.length >= 7) {
    return `${cleaned.slice(0, 3)} **** ${cleaned.slice(-4)}`
  }
  return cleaned
}

type Props = {
  mode: 'local' | 'home_delivery'
  quote: CheckoutQuote | null
  quotePending: boolean
  busy: boolean
  addresses: AddressRead[]
  addressesPending: boolean
  addressesError: Error | null
  retryAddresses: () => void
  selectedAddressId: string | null
  onChangeMode: (mode: 'local' | 'home_delivery') => void
  onSelectAddress: (address: AddressRead) => void
}

type RegionState = {
  province_code: string
  province: string
  city_code: string
  city: string
  district_code: string
  district: string
}

export function DeliveryAddressCard({
  mode,
  quote,
  quotePending,
  busy,
  addresses,
  addressesPending,
  addressesError,
  retryAddresses,
  selectedAddressId,
  onChangeMode,
  onSelectAddress,
}: Props) {
  const session = useSession()
  const [subView, setSubView] = useState<'selected' | 'create'>('selected')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editingAddress, setEditingAddress] = useState<AddressRead | null>(null)
  const [savedFallback, setSavedFallback] = useState<AddressRead | null>(null)

  // 行内新建/编辑表单状态
  const [receiverName, setReceiverName] = useState('')
  const [mobile, setMobile] = useState('')
  const [street, setStreet] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const [indices, setIndices] = useState<[number, number, number]>([0, 0, 0])
  const [region, setRegion] = useState<RegionState | null>(null)
  const [formError, setFormError] = useState('')

  const homeEligible = quote ? quote.home_delivery_eligible : false
  const minAmount = quote?.home_delivery_min_amount ?? null
  const shortfall = quote?.home_delivery_shortfall ?? null
  const hasAddresses = addresses.length > 0
  const selectedAddress =
    addresses.find((item) => item.id === selectedAddressId) ??
    (savedFallback && savedFallback.id === selectedAddressId ? savedFallback : null)

  // 切换到送货上门后，若确认无历史地址且无已选地址则默认展示新建地址表单
  useEffect(() => {
    if (mode !== 'home_delivery') {
      setDrawerOpen(false)
      return
    }
    if (!addressesPending && !addressesError && addresses.length === 0 && !selectedAddressId) {
      setEditingAddress(null)
      setIsDefault(true)
      setSubView('create')
    } else if (!addressesPending && addresses.length > 0 && subView === 'selected' && !selectedAddressId) {
      const preferred = addresses.find((item) => item.is_default) ?? addresses[0]
      if (preferred) onSelectAddress(preferred)
    }
  }, [mode, addresses, addressesPending, addressesError, subView, selectedAddressId, onSelectAddress])

  function openCreateForm(target: AddressRead | null) {
    setFormError('')
    setEditingAddress(target)
    if (target) {
      setReceiverName(target.receiver_name)
      setMobile(target.mobile)
      setStreet(target.street_address)
      setIsDefault(Boolean(target.is_default))
      const pi = Math.max(0, provinces.findIndex(([code]) => code === target.province_code))
      const ci = Math.max(0, citiesOf(pi).findIndex(([code]) => code === target.city_code))
      const di = Math.max(0, districtsOf(pi, ci).findIndex(([code]) => code === target.district_code))
      setIndices([pi, ci, di])
      setRegion({
        province_code: target.province_code,
        province: target.province,
        city_code: target.city_code,
        city: target.city,
        district_code: target.district_code,
        district: target.district,
      })
    } else {
      setReceiverName('')
      setMobile('')
      setStreet('')
      setIsDefault(addresses.length === 0)
      setIndices([0, 0, 0])
      setRegion(null)
    }
    setDrawerOpen(false)
    setSubView('create')
  }

  const saveAddress = useMutation({
    mutationFn: async () => {
      setFormError('')
      const cleanName = receiverName.trim()
      const cleanMobile = mobile.trim()
      const cleanStreet = street.trim()
      if (!cleanName) throw new Error('请输入收货人姓名')
      if (!/^\+?[0-9]{6,20}$/.test(cleanMobile)) throw new Error('请输入有效的收货手机号或联系电话')
      if (!region) throw new Error('请选择所在省、市、区')
      if (!cleanStreet) throw new Error('请输入详细地址（街道、小区、门牌号）')
      const payload: AddressInput = {
        ...region,
        receiver_name: cleanName,
        mobile: cleanMobile,
        street_address: cleanStreet,
        is_default: isDefault || addresses.length === 0,
      }
      const wasEditing = Boolean(editingAddress)
      const saved = await privateRequest<ResponseModelAddressRead>(
        editingAddress ? `/addresses/${editingAddress.id}` : '/addresses',
        {
          method: editingAddress ? 'PUT' : 'POST',
          data: editingAddress ? { ...payload, revision: editingAddress.revision } : payload,
        },
      )
      if (session.epoch !== sessionScope()) return
      // 立即同步本地列表缓存并设置兜底选中对象，避免后台重拉期间或网络抖动导致界面闪回新建表单
      queryClient.setQueryData<AddressRead[]>(['private', 'addresses', session.epoch], (previous) => {
        const base = (previous ?? []).map((item) =>
          saved.is_default && item.id !== saved.id ? { ...item, is_default: false } : item,
        )
        const exists = base.some((item) => item.id === saved.id)
        const merged = exists
          ? base.map((item) => (item.id === saved.id ? saved : item))
          : [...base, saved]
        return [...merged].sort((left, right) => Number(Boolean(right.is_default)) - Number(Boolean(left.is_default)))
      })
      setSavedFallback(saved)
      setEditingAddress(null)
      setSubView('selected')
      onSelectAddress(saved)
      void queryClient.invalidateQueries({ queryKey: ['private', 'addresses'] })
      void Taro.showToast({
        title: wasEditing ? '地址已更新' : '地址已保存',
        icon: 'success',
        duration: 1500,
      }).catch(() => undefined)
    },
    onError: (error) => {
      setFormError(error instanceof Error ? error.message : '地址保存失败，请检查输入后重试')
    },
  })

  const homeDisabled = !quote || !homeEligible || busy
  const minAmountNumber = minAmount !== null ? Number(minAmount) : null

  return (
    <View className='checkout-card checkout-delivery-card'>
      {/* 1. 到店核销 / 送货上门 双段切换器 */}
      <View className='checkout-segment'>
        <NativeButton
          className={`checkout-seg-btn ${mode === 'local' ? 'checkout-seg-btn--active' : 'checkout-seg-btn--idle'}`}
          disabled={busy}
          onClick={() => {
            if (mode !== 'local') onChangeMode('local')
          }}
        >
          到店核销
        </NativeButton>
        <NativeButton
          className={`checkout-seg-btn ${
            !quote || !homeEligible
              ? 'checkout-seg-btn--disabled'
              : mode === 'home_delivery'
                ? 'checkout-seg-btn--active'
                : 'checkout-seg-btn--idle'
          }`}
          disabled={homeDisabled}
          onClick={() => {
            if (!homeDisabled && mode !== 'home_delivery') {
              onChangeMode('home_delivery')
            }
          }}
        >
          送货上门
        </NativeButton>
      </View>

      {/* 2. 后台起送金额门槛重要提示 */}
      {mode === 'local' && quote && !homeEligible && minAmount !== null && (
        <View className='checkout-threshold-warn'>
          <Icon name='Tips' className='checkout-threshold-icon' size={32} />
          <Text className='checkout-threshold-text'>
            满 ¥{minAmount} 起可选送货上门，当前商品总额 ¥{quote.items_amount}，还差 ¥{shortfall ?? '0.00'}
          </Text>
        </View>
      )}
      {mode === 'local' && quote && homeEligible && minAmount !== null && (
        <View className='checkout-threshold-info'>
          <Icon name='Transit' className='checkout-threshold-icon' size={32} />
          <Text className='checkout-threshold-text'>
            {minAmountNumber && minAmountNumber > 0
              ? `当前已满 ¥${minAmount}，可切换「送货上门」免运费配送`
              : '支持切换「送货上门」免运费配送'}
          </Text>
        </View>
      )}
      {mode === 'local' && !quote && quotePending && (
        <View className='checkout-threshold-info'>
          <Icon name='Tips' className='checkout-threshold-icon' size={30} />
          <Text className='checkout-threshold-text'>正在核验后台送货上门起送金额…</Text>
        </View>
      )}

      {/* 3. 送货上门地址区域 */}
      {mode === 'home_delivery' && (
        <View className='checkout-address-section'>
          {addressesPending && <QueryState title='正在读取收货地址' />}
          {Boolean(addressesError) && (
            <QueryState title='收货地址读取失败' error={addressesError} retry={retryAddresses} />
          )}

          {!addressesPending && !addressesError && subView === 'selected' && selectedAddress && (
            <>
              <View className='checkout-address-head'>
                <Text className='checkout-address-title'>收货地址</Text>
                <Text className='checkout-address-sub'>免费配送（多送至小区物业自取）</Text>
              </View>
              <View
                className='checkout-address-box'
                onClick={() => {
                  if (!busy) setDrawerOpen(true)
                }}
              >
                <View className='checkout-address-pin'>
                  <Icon name='Location' size={36} />
                </View>
                <View className='checkout-address-body'>
                  <View className='checkout-address-top'>
                    <Text className='checkout-address-name'>{selectedAddress.receiver_name}</Text>
                    <Text className='checkout-address-mobile'>{maskMobile(selectedAddress.mobile)}</Text>
                    {selectedAddress.is_default && <Text className='checkout-address-default-tag'>默认</Text>}
                  </View>
                  <View className='checkout-address-detail'>
                    {selectedAddress.province}{selectedAddress.city}{selectedAddress.district} {selectedAddress.street_address}
                  </View>
                </View>
                <Icon name='ArrowRight' className='checkout-address-arrow' size={28} />
              </View>
              <View className='checkout-address-actions'>
                <NativeButton
                  className='checkout-address-outline-btn'
                  disabled={busy}
                  onClick={() => setDrawerOpen(true)}
                >
                  选择其他地址
                </NativeButton>
                <NativeButton
                  className='checkout-address-outline-btn'
                  disabled={busy}
                  onClick={() => openCreateForm(null)}
                >
                  + 新增地址
                </NativeButton>
              </View>
            </>
          )}

          {!addressesPending && !addressesError && (subView === 'create' || !selectedAddress) && (
            <>
              <View className='checkout-address-head'>
                <Text className='checkout-address-title'>{editingAddress ? '编辑收货地址' : '收货地址'}</Text>
                {hasAddresses ? (
                  <Text
                    className='checkout-address-link'
                    onClick={() => {
                      setEditingAddress(null)
                      setSubView('selected')
                      if (!selectedAddressId && addresses[0]) {
                        const preferred = addresses.find((item) => item.is_default) ?? addresses[0]
                        onSelectAddress(preferred)
                      }
                    }}
                  >
                    选择已有地址
                  </Text>
                ) : (
                  <Text className='checkout-address-sub'>首次使用请填写收货地址</Text>
                )}
              </View>

              <View className='checkout-inline-form'>
                <View className='checkout-form-row'>
                  <Text className='checkout-form-label'>收货人</Text>
                  <Input
                    className='checkout-form-input'
                    placeholderClass='input-placeholder'
                    value={receiverName}
                    maxlength={100}
                    disabled={saveAddress.isPending || busy}
                    placeholder='请输入姓名'
                    onInput={(event) => setReceiverName(event.detail.value)}
                  />
                </View>
                <View className='checkout-form-row'>
                  <Text className='checkout-form-label'>手机号</Text>
                  <Input
                    className='checkout-form-input'
                    placeholderClass='input-placeholder'
                    type='number'
                    value={mobile}
                    maxlength={21}
                    disabled={saveAddress.isPending || busy}
                    placeholder='请输入手机号'
                    onInput={(event) => setMobile(event.detail.value)}
                  />
                </View>
                <View className='checkout-form-row'>
                  <Text className='checkout-form-label'>所在地区</Text>
                  <Picker
                    mode='multiSelector'
                    disabled={saveAddress.isPending || busy}
                    value={indices}
                    range={[
                      provinces.map(([, label]) => label),
                      citiesOf(indices[0]).map(([, label]) => label),
                      districtsOf(indices[0], indices[1]).map(([, label]) => label),
                    ]}
                    onColumnChange={(event) => {
                      const { column, value } = event.detail
                      setIndices((current) =>
                        column === 0
                          ? [value, 0, 0]
                          : column === 1
                            ? [current[0], value, 0]
                            : [current[0], current[1], value],
                      )
                    }}
                    onChange={(event) => {
                      const [pi = 0, ci = 0, di = 0] = event.detail.value
                      const province = provinces[pi]
                      const city = citiesOf(pi)[ci]
                      const district = districtsOf(pi, ci)[di]
                      if (!province || !city || !district) {
                        setRegion(null)
                        return
                      }
                      setIndices([pi, ci, di])
                      setRegion({
                        province_code: province[0],
                        province: province[1],
                        city_code: city[0],
                        city: city[1],
                        district_code: district[0],
                        district: district[1],
                      })
                    }}
                  >
                    <View className='checkout-picker-trigger'>
                      <Text className={region ? 'checkout-picker-value' : 'checkout-picker-placeholder'}>
                        {region ? `${region.province} / ${region.city} / ${region.district}` : '省 / 市 / 区'}
                      </Text>
                      <Icon name='ArrowRight' className='checkout-address-arrow' size={26} />
                    </View>
                  </Picker>
                </View>
                <View className='checkout-form-row'>
                  <Text className='checkout-form-label'>详细地址</Text>
                  <Input
                    className='checkout-form-input'
                    placeholderClass='input-placeholder'
                    value={street}
                    maxlength={300}
                    disabled={saveAddress.isPending || busy}
                    placeholder='街道、小区、门牌号'
                    onInput={(event) => setStreet(event.detail.value)}
                  />
                </View>
                <View className='checkout-form-row checkout-form-row--switch'>
                  <Text className='checkout-form-switch-label'>设为默认地址</Text>
                  <Switch
                    checked={isDefault}
                    disabled={saveAddress.isPending || busy}
                    color={colors.primary}
                    onChange={(event) => setIsDefault(event.detail.value)}
                  />
                </View>
              </View>

              {formError && <View className='checkout-points-hint'>{formError}</View>}

              <NativeButton
                className={`checkout-save-addr-btn ${saveAddress.isPending || busy ? 'checkout-save-addr-btn--disabled' : ''}`}
                disabled={saveAddress.isPending || busy}
                loading={saveAddress.isPending}
                onClick={() => saveAddress.mutate()}
              >
                {saveAddress.isPending ? '正在保存地址…' : editingAddress ? '保存修改并使用' : '保存并使用此地址'}
              </NativeButton>
            </>
          )}
        </View>
      )}

      {/* 4. 选择其他地址半屏抽屉 */}
      {drawerOpen && (
        <View className='checkout-sheet-mask' onClick={() => setDrawerOpen(false)}>
          <View
            className='checkout-sheet'
            onClick={(event) => {
              event.stopPropagation()
            }}
          >
            <View className='checkout-sheet-head'>
              <Text className='checkout-sheet-title'>选择收货地址</Text>
              <View className='checkout-sheet-close' onClick={() => setDrawerOpen(false)}>
                <Icon name='Close' size={34} />
              </View>
            </View>
            <View className='checkout-sheet-list'>
              {addresses.map((item) => {
                const active = item.id === selectedAddressId
                return (
                  <View
                    key={item.id}
                    className={`checkout-sheet-item ${active ? 'checkout-sheet-item--active' : ''}`}
                    onClick={() => {
                      onSelectAddress(item)
                      setSubView('selected')
                      setDrawerOpen(false)
                    }}
                  >
                    <View className={`checkout-sheet-radio ${active ? 'checkout-sheet-radio--active' : ''}`}>
                      {active && <Icon name='Check' size={24} />}
                    </View>
                    <View className='checkout-sheet-item-body'>
                      <View className='checkout-address-top'>
                        <Text className='checkout-address-name'>{item.receiver_name}</Text>
                        <Text className='checkout-address-mobile'>{maskMobile(item.mobile)}</Text>
                        {item.is_default && <Text className='checkout-address-default-tag'>默认</Text>}
                      </View>
                      <View className='checkout-address-detail'>
                        {item.province}{item.city}{item.district} {item.street_address}
                      </View>
                    </View>
                    <View
                      className='checkout-sheet-edit'
                      onClick={(event) => {
                        event.stopPropagation()
                        openCreateForm(item)
                      }}
                    >
                      <Icon name='Edit' size={30} />
                    </View>
                  </View>
                )
              })}
            </View>
            <NativeButton
              className='checkout-sheet-add-btn'
              disabled={addresses.length >= 20}
              onClick={() => openCreateForm(null)}
            >
              {addresses.length >= 20 ? '最多保存 20 个收货地址' : '+ 新增收货地址'}
            </NativeButton>
          </View>
        </View>
      )}
    </View>
  )
}
