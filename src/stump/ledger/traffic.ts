import type { ActionContext } from '../actions/types.ts'
import { contentOf } from '../links/content.ts'
import { publishedLinks } from '../links/evidence.ts'
import { readRules } from '../links/rules.ts'
import { vaneVisitReader } from '../stack/vane-stats.ts'
import { confirmed, handedOff, originalPublication, type LedgerEntry } from './entry.ts'

/** Old rows predate link capture. Parse only those rows, in batches, without
 * writing on a read or using corrected text as proof of publication. */
export async function legacyLinks(ctx: ActionContext) {
  const domains = (await readRules(ctx.db))?.own_domains ?? []
  const refs: [number, string][] = [], destinations: [number, string][] = []
  const batch = 1000
  let cursor = 0
  for (;;) {
    const { results } = await ctx.db.prepare(`${originalPublication}
      AND l.link_refs IS NULL AND l.rowid>? ORDER BY l.rowid LIMIT ?`)
      .bind(cursor, batch).all<{ n: number; original: string | null }>()
    for (const row of results) {
      for (const ref of publishedLinks(row.original ?? '', ctx.env.AUTH_ORIGIN, domains)) refs.push([row.n, ref])
    }
    if (results.length < batch) break
    cursor = results.at(-1)!.n
  }
  cursor = 0
  for (;;) {
    const { results } = await ctx.db.prepare(`SELECT rowid AS n,destination FROM stump_short_link_versions
      WHERE utm_content IS NULL AND rowid>? ORDER BY rowid LIMIT ?`).bind(cursor, batch).all<{ n: number; destination: string }>()
    for (const row of results) {
      const url = URL.parse(row.destination)
      if (url) destinations.push([row.n, contentOf(url)])
    }
    if (results.length < batch) break
    cursor = results.at(-1)!.n
  }
  return [JSON.stringify(refs), JSON.stringify(destinations)]
}

/** Resolve every published code against its entire revision history. Only a
 * known creative label can cause a Stats read. An item's assigned label alone
 * never makes it a source. Count a revision once, even for repeated codes.
 * A hand-off is the exception: Stump prepares its label but never reads the
 * link a member posted, so its label counts as prepared and provenTraffic
 * keeps a zero unknown. A reviewed answer goes out as written, without one. */
export const evidence = `network_posts AS (
  SELECT l.rowid AS n, l.id, l.link_refs, COALESCE(i.utm_content, NULLIF(lower(trim(l.item_id, '-')), '')) AS assigned
  FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id WHERE ${confirmed}
), handoffs AS (
  SELECT l.id, substr(replace(h.id, '-', ''), 1, 8) AS assigned
  FROM stump_ledger l JOIN stump_handoffs h ON h.id=l.handoff_id WHERE ${handedOff} AND h.answer_review_id IS NULL
), refs(id, ref) AS (
  SELECT p.id, j.value FROM network_posts p, json_each(p.link_refs) j
  UNION ALL
  SELECT p.id, j.value->>1 FROM json_each(?) j JOIN network_posts p ON p.n=j.value->>0
  UNION ALL
  SELECT id, assigned FROM handoffs
  UNION
  SELECT h.id, '/s/' || v.code FROM stump_short_link_versions v LEFT JOIN old_destinations old ON old.n=v.rowid
  JOIN handoffs h ON h.assigned=COALESCE(v.utm_content, old.content)
), old_destinations AS MATERIALIZED (
  SELECT value->>0 AS n, value->>1 AS content FROM json_each(?)
), revisions AS (
  SELECT v.code, COALESCE(v.utm_content, old.content) AS content, v.clicks, v.preview_hits,
    (l.clicks != SUM(v.clicks) OVER (PARTITION BY v.code)
     OR l.preview_hits != SUM(v.preview_hits) OVER (PARTITION BY v.code)) AS incomplete
  FROM stump_short_link_versions v JOIN stump_short_links l USING(code)
  LEFT JOIN old_destinations old ON old.n=v.rowid
  WHERE v.code IN (SELECT substr(ref,4) FROM refs WHERE ref LIKE '/s/%')
), observed(id, content) AS (
  SELECT id, ref FROM refs WHERE ref NOT LIKE '/s/%'
  UNION
  SELECT r.id, v.content FROM refs r JOIN revisions v ON v.code=substr(r.ref,4) WHERE r.ref LIKE '/s/%'
), owners AS (
  SELECT id, content, COUNT(*) OVER (PARTITION BY content) AS uses FROM observed
  WHERE content IN (SELECT p.assigned FROM network_posts p JOIN observed o ON o.id=p.id AND o.content=p.assigned
    UNION SELECT assigned FROM handoffs)
), redirects AS (
  SELECT content, SUM(clicks) AS clicks, SUM(preview_hits) AS preview_hits, MAX(incomplete) AS partial_clicks
  FROM revisions GROUP BY content
)`

export interface TrafficRow {
  content: string | null; clicks: number | null; preview_hits: number | null; partial_clicks: number | null
}

export function counts(row: TrafficRow) {
  return { clicks: row.clicks, preview_hits: row.preview_hits, partial_clicks: !!row.partial_clicks }
}

/** A visit proves that a hand-off's prepared tag went out. No visit proves nothing: the member may have posted a plain link. */
export function provenTraffic<T extends { visits: number | null; signups: number | null; status: string; message: string | null }>(answer: T): T {
  if (answer.visits !== 0) return answer
  return { ...answer, visits: null, signups: null, status: 'unconfirmed',
    message: 'Vane has no visit with this hand-off\'s tag. Stump has not read the posted link, so this can mean no visits or a link posted without the tag. Open the post and check its link.' }
}

export async function postTraffic(ctx: ActionContext, entry: LedgerEntry) {
  const handoff = entry.route === 'handed_off'
  if (!handoff && (entry.route !== 'published' || entry.confirmation !== 'network' || !entry.posted_at)) return null
  const { results } = await ctx.db.prepare(`WITH ${evidence}
    SELECT content, uses, clicks, preview_hits, partial_clicks FROM owners LEFT JOIN redirects USING(content)
    WHERE id=?`).bind(...await legacyLinks(ctx), entry.id).all<TrafficRow & { uses: number }>()
  const [row] = results
  if (!row?.content) return null
  const shared = results.some(source => source.uses > 1)
  if (shared || results.length > 1) {
    return { shared, utm_content: results.length === 1 ? row.content : null, status: 'ambiguous',
      clicks: null, preview_hits: null, partial_clicks: false, visits: null, signups: null, revenue: null, window: null,
      message: 'Cannot isolate traffic for this post. Check the campaign report by tag.' }
  }
  const vaneVisits = await vaneVisitReader(ctx.env)
  const answer = await vaneVisits(row.content)
  return { shared, utm_content: row.content, ...counts(row), ...handoff ? provenTraffic(answer) : answer }
}
