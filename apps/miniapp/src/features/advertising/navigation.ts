import Taro from '@tarojs/taro'
import type { PublicAdRead } from '@pinjie/api-client'
import { openCategoryTab } from '@/lib/category-navigation'
import { openMiniappPath } from '@/lib/miniapp-navigation'

let navigating = false

export async function openAdTarget(ad: PublicAdRead): Promise<void> {
  if (ad.link_type === 'none' || navigating) return
  if (ad.link_type === 'miniapp_page' && ad.link_value) {
    await openMiniappPath(ad.link_value)
    return
  }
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
    }
  } catch {
    void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
  } finally {
    navigating = false
  }
}
