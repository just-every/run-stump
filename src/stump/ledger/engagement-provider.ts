import type { ActionContext } from '../actions/types.ts'
import { rateLimitRetryAt } from '../lib/discovery/http.ts'
import { LINKEDIN_API_BASE, LINKEDIN_API_VERSION, linkedInDayWindow } from '../lib/linkedin/index.ts'
import { X_API_BASE } from '../lib/x/index.ts'
import { stumpFetch } from '../net/fetch.ts'

const linkedIn = {
  impressions: 'IMPRESSION', reactions: 'REACTION', comments: 'COMMENT',
  reshares: 'RESHARE', saves: 'POST_SAVE', link_clicks: 'LINK_CLICKS',
}
export const MEMBER_REQUESTS = Object.keys(linkedIn).length
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
type Metrics = Record<string, number | null>
type Post = { network: 'x' | 'linkedin'; network_id: string; posted_at: number; author: string }
type Reading = { status: string; metrics: Metrics | null; requests: number; retry_at: number | null; returned: boolean }

function retryAt(headers: Headers, now: number, network: Post['network']) {
  const reset = Number(headers.get('x-rate-limit-reset')) * 1000
  const when = Math.max(rateLimitRetryAt(headers, now) ?? 0, Number.isSafeInteger(reset) ? reset : 0)
  if (when > now && when < 8.64e15) return when
  return network === 'x' ? now + 900_000 : Date.parse(linkedInDayWindow(now).resetsAt)
}

// Only one entity, never a timeline, aggregate, search, redirect or provider-supplied URL.
// https://docs.x.com/x-api/fundamentals/fields and /metrics
// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics
export async function readEngagement(ctx: ActionContext, post: Post, access: string, current: () => Promise<boolean>): Promise<Reading> {
  const send = stumpFetch(ctx.env, fetch, { maxBytes: 128 * 1024 })
  const headers = new Headers({ authorization: `Bearer ${access}`, accept: 'application/json' })
  const result: Reading = { status: 'unavailable', metrics: null, requests: 0, retry_at: null, returned: false }

  async function get(url: string) {
    if (!await current()) { result.status = 'stale'; return null }
    result.requests++
    try {
      const response = await send(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) })
      if (response.status === 200) return await response.json() as Record<string, unknown>
      const status = response.status
      result.status = status === 429 ? 'rate_limited' : status === 401 ? 'access_expired' : status === 403 ? 'access_denied'
        : status === 402 ? 'credits_exhausted' : status === 404 ? 'not_found' : 'network_error'
      if (status === 429) result.retry_at = retryAt(response.headers, ctx.now(), post.network)
      await response.body?.cancel()
    } catch { result.status = 'network_error' }
    return null
  }

  const id = post.network_id
  let metrics: Metrics
  if (post.network === 'x') {
    const recent = ctx.now() - post.posted_at < 30 * 86_400_000
    const fields = 'author_id,public_metrics' + (recent ? ',non_public_metrics' : '')
    const body = await get(`${X_API_BASE}/2/tweets/${id}?tweet.fields=${fields}`)
    if (!body) return result
    const data = body.data as { id?: unknown; author_id?: unknown; public_metrics?: Metrics; non_public_metrics?: Metrics } | undefined
    result.returned = !!data && typeof data.id === 'string'
    if (!data || data.id !== id || data.author_id !== post.author) return { ...result, status: 'ambiguous_identity' }
    const pub = data.public_metrics, own = recent ? data.non_public_metrics : undefined
    const reposts = pub?.repost_count !== undefined && pub.retweet_count !== undefined && pub.repost_count !== pub.retweet_count
      ? null : count(pub?.repost_count ?? pub?.retweet_count)
    metrics = {
      impressions: count(pub?.impression_count), likes: count(pub?.like_count), replies: count(pub?.reply_count),
      reposts, quotes: count(pub?.quote_count), bookmarks: count(pub?.bookmark_count),
      link_clicks: count(own?.url_link_clicks), engagements: count(own?.engagements),
    }
  } else {
    headers.set('LinkedIn-Version', LINKEDIN_API_VERSION)
    headers.set('X-Restli-Protocol-Version', '2.0.0')
    const kind = id.startsWith('urn:li:share:') ? 'share' : 'ugc'
    const entity = `(${kind}:${encodeURIComponent(id)})`
    const url = `${LINKEDIN_API_BASE}/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&aggregation=TOTAL`
    metrics = Object.fromEntries(Object.keys(linkedIn).map(key => [key, null]))
    for (const [field, metric] of Object.entries(linkedIn)) {
      const body = await get(`${url}&queryType=${metric}`)
      if (!body) {
        if (result.status !== 'rate_limited' && result.status !== 'network_error') return result
        break
      }
      const rows = body.elements
      if (Array.isArray(rows) && !rows.length) continue
      const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null
      const target = row?.targetEntity
      if (row?.metricType !== metric || row.dateRange != null || !target || Object.keys(target).length !== 1
        || target[kind] !== id || (body.paging as { links?: unknown[] } | undefined)?.links?.length) {
        return { ...result, status: 'ambiguous_identity' }
      }
      metrics[field] = count(row.count)
    }
  }
  const values = Object.values(metrics)
  if (values.some(n => n !== null)) {
    result.metrics = metrics
    if (result.status === 'unavailable') result.status = values.includes(null) ? 'partial' : 'observed'
  }
  return result
}
