const MINIAPP_LINK_PREFIX = 'miniapp://'

/**
 * 预处理服务端下发的安全碎片 HTML：
 * 1. 将站内链接 href="/..." 改写为 href="miniapp:///..."，配合 mp-html 的 copy-link={false}
 *    彻底禁止 mp-html 内部默认调用 wx.navigateTo 导致双跳或绕过登录守卫，完全交由 onLinktap 接管；
 * 2. 将站内图片 src 经统一资源源站校验函数转换为完整可信地址。
 */
export function prepareBlockHtml(rawHtml: string, resolveAssetUrl: (value: string) => string): string {
  if (!rawHtml) return ''

  const withSafeLinks = rawHtml.replace(
    /(<a\b[^>]*?\bhref=")([^"]+)(")/gi,
    (_full, prefix: string, href: string, suffix: string) => {
      const cleaned = href.trim()
      if (cleaned.startsWith('/')) {
        return `${prefix}${MINIAPP_LINK_PREFIX}${cleaned}${suffix}`
      }
      return `${prefix}${cleaned}${suffix}`
    },
  )

  return withSafeLinks.replace(
    /(<img\b[^>]*?\bsrc=")([^"]+)(")/gi,
    (_full, prefix: string, src: string, suffix: string) => {
      try {
        const resolved = resolveAssetUrl(src.trim())
        return `${prefix}${resolved}${suffix}`
      } catch {
        return `${prefix}${suffix}`
      }
    },
  )
}

/** 还原由 prepareBlockHtml 改写过的站内链接前缀，外部 https:// 链接原样返回。 */
export function restoreBlockHref(rawHref?: string): string {
  if (!rawHref) return ''
  const cleaned = rawHref.trim()
  if (cleaned.startsWith(MINIAPP_LINK_PREFIX)) {
    return cleaned.slice(MINIAPP_LINK_PREFIX.length)
  }
  return cleaned
}
