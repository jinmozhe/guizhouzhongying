import Taro from '@tarojs/taro'
import type { PublicAdRead } from '@pinjie/api-client'
import { beginAuthentication } from '@/lib/auth-navigation'
import { authTabPaths } from '@/lib/auth-target'
import { openCategoryTab } from '@/lib/category-navigation'
import { phoneReady, signedIn } from '@/lib/session'

const identityOnlyPaths = new Set([
  '/subpackages/account/profile/index',
  '/subpackages/account/settings/index',
  '/subpackages/account/sessions/index',
  '/subpackages/account/closure/index',
])

const publicSubpackagePaths = new Set([
  '/subpackages/catalog/detail/index',
  '/subpackages/local/merchant/index',
  '/subpackages/local/merchants/index',
  '/subpackages/account/auth/index',
  '/subpackages/account/privacy/index',
  '/subpackages/service/help/index',
])

let navigating = false

function parseQuery(rawQuery: string): Record<string, string> {
  const result: Record<string, string> = {}
  if (!rawQuery) return result
  for (const part of rawQuery.split('&')) {
    const [rawKey, rawValue = ''] = part.split('=')
    if (!rawKey) continue
    try {
      result[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue)
    } catch {
      result[rawKey] = rawValue
    }
  }
  return result
}

export async function openAdTarget(ad: PublicAdRead): Promise<void> {
  if (ad.link_type === 'none' || navigating) return
  navigating = true
  try {
    if (ad.link_type === 'product' && ad.target_product_id) {
      await Taro.navigateTo({
        url: `/subpackages/catalog/detail/index?id=${encodeURIComponent(ad.target_product_id)}`,
      })
      return
    }
    if (ad.link_type === 'category' && ad.target_category_id) {
      await openCategoryTab({ categoryId: ad.target_category_id })
      return
    }
    if (ad.link_type === 'miniapp_page' && ad.link_value) {
      const targetUrl = ad.link_value.trim()
      const [basePath, rawQuery = ''] = targetUrl.split('?')
      if (basePath === '/pages/category/index') {
        const query = parseQuery(rawQuery)
        await openCategoryTab({
          categoryId: query.categoryId || query.category_id,
          keyword: query.keyword,
        })
        return
      }
      if (authTabPaths.has(basePath)) {
        await Taro.switchTab({ url: basePath })
        return
      }
      if (identityOnlyPaths.has(basePath)) {
        if (!signedIn()) {
          await beginAuthentication(targetUrl, false)
          return
        }
        await Taro.navigateTo({ url: targetUrl })
        return
      }
      if (!publicSubpackagePaths.has(basePath)) {
        if (!phoneReady()) {
          await beginAuthentication(targetUrl, true)
          return
        }
      }
      await Taro.navigateTo({ url: targetUrl })
    }
  } catch {
    void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
  } finally {
    navigating = false
  }
}
