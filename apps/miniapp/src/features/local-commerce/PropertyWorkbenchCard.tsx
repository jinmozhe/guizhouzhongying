import { useState } from 'react'
import { useDidShow } from '@tarojs/taro'
import { Button as NativeButton, Text, View } from '@tarojs/components'
import { useQuery } from '@tanstack/react-query'
import type { BusinessRoleSummaryRead, ResponseModelPropertyOverviewRead } from '@pinjie/api-client'
import { Icon } from '@/components/Icon'
import { privateRequest, useSession } from '@/lib/session'
import { formatPointsDisplay, tryReadPropertyPending } from './property-pending'
import './property-workbench.scss'

type Props = {
  role: BusinessRoleSummaryRead
  open: (target: string, access?: 'phone' | 'public' | 'identity') => void
}

/** 物业角色在“我的”页面的独立工作台卡片，与商家工作台保持同级结构与统一配色。 */
export function PropertyWorkbenchCard({ role, open }: Props) {
  const session = useSession()
  const [pendingState, setPendingState] = useState(() => tryReadPropertyPending(session.user?.id))

  const overview = useQuery({
    queryKey: ['private', 'property-overview', session.epoch, role.id],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelPropertyOverviewRead>('/property/overview', { signal }),
  })

  useDidShow(() => {
    setPendingState(tryReadPropertyPending(session.user?.id))
    void overview.refetch()
  })

  const isActive = overview.data ? overview.data.is_active : role.is_active

  return (
    <View className='property-wb-card'>
      <View className='property-wb-head'>
        <View className='property-wb-title-group'>
          <View className='property-wb-title-row'>
            <Text className='property-wb-title'>物业工作台</Text>
            <View className={`property-wb-badge ${isActive ? 'property-wb-badge--success' : 'property-wb-badge--warning'}`}>
              {isActive ? '服务中' : '已停用'}
            </View>
          </View>
          <View className='property-wb-subtitle'>{overview.data?.operator_name ?? role.name}</View>
        </View>
        <NativeButton
          className='property-wb-link'
          onClick={() => open('/subpackages/local/property/index?tab=records')}
        >
          <Text>发放记录</Text>
          <Icon name='ArrowRight' size={24} />
        </NativeButton>
      </View>

      <NativeButton
        className={`property-wb-primary-btn${isActive ? '' : ' property-wb-primary-btn--disabled'}`}
        disabled={!isActive}
        onClick={() => open('/subpackages/local/property/index')}
      >
        <Icon name='Star' size={36} />
        <Text>{isActive ? '给业主发放积分' : '授权已停用，暂停发放积分'}</Text>
      </NativeButton>

      {(pendingState.value || pendingState.error) && (
        <View className='property-wb-pending-bar' role='alert'>
          <Text>
            {pendingState.error
              ? pendingState.error
              : `有 1 笔发放结果待确认（${formatPointsDisplay(pendingState.value?.points)} 积分）`}
          </Text>
          <NativeButton
            className='property-wb-pending-btn'
            onClick={() => open('/subpackages/local/property/index')}
          >
            立即核对
          </NativeButton>
        </View>
      )}

      {!isActive && (
        <View className='property-wb-alert'>
          当前物业授权已停用，暂停查询会员与发放积分；历史发放统计与记录仍可只读查看。
        </View>
      )}

      {overview.isError ? (
        <View className='property-wb-metrics-error'>
          <Text>发分概览读取失败</Text>
          <NativeButton className='property-wb-retry' onClick={() => { void overview.refetch() }}>
            重试
          </NativeButton>
        </View>
      ) : (
        <View className='property-wb-metrics'>
          <NativeButton
            className='property-wb-metric'
            onClick={() => open('/subpackages/local/property/index?tab=records&range=today')}
          >
            <Text className='property-wb-metric-val'>
              {overview.isPending ? '加载中' : `${overview.data.today_grant_count} 笔`}
            </Text>
            <Text className='property-wb-metric-label'>今日发放</Text>
          </NativeButton>
          <NativeButton
            className='property-wb-metric'
            onClick={() => open('/subpackages/local/property/index?tab=records&range=today')}
          >
            <Text className='property-wb-metric-val property-wb-metric-val--reward'>
              {overview.isPending ? '加载中' : `${formatPointsDisplay(overview.data.today_grant_points)} 分`}
            </Text>
            <Text className='property-wb-metric-label'>今日发分</Text>
          </NativeButton>
          <NativeButton
            className='property-wb-metric'
            onClick={() => open('/subpackages/local/property/index?tab=records')}
          >
            <Text className='property-wb-metric-val property-wb-metric-val--reward'>
              {overview.isPending ? '加载中' : `${formatPointsDisplay(overview.data.total_grant_points)} 分`}
            </Text>
            <Text className='property-wb-metric-label'>累计发分</Text>
          </NativeButton>
        </View>
      )}
    </View>
  )
}
