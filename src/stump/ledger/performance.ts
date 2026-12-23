import type { StumpEnv } from '../env.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { rateLimitRetryAt } from '../lib/discovery/http.ts'
import { publicFetch } from '../net/fetch.ts'
import { hasPublicPerformance, type LedgerEntry, type PerformanceSnapshot } from './entry.ts'
import { metaCounts } from './meta-performance.ts'

const DAY = 86_400_000
const RETRY_DELAY = 15 * 60_000
const PER_TICK = 5

type DuePost = { id: string; network: 'bluesky' | 'mastodon' | 'facebook' | 'instagram'; network_id: string; url: string | null; account_id: string | null; instance: string | null; posted_at: number; answer: number; day: number }
type Counts = Pick<PerformanceSnapshot, 'likes' | 'reposts' | 'replies'>
type Reading = Counts & { retry_at: number | null }
const unavailable: Reading = { likes: null, reposts: null, replies: null, retry_at: null }
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

async function publicCounts(env: StumpEnv, post: DuePost, now: number): Promise<Reading> {
  const retry = { ...unavailable, retry_at: now + RETRY_DELAY }
  // How long to wait is the network's own word; past the day this count belongs to, it says nothing more.
  const later = (at: number | null | undefined) => ({ ...retry, retry_at: Math.min(Math.max(retry.retry_at, at ?? 0), now + DAY) })
  if (post.network === 'facebook' || post.network === 'instagram') {
    // One post's trouble never keeps the other posts' counts from being written.
    const read = await metaCounts(env, { ...post, network: post.network }, now).catch(() => null)
    if (read?.ok) return { ...read.value, retry_at: null }
    // Access that ended is looked at again, so a reconnect the same day still brings that day's count. So is a limit or a moment's trouble.
    // A post that is gone stays unknown for the day.
    if (!read) return retry
    return ['rate_limited', 'server_error', 'network_error', 'auth_expired', 'auth_revoked'].includes(read.error.kind) ? later(read.error.retryAt) : unavailable
  }
  let url: URL
  if (post.network === 'bluesky') {
    if (parseAtUri(post.network_id)?.collection !== 'app.bsky.feed.post') return unavailable
    url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts')
    url.searchParams.append('uris', post.network_id)
  } else {
    if (!post.instance || !post.url || !/^\d+$/.test(post.network_id)) return unavailable
    // A Mastodon status ID is local to its API instance. The public web link can have a different host.
    try { url = new URL(`/api/v1/statuses/${post.network_id}`, post.instance) } catch { return unavailable }
  }
  try {
    const response = await publicFetch(env, fetch, { maxBytes: 256 * 1024 })(url, {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        return later(rateLimitRetryAt(response.headers, now))
      }
      return unavailable
    }
    const body = await response.json() as {
      posts?: Array<{ uri: string; likeCount?: unknown; repostCount?: unknown; replyCount?: unknown }>
      id?: string; url?: string; uri?: string; favourites_count?: unknown; reblogs_count?: unknown; replies_count?: unknown
    } | null
    if (post.network === 'bluesky') {
      const record = body?.posts?.find(item => item?.uri === post.network_id)
      // AppView indexing can lag behind the publisher's read-back from the PDS.
      if (!record) return retry
      return { likes: count(record.likeCount), reposts: count(record.repostCount), replies: count(record.replyCount), retry_at: null }
    }
    if (body?.id !== post.network_id || (body.url !== post.url && body.uri !== post.url)) return unavailable
    return { likes: count(body.favourites_count), reposts: count(body.reblogs_count), replies: count(body.replies_count), retry_at: null }
  } catch {
    return retry
  }
}

/** Keep one snapshot per 24-hour window. Retry temporary failures while that window is open. */
export async function snapshotDuePosts(env: StumpEnv, now: number): Promise<void> {
  const due = (await env.DB.prepare(`WITH candidates AS (
    SELECT l.id,l.network,l.network_id,l.url,l.account_id,a.instance,l.posted_at,EXISTS(SELECT 1 FROM stump_items i WHERE i.id=l.item_id AND i.format='reply') AS answer,
      1+CAST((?-l.posted_at)/? AS INTEGER) AS day
    FROM stump_ledger l LEFT JOIN stump_accounts a ON a.id=l.account_id AND a.network=l.network
    WHERE l.posted_at>? AND l.posted_at<=? AND l.route='published' AND l.state='posted'
      AND l.confirmation='network' AND l.network_id IS NOT NULL AND l.network IN ('bluesky','mastodon','facebook','instagram')
  ) SELECT c.* FROM candidates c LEFT JOIN stump_ledger_performance p
    ON p.entry_id=c.id AND p.network_id=c.network_id AND p.posted_at=c.posted_at AND p.day=c.day
  WHERE p.entry_id IS NULL OR p.retry_at<=?
  ORDER BY p.entry_id IS NOT NULL,c.posted_at,c.id LIMIT ?`).bind(now, DAY, now - 7 * DAY, now, now, PER_TICK).all<DuePost>()).results
  if (!due.length) return

  const snapshots = await Promise.all(due.map(async post => {
    const { likes, reposts, replies, retry_at } = await publicCounts(env, post, now)
    // A correction, removal or import undo can land during the public read. Overlapping ticks keep one row per day.
    return env.DB.prepare(`INSERT INTO stump_ledger_performance(entry_id,network_id,posted_at,day,read_at,likes,reposts,replies,retry_at)
      SELECT id,network_id,posted_at,?,?,?,?,?,? FROM stump_ledger
      WHERE id=? AND network_id=? AND posted_at=? AND account_id IS ? AND network=? AND url IS ?
        AND route='published' AND confirmation='network' AND state='posted'
      ON CONFLICT(entry_id,network_id,posted_at,day) DO UPDATE SET
        read_at=excluded.read_at,likes=excluded.likes,reposts=excluded.reposts,replies=excluded.replies,retry_at=excluded.retry_at
      WHERE stump_ledger_performance.retry_at<=excluded.read_at`)
      .bind(post.day, now, likes, reposts, replies, retry_at, post.id, post.network_id, post.posted_at, post.account_id, post.network, post.url)
  }))
  await env.DB.batch(snapshots)
}

/** Why the newest reading of a Facebook or Instagram post has no figure at all; null when it has one. */
export async function missingCounts(db: D1Database, entry: LedgerEntry, performance: PerformanceSnapshot[] | null): Promise<string | null> {
  const last = performance?.at(-1)
  if (!last || last.likes !== null || last.reposts !== null || last.replies !== null || entry.network !== 'facebook' && entry.network !== 'instagram') return null
  const account = await db.prepare('SELECT state,connected_at FROM stump_accounts WHERE id=?').bind(entry.account_id).first<{ state: string; connected_at: number | null }>()
  if (account?.state !== 'connected' || (account.connected_at ?? 0) > Date.parse(last.read_at)) return 'The newest reading has no figures because Stump had no access to the account then. Its owner reconnects it; the counts of days that have passed stay unknown.'
  return 'Meta gave no figures at the newest reading. The post may have been removed, or this access may no longer see it. Open its address to find out.'
}

/** The entry has already been authorized by the ledger's existing get action. */
export async function readPerformance(db: D1Database, entry: LedgerEntry): Promise<PerformanceSnapshot[] | null> {
  if (!hasPublicPerformance(entry)) return null
  const { results } = await db.prepare(`SELECT day,read_at,likes,reposts,replies FROM stump_ledger_performance
    WHERE entry_id=? AND network_id=? AND posted_at=? ORDER BY day`)
    .bind(entry.id, entry.network_id, Date.parse(entry.posted_at)).all<Counts & { day: number; read_at: number }>()
  return results.map(row => ({ ...row, read_at: new Date(row.read_at).toISOString() }))
}
