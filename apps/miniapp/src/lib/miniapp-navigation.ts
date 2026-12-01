import Taro from '@tarojs/taro'
import { beginAuthentication } from './auth-navigation'
import { authTabPaths } from './auth-target'
import { openCategoryTab } from './category-navigation'
import { phoneReady, signedIn } from './session'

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

/** 统一执行小程序站内路径跳转：自动分流 TabBar、分类意图、需登录/绑手机号页及普通公开页。 */
export async function openMiniappPath(rawUrl: string): Promise<void> {
  const targetUrl = rawUrl.trim()
  if (!targetUrl.startsWith('/') || navigating) return
  navigating = true
  try {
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
  } catch {
    void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
  } finally {
    navigating = false
  }
}

/** 处理内容碎片中的任意链接：站内路径走统一跳转分发器，外部 HTTPS 链接自动复制并提示在浏览器打开。 */
export async function openBlockHref(rawHref: string): Promise<void> {
  const cleaned = rawHref.trim()
  if (!cleaned) return
  if (cleaned.startsWith('/')) {
    await openMiniappPath(cleaned)
    return
  }
  if (/^https:\/\//i.test(cleaned)) {
    try {
      await Taro.setClipboardData({ data: cleaned })
      void Taro.showToast({ title: '链接已复制，请在浏览器中打开', icon: 'none' })
    } catch {
      void Taro.showToast({ title: '链接复制失败，请重试', icon: 'none' })
    }
  }
}
