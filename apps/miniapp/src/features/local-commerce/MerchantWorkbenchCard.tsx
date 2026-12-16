import { useState } from 'react'
import Taro, { useDidShow } from '@tarojs/taro'
import { Button as NativeButton, Text, View } from '@tarojs/components'
import { useQuery } from '@tanstack/react-query'
import type { BusinessRoleSummaryRead, ResponseModelMerchantOverviewRead } from '@pinjie/api-client'
import { Icon } from '@/components/Icon'
import { privateRequest, useSession } from '@/lib/session'
import { isScanCancelledError, stashPendingScanCode } from './merchant-scan-handoff'
import './merchant-workbench.scss'

type Props = {
  role: BusinessRoleSummaryRead
  open: (target: string, access?: 'phone' | 'public' | 'identity') => void
}

/** 商家角色在“我的”页面的独立工作台卡片：提供一键扫码核销、门店入口与今日经营/待对账速览。 */
export function MerchantWorkbenchCard({ role, open }: Props) {
  const session = useSession()
  const [scanError, setScanError] = useState('')
  const [scanning, setScanning] = useState(false)

  const overview = useQuery({
    queryKey: ['private', 'merchant-overview', session.epoch, role.id],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelMerchantOverviewRead>('/merchant/overview', { signal }),
  })

  useDidShow(() => {
    void overview.refetch()
  })

  const isActive = overview.data ? overview.data.is_active : role.is_active

  async function handleQuickScan() {
    if (!isActive || scanning) return
    setScanError('')
    setScanning(true)
    try {
      const result = await Taro.scanCode({ onlyFromCamera: true, scanType: ['qrCode'] })
      const scanned = (result.result || '').trim()
      if (!scanned) {
        setScanError('未识别到有效核销码，请重新扫码。')
        return
      }
      stashPendingScanCode(scanned, session.epoch)
      open('/subpackages/local/redemption/index')
    } catch (error) {
      if (!isScanCancelledError(error)) {
        setScanError('扫码未完成或相机权限未授权，请检查相机权限后重试。')
      }
    } finally {
      setScanning(false)
    }
  }

  return (
    <View className='merchant-wb-card'>
      <View className='merchant-wb-head'>
        <View className='merchant-wb-title-group'>
          <View className='merchant-wb-title-row'>
            <Text className='merchant-wb-title'>商家工作台</Text>
            <View className={`merchant-wb-badge ${isActive ? 'merchant-wb-badge--success' : 'merchant-wb-badge--warning'}`}>
              {isActive ? '营业中' : '已停用'}
            </View>
          </View>
          <View className='merchant-wb-subtitle'>{overview.data?.merchant_name ?? role.name}</View>
        </View>
        <NativeButton
          className='merchant-wb-link'
          onClick={() => open('/subpackages/local/store/index')}
        >
          <Text>我的门店</Text>
          <Icon name='ArrowRight' size={24} />
        </NativeButton>
      </View>

      {(overview.data?.pending_home_delivery_count ?? 0) > 0 && (
        <View
          className='merchant-wb-delivery-alert'
          onClick={() => open('/subpackages/local/store/index?tab=pending&mode=home_delivery')}
        >
          <View className='merchant-wb-delivery-alert-left'>
            <Icon name='Transit' size={32} />
            <Text className='merchant-wb-delivery-alert-text'>
              您有 {overview.data?.pending_home_delivery_count} 笔待送货上门订单，点击查看地址并送货
            </Text>
          </View>
          <Icon name='ArrowRight' size={24} />
        </View>
      )}

      <View className='merchant-wb-actions'>
        <NativeButton
          className={`merchant-wb-scan-btn${isActive ? '' : ' merchant-wb-scan-btn--disabled'}`}
          disabled={!isActive || scanning}
          onClick={() => { void handleQuickScan() }}
        >
          <Icon name='Scan' size={32} />
          <Text>{scanning ? '扫码中...' : isActive ? '扫码核销' : '暂停扫码'}</Text>
        </NativeButton>
        <NativeButton
          className={`merchant-wb-batch-btn${isActive ? '' : ' merchant-wb-batch-btn--disabled'}`}
          disabled={!isActive}
          onClick={() => open('/subpackages/local/store/index?tab=pending&mode=home_delivery&batch=1')}
        >
          <Icon name='Transit' size={32} />
          <Text>
            {isActive
              ? (overview.data?.pending_home_delivery_count ?? 0) > 0
                ? `批量核销 (${overview.data?.pending_home_delivery_count})`
                : '批量核销'
              : '暂停批量'}
          </Text>
        </NativeButton>
      </View>

      {!isActive && (
        <View className='merchant-wb-alert'>
          当前门店已停用，暂停新下单与核销；历史核销记录、未结清应收与平台结算批次仍可只读查看。
        </View>
      )}
      {scanError && <View className='merchant-wb-alert' role='alert'>{scanError}</View>}

      {overview.isError ? (
        <View className='merchant-wb-metrics-error'>
          <Text>经营概览读取失败</Text>
          <NativeButton className='merchant-wb-retry' onClick={() => { void overview.refetch() }}>
            重试
          </NativeButton>
        </View>
      ) : (
        <View className='merchant-wb-metrics'>
          <NativeButton
            className='merchant-wb-metric'
            onClick={() => open('/subpackages/local/redemption/index')}
          >
            <Text className='merchant-wb-metric-val'>
              {overview.isPending ? '加载中' : `${overview.data.today_redeemed_count} 笔`}
            </Text>
            <Text className='merchant-wb-metric-label'>今日核销</Text>
          </NativeButton>
          <NativeButton
            className='merchant-wb-metric'
            onClick={() => open('/subpackages/local/redemption/index')}
          >
            <Text className='merchant-wb-metric-val merchant-wb-metric-val--money'>
              {overview.isPending ? '加载中' : `¥${overview.data.today_redeemed_amount}`}
            </Text>
            <Text className='merchant-wb-metric-label'>今日核销额</Text>
          </NativeButton>
          <NativeButton
            className='merchant-wb-metric'
            onClick={() => open('/subpackages/local/finance/index')}
          >
            <Text className='merchant-wb-metric-val merchant-wb-metric-val--money'>
              {overview.isPending ? '加载中' : `¥${overview.data.unsettled_amount}`}
            </Text>
            <Text className='merchant-wb-metric-label'>待对账应收</Text>
          </NativeButton>
        </View>
      )}
    </View>
  )
}
