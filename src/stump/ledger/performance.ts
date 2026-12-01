import type { StumpEnv } from '../env.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { publicFetch } from '../net/fetch.ts'
import { hasPublicPerformance, type LedgerEntry, type PerformanceSnapshot } from './entry.ts'

const DAY = 86_400_000
const PER_TICK = 5

type DuePost = { id: string; network: 'bluesky' | 'mastodon'; network_id: string; account_id: string | null; instance: string | null; posted_at: number; day: number }
type Counts = Pick<PerformanceSnapshot, 'likes' | 'reposts' | 'replies'>
const unavailable: Counts = { likes: null, reposts: null, replies: null }
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

async function publicCounts(env: StumpEnv, post: DuePost): Promise<Counts> {
  try {
    let url: URL
    if (post.network === 'bluesky') {
      if (parseAtUri(post.network_id)?.collection !== 'app.bsky.feed.post') return unavailable
      url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts')
      url.searchParams.append('uris', post.network_id)
    } else {
      if (!post.instance || !/^\d+$/.test(post.network_id)) return unavailable
      // A Mastodon status ID is local to its API instance. The public web link can have a different host.
      url = new URL(`/api/v1/statuses/${post.network_id}`, post.instance)
    }

    const response = await publicFetch(env, fetch, { maxBytes: 256 * 1024 })(url, {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return unavailable
    }
    const body = await response.json() as {
      posts?: Array<{ uri: string; likeCount?: unknown; repostCount?: unknown; replyCount?: unknown }>
      id?: string; favourites_count?: unknown; reblogs_count?: unknown; replies_count?: unknown
    } | null
    if (post.network === 'bluesky') {
      const record = body?.posts?.find(item => item?.uri === post.network_id)
      return { likes: count(record?.likeCount), reposts: count(record?.repostCount), replies: count(record?.replyCount) }
    }
    if (body?.id !== post.network_id) return unavailable
    return { likes: count(body.favourites_count), reposts: count(body.reblogs_count), replies: count(body.replies_count) }
  } catch {
    return unavailable
  }
}

/** Take one snapshot per 24-hour window, starting on publication day. Missed windows are not backfilled. */
export async function snapshotDuePosts(env: StumpEnv, now: number): Promise<void> {
  const due = (await env.DB.prepare(`WITH candidates AS (
    SELECT l.id,l.network,l.network_id,l.account_id,a.instance,l.posted_at,1+CAST((?-l.posted_at)/? AS INTEGER) AS day
    FROM stump_ledger l LEFT JOIN stump_accounts a ON a.id=l.account_id AND a.network=l.network
    WHERE l.posted_at>? AND l.posted_at<=? AND l.route='published' AND l.state='posted'
      AND l.confirmation='network' AND l.network_id IS NOT NULL AND l.network IN ('bluesky','mastodon')
  ) SELECT c.* FROM candidates c WHERE NOT EXISTS (
    SELECT 1 FROM stump_ledger_performance p
    WHERE p.entry_id=c.id AND p.network_id=c.network_id AND p.posted_at=c.posted_at AND p.day=c.day
  ) ORDER BY c.posted_at,c.id LIMIT ?`).bind(now, DAY, now - 7 * DAY, now, PER_TICK).all<DuePost>()).results
  if (!due.length) return

  const snapshots = await Promise.all(due.map(async post => {
    const { likes, reposts, replies } = await publicCounts(env, post)
    // A correction, removal or import undo can land during the public read. Overlapping ticks keep one row per day.
    return env.DB.prepare(`INSERT INTO stump_ledger_performance(entry_id,network_id,posted_at,day,read_at,likes,reposts,replies)
      SELECT id,network_id,posted_at,?,?,?,?,? FROM stump_ledger
      WHERE id=? AND network_id=? AND posted_at=? AND account_id IS ? AND network=? AND state='posted'
      ON CONFLICT(entry_id,network_id,posted_at,day) DO NOTHING`)
      .bind(post.day, now, likes, reposts, replies, post.id, post.network_id, post.posted_at, post.account_id, post.network)
  }))
  await env.DB.batch(snapshots)
}

/** The entry has already been authorized by the ledger's existing get action. */
export async function readPerformance(db: D1Database, entry: LedgerEntry): Promise<PerformanceSnapshot[] | null> {
  if (!hasPublicPerformance(entry)) return null
  const { results } = await db.prepare(`SELECT day,read_at,likes,reposts,replies FROM stump_ledger_performance
    WHERE entry_id=? AND network_id=? AND posted_at=? ORDER BY day`)
    .bind(entry.id, entry.network_id, Date.parse(entry.posted_at)).all<Counts & { day: number; read_at: number }>()
  return results.map(row => ({ ...row, read_at: new Date(row.read_at).toISOString() }))
}
