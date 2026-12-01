export const PRODUCT_HUNT_HOME = 'https://www.producthunt.com/'
export const PRODUCT_HUNT_GUIDE = 'https://www.producthunt.com/launch'

export const KIT_LIMITS = {
  name: 40, tagline: 60, description: 260, gallery: 8, alt_text: 300, topics: 3, topic: 80, maker_comment: 10_000,
} as const

export interface ProductHuntKit {
  name: string
  tagline: string
  description: string
  gallery: Array<{ url: string; alt_text: string }>
  topics: string[]
  maker_comment: string
}

/** Normalize a public launch address, dropping tracking and comment anchors. */
export function productHuntLaunchUrl(value: string): string | null {
  let url: URL
  try { url = new URL(value.trim()) } catch { return null }
  if (url.protocol !== 'https:' || !['www.producthunt.com', 'producthunt.com'].includes(url.hostname) || url.port || url.username || url.password) return null
  if (!/^\/(?:posts\/[a-z0-9]+(?:-[a-z0-9]+)*|products\/[a-z0-9]+(?:-[a-z0-9]+)*\/launches\/[a-z0-9]+(?:-[a-z0-9]+)*)\/?$/i.test(url.pathname)) return null
  return PRODUCT_HUNT_HOME + url.pathname.slice(1).replace(/\/$/, '')
}
