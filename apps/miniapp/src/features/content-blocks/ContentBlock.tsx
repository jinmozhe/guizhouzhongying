import { useMemo } from 'react'
import { View } from '@tarojs/components'
import { useQuery } from '@tanstack/react-query'
import type {
  PublicContentBlockRead,
  ResponseModelListPublicContentBlockRead,
  ResponseModelPublicContentBlockRead,
} from '@pinjie/api-client'
import { getPublic } from '@/lib/api'
import { openBlockHref } from '@/lib/miniapp-navigation'
import { assetUrl } from '@/platform/media'
import { colors, richTextStyle } from '@/styles/colors'
import { prepareBlockHtml, restoreBlockHref } from './html-transform'
import './content-block.scss'

const BLOCK_TAG_STYLE: Record<string, string> = {
  p: 'margin: 0 0 8px 0;',
  a: `color: ${colors.info}; text-decoration: underline;`,
  img: 'max-width: 100%; height: auto; vertical-align: middle; border-radius: 6px;',
  h2: 'font-size: 16px; font-weight: 600; margin: 0 0 8px 0;',
  h3: 'font-size: 15px; font-weight: 600; margin: 0 0 6px 0;',
  ul: 'padding-left: 18px; margin: 0 0 8px 0;',
  ol: 'padding-left: 18px; margin: 0 0 8px 0;',
}

/** 单碎片查询 Key，便于所在页面下拉刷新时按前缀 ['content-blocks'] 或按单个编码失效缓存。 */
export function contentBlockQueryKey(code: string) {
  return ['content-blocks', 'single', code.trim().toLowerCase()] as const
}

/** 批量碎片查询 Key，适用于同一页面内放置多个内容碎片时合并为单次网络请求。 */
export function contentBlocksBatchQueryKey(codes: readonly string[]) {
  const normalized = Array.from(new Set(codes.map((item) => item.trim().toLowerCase()).filter(Boolean)))
  return ['content-blocks', 'batch', normalized.join(',')] as const
}

/** 批量拉取多个编码的内容碎片，返回以小写 code 为键的映射表。 */
export function useContentBlocks(codes: readonly string[], visible = true) {
  const normalized = useMemo(
    () => Array.from(new Set(codes.map((item) => item.trim().toLowerCase()).filter(Boolean))),
    [codes],
  )
  const query = useQuery({
    queryKey: contentBlocksBatchQueryKey(normalized),
    queryFn: ({ signal }) =>
      getPublic<ResponseModelListPublicContentBlockRead>(
        `/blocks?codes=${encodeURIComponent(normalized.join(','))}`,
        signal,
      ),
    enabled: visible && normalized.length > 0,
  })

  const map = useMemo(() => {
    const result: Record<string, PublicContentBlockRead> = {}
    for (const item of query.data ?? []) {
      result[item.code] = item
    }
    return result
  }, [query.data])

  return { ...query, blocksByCode: map }
}

export type ContentBlockProps = {
  /** 全站唯一内容碎片编码 */
  code: string
  /** 当前页面是否可见，配合页面 useDidShow / useDidHide 暂停不可见页请求 */
  visible?: boolean
  /** 外部预先批量拉取的碎片数据；传入后不再重复发起单条请求 */
  block?: PublicContentBlockRead
  /** 外壳风格：plain 无外框贴合嵌入位置（默认）；card 标准白色圆角卡片 */
  variant?: 'plain' | 'card'
  /** 外部追加样式类名 */
  className?: string
}

/**
 * 全站通用内容碎片展示组件：
 * 在小程序任意页面、任意位置只需放置 `<ContentBlock code="your_code" />` 即可渲染。
 * 当碎片不存在、已停用、不在生效时间窗内、内容为空或接口异常时零高度静默隐藏。
 */
export function ContentBlock({
  code,
  visible = true,
  block,
  variant = 'plain',
  className = '',
}: ContentBlockProps) {
  const normalizedCode = code.trim().toLowerCase()
  const shouldFetch = !block && visible && Boolean(normalizedCode)

  const query = useQuery({
    queryKey: contentBlockQueryKey(normalizedCode),
    queryFn: ({ signal }) =>
      getPublic<ResponseModelPublicContentBlockRead>(
        `/blocks/${encodeURIComponent(normalizedCode)}`,
        signal,
      ),
    enabled: shouldFetch,
  })

  const data = block ?? query.data
  const renderedHtml = useMemo(() => {
    if (!data || !data.exists || data.content_format !== 'block_html_v1' || !data.content_html) {
      return ''
    }
    return prepareBlockHtml(data.content_html, assetUrl)
  }, [data])

  if (!renderedHtml || (!block && query.isError)) {
    return null
  }

  return (
    <View className={`content-block content-block--${variant}${className ? ` ${className}` : ''}`}>
      <mp-html
        content={renderedHtml}
        domain={__ASSET_BASE_URL__}
        selectable
        copy-link={false}
        use-anchor={false}
        lazy-load
        preview-img
        container-style={richTextStyle}
        tag-style={BLOCK_TAG_STYLE}
        onLinktap={(event) => {
          const originalHref = restoreBlockHref(event?.detail?.href)
          if (originalHref) {
            void openBlockHref(originalHref)
          }
        }}
      />
    </View>
  )
}
