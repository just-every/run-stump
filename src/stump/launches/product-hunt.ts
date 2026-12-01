export const PRODUCT_HUNT_HOME = 'https://www.producthunt.com/'
export const PRODUCT_HUNT_GUIDE = 'https://www.producthunt.com/launch'
export const PRODUCT_HUNT_FIELDS = 'https://help.producthunt.com/en/articles/17834537-4-build-your-product-page'

export const KIT_LIMITS = {
  name: 40, tagline: 60, description: 500, gallery: 8, alt_text: 300, topics: 3, topic: 80, maker_comment: 5_000,
} as const

export interface ProductHuntKit {
  product_url?: string
  logo_url?: string
  name: string
  tagline: string
  description: string
  gallery: Array<{ url: string; alt_text: string }>
  topics: string[]
  maker_comment: string
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i

/** Normalize launch links while preserving which launch a Product Page link selects. */
export function productHuntLaunchUrl(value: string): string | null {
  let url: URL
  try { url = new URL(value.trim()) } catch { return null }
  if (url.protocol !== 'https:' || !['www.producthunt.com', 'producthunt.com'].includes(url.hostname) || url.port || url.username || url.password) return null
  const [section, product, launches, launch, extra] = url.pathname.slice(1).replace(/\/$/, '').split('/')
  if (!product || !slug.test(product) || extra !== undefined) return null
  if (section === 'posts' && launches === undefined) return `${PRODUCT_HUNT_HOME}posts/${product}`
  if (section !== 'products') return null
  const selections = url.searchParams.getAll('launch')
  const selected = launches === 'launches' && selections.length === 0 ? launch
    : launches === undefined && selections.length === 1 ? selections[0] : null
  return selected && slug.test(selected) ? `${PRODUCT_HUNT_HOME}products/${product}/launches/${selected}` : null
}

export const productHuntLaunchSlug = (url: string) => url.slice(url.lastIndexOf('/') + 1).toLowerCase()
