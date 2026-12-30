// Past posts in order of a result (STUMP-LEDGER-003). A post's results may come
// from the tool it was imported from, Stump's first-week reads or its collected
// X and LinkedIn snapshots. The newest reading that holds the number is used.
// A post nobody measured is counted apart, never ranked as zero.
import type { ActionContext, Args } from '../actions/types.ts'
import { xPostId } from '../lib/imports/hootsuite.ts'
import { EDITORS } from '../people/roles.ts'
import type { LedgerEntry } from './entry.ts'
import { MAX_PAGE, pageOf, select, WHEN } from './query.ts'

/** Each result, with the names its sources record it under, the nearest first. */
export const METRICS = {
  impressions: ['impressions'], reach: ['reach'], engagements: ['engagements'],
  engagement_rate: ['engagement_rate', 'engagementRate', 'engagement_rate_per_impression'],
  reactions: ['reactions', 'likes', 'favorites'], comments: ['comments', 'replies'], reposts: ['reposts', 'retweets', 'reshares', 'shares'],
  quotes: ['quotes'], saves: ['saves', 'bookmarks'], link_clicks: ['link_clicks', 'clicks'], video_views: ['video_views'],
} as const satisfies Record<string, readonly string[]>
export type Metric = keyof typeof METRICS

interface Ranked { id: string; value: number; recorded_as: string; source: string; read_at: number | null }
export interface RankedEntry extends LedgerEntry {
  /** The number it is ranked on: the name its source gives it, who read it ('stump' or the imported tool) and when. from_earlier_report: the tool's latest report left it out. */
  ranked: { metric: Metric; value: number; recorded_as: string; source: string; read_at: string | null; from_earlier_report?: true }
}

/** Collected X and LinkedIn snapshots are for whom stump.engagement.read shows them: owners, admins and editors, and an agent with its scope. */
const readsCollected = (ctx: ActionContext) => EDITORS.includes(ctx.person.role) && (!ctx.agent || !!ctx.scopes?.includes('stump:engagement'))

/** One page of the matching posts that have the result, highest first, with how many were ranked and how many have no such number. */
export async function rankedPage(args: Args, ctx: ActionContext) {
  const metric = args.rank_by as Metric, selection = select(args, ctx), collected = readsCollected(ctx)
  // The first correction saves the imported address. Until then the entry itself holds it.
  const posts = `WITH posts AS (SELECT id,network,network_id,url,posted_at,${WHEN} AS at,results,id||':'||updated_at AS revision,
    CASE WHEN results IS NOT NULL THEN (SELECT v.fields FROM stump_ledger_versions v
      WHERE v.entry_id=stump_ledger.id AND v.kind='snapshot' ORDER BY v.at,v.rowid LIMIT 1) END AS original
    FROM stump_ledger ${selection.where})`
  // Hootsuite supplies an i/web link when its file has no URL. Use the importer's
  // own parser for changed X links. Bind each match to the revision checked here.
  const changed = await ctx.db.prepare(`${posts}
    SELECT revision,network_id,url,original->>'$.url' AS previous FROM posts
    WHERE network='x' AND original->>'$.network_id'=network_id AND original->>'$.url'<>url`)
    .bind(...selection.args).all<{ revision: string; network_id: string; url: string; previous: string }>()
  const aliases = changed.results.filter(row => xPostId(row.previous) === row.network_id && xPostId(row.url) === row.network_id)
  const picked = `${posts},
    readings AS (
      SELECT id,at,results->'$.values' AS metrics,results->>'$.source' AS source,results->>'$.read_at' AS read_at FROM posts
      -- IS compares missing IDs and URLs too, since a report can omit either.
      WHERE results IS NOT NULL AND (original IS NULL OR
        (original->>'$.network_id' IS network_id AND (original->>'$.url' IS url OR revision IN (SELECT value FROM json_each(?)))))
      ${collected ? "UNION ALL SELECT p.id,p.at,e.metrics,'stump',e.read_at FROM posts p JOIN stump_post_engagement e ON e.entry_id=p.id AND e.network_id=p.network_id AND e.posted_at=p.posted_at WHERE e.metrics IS NOT NULL" : ''}
      UNION ALL SELECT p.id,p.at,json_object('likes',f.likes,'reposts',f.reposts,'replies',f.replies),'stump',f.read_at
        FROM posts p JOIN stump_ledger_performance f ON f.entry_id=p.id AND f.network_id=p.network_id AND f.posted_at=p.posted_at),
    picked AS (SELECT * FROM (SELECT r.id,r.at,m.value,m.key AS recorded_as,r.source,r.read_at,
        ROW_NUMBER() OVER (PARTITION BY r.id ORDER BY r.read_at IS NULL,r.read_at DESC,n.key) AS choice
      FROM readings r JOIN json_each(r.metrics) m JOIN json_each(?) n ON n.value=m.key
      -- Buffer writes 0 where the network reported nothing, so its 0 is unknown.
      WHERE m.type IN ('integer','real') AND NOT (r.source='buffer' AND m.value=0)) WHERE choice=1)`
  const values = [...selection.args, JSON.stringify(aliases.map(row => row.revision)), JSON.stringify(METRICS[metric])]
  const limit = typeof args.limit === 'number' ? args.limit : MAX_PAGE, offset = typeof args.offset === 'number' ? args.offset : 0
  const [rows, counts] = await ctx.db.batch([
    ctx.db.prepare(`${picked} SELECT id,value,recorded_as,source,read_at FROM picked ORDER BY value DESC,at DESC,id LIMIT ? OFFSET ?`).bind(...values, limit, offset),
    ctx.db.prepare(`${picked} SELECT (SELECT COUNT(*) FROM picked) AS ranked,(SELECT COUNT(*) FROM posts) AS matching`).bind(...values),
  ])
  const order = rows!.results as Ranked[], { ranked, matching } = counts!.results[0] as { ranked: number; matching: number }
  const entries = new Map((await pageOf(ctx, { where: 'WHERE id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(order.map(row => row.id))] }, order.length, 0)).map(entry => [entry.id, entry]))
  const items = order.flatMap(({ id, value, recorded_as, source, read_at }): RankedEntry[] => {
    const entry = entries.get(id)
    const kept = source === entry?.results?.source && entry.results.from_earlier_report?.includes(recorded_as)
    return entry ? [{ ...entry, ranked: { metric, value, recorded_as, source, read_at: read_at === null ? null : new Date(read_at).toISOString(), ...(kept ? { from_earlier_report: true } : {}) } }] : []
  })
  return { items, total: ranked, unmeasured: matching - ranked, rank_by: metric,
    ...(collected ? {} : { left_out: 'Results collected with stump.engagement.read are not counted here: they need an owner, admin or editor, and for an agent the scope stump:engagement. A post in unmeasured may have one.' }) }
}
