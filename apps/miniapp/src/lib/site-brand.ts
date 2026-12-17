import { useQuery } from '@tanstack/react-query'
import type { ResponseModelSiteProfileRead } from '@pinjie/api-client'
import { getPublic } from './api'

export const DEFAULT_SITE_NAME = '众赢生活'
export const SITE_PROFILE_QUERY_KEY = ['public', 'site-profile'] as const

// 共享公开站点资料查询，供品牌名称与平台售后服务电话弹窗复用同一份缓存。
export function useSiteProfileQuery(enabled = true) {
  return useQuery({
    queryKey: SITE_PROFILE_QUERY_KEY,
    enabled,
    queryFn: ({ signal }) => getPublic<ResponseModelSiteProfileRead>('/system/site-profile', signal),
    staleTime: 60_000,
    retry: false,
  })
}

// 读取公开站点资料中的站点名称；加载中或异常时回退默认品牌名，不阻断页面交互。
export function useSiteName(): string {
  const { data } = useSiteProfileQuery()
  return data?.name?.trim() || DEFAULT_SITE_NAME
}
