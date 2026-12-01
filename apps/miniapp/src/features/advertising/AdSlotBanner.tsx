import { useState } from 'react'
import { Image, Swiper, SwiperItem, View } from '@tarojs/components'
import { useQuery } from '@tanstack/react-query'
import type { PublicAdCategoryRead, PublicAdRead, ResponseModelPublicAdCategoryRead } from '@pinjie/api-client'
import { optionalAuthRequest, useSession } from '@/lib/session'
import { assetUrl } from '@/platform/media'
import { openAdTarget } from './navigation'
import './ad-banner.scss'

export function adCategoryQueryKey(code: string) {
  return ['advertising', 'category', code] as const
}

function resolveHeightRpx(data: PublicAdCategoryRead, variant: 'home' | 'mine'): number {
  const containerWidthRpx = variant === 'mine' ? 702 : 710
  const recWidth = data.recommended_width
  const recHeight = data.recommended_height
  const first = data.items?.[0]
  const width = recWidth && recHeight && recWidth > 0 && recHeight > 0 ? recWidth : (first?.image_width ?? null)
  const height = recWidth && recHeight && recWidth > 0 && recHeight > 0 ? recHeight : (first?.image_height ?? null)
  if (width && height && width > 0 && height > 0) {
    const ratio = Math.min(Math.max(width / height, 1.3), 4.6)
    return Math.round(containerWidthRpx / ratio)
  }
  return variant === 'mine' ? 180 : 284
}

function AdImageCard({
  ad,
  heightRpx,
  className,
}: {
  ad: PublicAdRead
  heightRpx: number
  className: string
}) {
  const [failed, setFailed] = useState(false)
  let source = ''
  if (!failed && ad.image_url) {
    try {
      source = assetUrl(ad.image_url)
    } catch {
      source = ''
    }
  }
  const style = {
    height: `${heightRpx}rpx`,
    ...(ad.bg_color ? { backgroundColor: ad.bg_color } : {}),
  }
  return (
    <View
      className={className}
      style={style}
      role={ad.link_type !== 'none' ? 'button' : undefined}
      ariaLabel={ad.title}
      onClick={() => { void openAdTarget(ad) }}
    >
      {source ? (
        <Image
          className='ad-slot-image'
          src={source}
          mode='aspectFill'
          webp
          lazyLoad
          onError={() => setFailed(true)}
        />
      ) : (
        <View className='ad-slot-fallback'>{ad.title}</View>
      )}
    </View>
  )
}

export function AdSlotBanner({
  code,
  visible = true,
  variant = 'home',
}: {
  code: string
  visible?: boolean
  variant?: 'home' | 'mine'
}) {
  const session = useSession()
  const isMember = Boolean(session.user?.phone_bound)
  const [activeIndex, setActiveIndex] = useState(0)

  const query = useQuery({
    queryKey: [...adCategoryQueryKey(code), session.epoch, isMember],
    queryFn: ({ signal }) =>
      optionalAuthRequest<ResponseModelPublicAdCategoryRead>(
        `/ads/categories/${encodeURIComponent(code)}`,
        signal,
      ),
    enabled: visible && Boolean(code),
  })

  const data = query.data
  const items = data?.items ?? []
  if (!data || !items.length || query.isError) {
    return null
  }

  const heightRpx = resolveHeightRpx(data, variant)
  const currentDot = activeIndex < items.length ? activeIndex : 0

  if (data.layout_type === 'grid') {
    const gridItemHeight = Math.round(Math.min(Math.max(heightRpx * 0.65, 160), 260))
    return (
      <View className={`ad-slot ad-slot--${variant}`}>
        <View className='ad-slot-grid'>
          {items.map((ad) => (
            <AdImageCard key={ad.id} ad={ad} heightRpx={gridItemHeight} className='ad-slot-grid-item' />
          ))}
        </View>
      </View>
    )
  }

  if (data.layout_type === 'single' || items.length === 1) {
    return (
      <View className={`ad-slot ad-slot--${variant}`}>
        <AdImageCard ad={items[0]} heightRpx={heightRpx} className='ad-slot-single' />
      </View>
    )
  }

  return (
    <View className={`ad-slot ad-slot--${variant}`}>
      <View className='ad-slot-carousel-wrap'>
        <Swiper
          className='ad-slot-swiper'
          style={{ height: `${heightRpx}rpx` }}
          autoplay
          circular
          interval={4500}
          duration={360}
          current={currentDot}
          onChange={(event) => setActiveIndex(event.detail.current)}
        >
          {items.map((ad) => (
            <SwiperItem key={ad.id}>
              <AdImageCard ad={ad} heightRpx={heightRpx} className='ad-slot-slide' />
            </SwiperItem>
          ))}
        </Swiper>
        <View className='ad-slot-dots'>
          {items.map((ad, index) => (
            <View
              key={ad.id}
              className={`ad-slot-dot${index === currentDot ? ' ad-slot-dot--active' : ''}`}
            />
          ))}
        </View>
      </View>
    </View>
  )
}
