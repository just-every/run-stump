import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { stumpFetch } from '../net/fetch.ts'
import { productHuntLaunchSlug, productHuntLaunchUrl } from './product-hunt.ts'

const endpoint = 'https://api.producthunt.com/v2/api/graphql'
const query = 'query Launch($slug: String!) { post(slug: $slug) { id slug url scheduledAt } }'

/** The approved API confirms a launch by its unique post slug and returns its public URL. */
export async function checkProductHuntLaunch(env: StumpEnv, url: string, now: number) {
  const token = env.STUMP_PRODUCT_HUNT_TOKEN?.trim()
  if (!token) return null
  const slug = productHuntLaunchSlug(url)
  let response: Response
  try {
    response = await stumpFetch(env, fetch, { maxBytes: 64 * 1024 })(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query, variables: { slug } }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return refuse('link_check_failed', { network: 'producthunt', reason: 'Product Hunt could not be reached. Try again.' })
  }
  if (!response.ok) {
    await response.body?.cancel()
    return refuse('link_check_failed', { network: 'producthunt', status: response.status, reason: 'Product Hunt could not check the launch. Try again or ask your administrator to check API access.' })
  }
  const answer = await response.json().catch(() => null) as { data?: { post?: { id?: unknown; slug?: unknown; url?: unknown; scheduledAt?: unknown } | null }; errors?: unknown[] } | null
  const post = answer?.data?.post
  const missing = () => refuse('post_not_found', { network: 'Product Hunt', url, reason: 'Product Hunt has no public launch at that link.' })
  if (!answer?.errors?.length && post === null) return missing()
  const date = typeof post?.scheduledAt === 'string' ? Date.parse(post.scheduledAt) : null
  if (answer?.errors?.length || !post || typeof post.id !== 'string' || !post.id || typeof post.url !== 'string' ||
      typeof post.slug !== 'string' || (post.scheduledAt !== null && (date === null || !Number.isFinite(date)))) {
    return refuse('link_check_failed', { network: 'producthunt', reason: 'Product Hunt returned an unreadable launch record. Try again.' })
  }
  const checkedUrl = productHuntLaunchUrl(post.url)
  const bothProductPaths = url.includes('/products/') && checkedUrl?.includes('/products/')
  if (!checkedUrl || post.slug.toLowerCase() !== slug || productHuntLaunchSlug(checkedUrl) !== slug ||
    (bothProductPaths && checkedUrl.toLowerCase() !== url.toLowerCase()) || (date !== null && date > now)) {
    return missing()
  }
  return { id: post.id, url: checkedUrl, posted_at: date }
}
