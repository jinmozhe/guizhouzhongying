import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import { Button as NativeButton, Text, View } from '@tarojs/components'
import { Popup } from '@nutui/nutui-react-taro/dist/es/packages/popup/popup'
import '@nutui/nutui-react-taro/dist/es/packages/popup/style'
import { Icon } from '@/components/Icon'
import { ApiError } from '@/lib/api'
import { DEFAULT_SITE_NAME, useSiteProfileQuery } from '@/lib/site-brand'
import './after-sales-modal.scss'

function normalizeDialNumber(phone: string): string {
  return phone.replace(/\s+/g, '')
}

// 平台统一售后服务电话弹窗：支持点击手机号直接拨打、一键拨号及复制号码。
export function AfterSalesPhoneModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const query = useSiteProfileQuery(open)
  const { refetch } = query
  const [actionNotice, setActionNotice] = useState('')

  useEffect(() => {
    if (!open) {
      setActionNotice('')
      return
    }
    setActionNotice('')
    void refetch()
  }, [open, refetch])

  const siteName = query.data?.name?.trim() || DEFAULT_SITE_NAME
  const phone = query.data?.customer_service_phone?.trim() || ''
  const errorText = query.error instanceof Error && query.error.message.trim()
    ? query.error.message.trim()
    : '平台服务电话加载失败，请稍后重试'
  const errorRequestId = query.error instanceof ApiError ? query.error.requestId : undefined

  const handleCall = () => {
    if (!phone) return
    setActionNotice('')
    void Taro.makePhoneCall({ phoneNumber: normalizeDialNumber(phone) })
      .catch(() => {
        setActionNotice('拨号未完成，可再次点击号码或复制后手动拨打')
      })
  }

  const handleCopy = () => {
    if (!phone) return
    setActionNotice('')
    void Taro.setClipboardData({ data: phone })
      .then(() => {
        setActionNotice('服务电话已复制')
      })
      .catch(() => {
        setActionNotice('复制失败，请长按或手动记录号码')
      })
  }

  // 使用独立宿主容器隔离遮罩与弹层节点，防止 Taro 关闭重开时节点位置漂移。
  return <View className='order-after-sales-host'>
    <Popup
      className='order-after-sales-modal'
      overlayClassName='order-after-sales-overlay'
      visible={open}
      position='center'
      round
      onClose={onClose}
    >
      <View className='order-after-sales-card'>
        <NativeButton
          className='order-after-sales-dismiss'
          ariaLabel='关闭售后服务弹窗'
          onClick={onClose}
        >
          <View className='order-after-sales-dismiss-circle'>
            <Icon name='Close' size={22} />
          </View>
        </NativeButton>

        <View className='order-after-sales-head'>
          <View className='order-after-sales-badge'>
            <Icon name='Service' size={44} />
          </View>
          <View className='order-after-sales-title'>平台售后服务</View>
          <View className='order-after-sales-sub'>{siteName}平台统一服务电话</View>
        </View>

        {query.isPending && !query.data ? (
          <View className='order-after-sales-state'>
            <Text>正在获取平台服务电话…</Text>
          </View>
        ) : query.isError && !query.data ? (
          <View className='order-after-sales-error-wrap'>
            <View className='order-after-sales-error'>
              <View>{errorText}</View>
              {errorRequestId && <View className='order-after-sales-error-id'>追踪编号：{errorRequestId}</View>}
            </View>
            <View className='order-after-sales-actions'>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--outline'
                onClick={onClose}
              >
                关闭
              </NativeButton>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--primary'
                disabled={query.isFetching}
                loading={query.isFetching}
                onClick={() => { void refetch() }}
              >
                重新获取
              </NativeButton>
            </View>
          </View>
        ) : phone ? (
          <>
            <NativeButton
              className='order-after-sales-phone-box'
              ariaLabel={`点击拨打平台服务电话 ${phone}`}
              onClick={handleCall}
            >
              <View className='order-after-sales-phone-icon'>
                <Icon name='Phone' size={34} />
              </View>
              <View className='order-after-sales-phone-body'>
                <Text className='order-after-sales-phone-number'>{phone}</Text>
                <Text className='order-after-sales-phone-hint'>点击号码直接拨打</Text>
              </View>
            </NativeButton>

            {actionNotice && <View className='order-after-sales-notice'>{actionNotice}</View>}

            <View className='order-after-sales-tip'>
              咨询售后时可提供订单号，以便客服为您快速处理。
            </View>

            <View className='order-after-sales-actions'>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--outline'
                onClick={handleCopy}
              >
                <Icon name='Copy' size={28} />
                <Text>复制号码</Text>
              </NativeButton>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--primary'
                onClick={handleCall}
              >
                <Icon name='Phone' size={28} />
                <Text>立即拨打</Text>
              </NativeButton>
            </View>
          </>
        ) : (
          <View className='order-after-sales-empty-wrap'>
            <View className='order-after-sales-empty'>
              平台暂未配置售后服务电话，请稍后再试或联系对应门店。
            </View>
            <View className='order-after-sales-actions'>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--outline'
                disabled={query.isFetching}
                loading={query.isFetching}
                onClick={() => { void refetch() }}
              >
                刷新重试
              </NativeButton>
              <NativeButton
                className='order-after-sales-btn order-after-sales-btn--primary'
                onClick={onClose}
              >
                我知道了
              </NativeButton>
            </View>
          </View>
        )}
      </View>
    </Popup>
  </View>
}
