import type { ActionContext } from '../actions/types.ts'
import { contentOf } from '../links/content.ts'
import { publishedLinks } from '../links/evidence.ts'
import { readRules } from '../links/rules.ts'
import { vaneVisitReader } from '../stack/vane-stats.ts'
import { confirmed, handedOff, originalPublication, type LedgerEntry } from './entry.ts'

// A member can supply or amend the posted text after recording the link.
// Only the poster's words or a network read-back establish the current text.
// A prepared draft, legacy copy or campaign correction cannot do that.
const handoffReceipts = `SELECT l.rowid AS n, l.id, substr(replace(h.id, '-', ''), 1, 8) AS assigned,
    (SELECT v.rowid FROM stump_ledger_versions v WHERE v.entry_id=l.id AND v.text=l.text
      AND v.fields->>'$.handoff_text.source' IN ('person','network') ORDER BY v.at DESC,v.rowid DESC LIMIT 1) AS text_version
  FROM stump_ledger l JOIN stump_handoffs h ON h.id=l.handoff_id WHERE ${handedOff} AND h.answer_review_id IS NULL`

/** Parse receipts without stored link references in batches. Bind hand-off
 * links to the exact version read, in case the poster corrects it mid-read. */
export async function linkBindings(ctx: ActionContext) {
  const domains = (await readRules(ctx.db))?.own_domains ?? []
  const refs: [number, string, number | null][] = [], destinations: [number, string][] = []
  const batch = 1000
  let cursor = 0
  for (;;) {
    const { results } = await ctx.db.prepare(`SELECT n, original, NULL AS text_version
      FROM (${originalPublication} AND l.link_refs IS NULL AND l.rowid>?)
      UNION ALL
      SELECT h.n, v.text, h.text_version FROM (${handoffReceipts} AND l.rowid>?) h
      JOIN stump_ledger_versions v ON v.rowid=h.text_version ORDER BY n LIMIT ?`)
      .bind(cursor, cursor, batch).all<{ n: number; original: string | null; text_version: number | null }>()
    for (const row of results) {
      for (const ref of publishedLinks(row.original ?? '', ctx.env.AUTH_ORIGIN, domains)) refs.push([row.n, ref, row.text_version])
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
 * A recorded hand-off's label stays known even if only another post uses
 * it. Without posted text, check just the prepared label. A possible short
 * code can contribute clicks on that label, but cannot prove that the
 * member posted any of its other destinations. Reviewed answers have no label. */
export const evidence = `handoffs AS MATERIALIZED (${handoffReceipts}), posts AS (
  SELECT l.rowid AS n, l.id, l.link_refs, COALESCE(i.utm_content, NULLIF(lower(trim(l.item_id, '-')), '')) AS assigned, NULL AS text_version
  FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id WHERE ${confirmed}
  UNION ALL
  SELECT n, id, NULL, assigned, text_version FROM handoffs
), recorded_refs(id, ref) AS MATERIALIZED (
  SELECT p.id, j.value FROM posts p, json_each(p.link_refs) j
  UNION ALL
  SELECT p.id, j.value->>1 FROM json_each(?) j JOIN posts p ON p.n=j.value->>0 AND p.text_version IS j.value->>2
), refs(id, ref) AS (
  SELECT id, ref FROM recorded_refs
  UNION ALL
  SELECT id, assigned FROM handoffs WHERE text_version IS NULL
  UNION
  SELECT h.id, '/s/' || v.code FROM stump_short_link_versions v LEFT JOIN old_destinations old ON old.n=v.rowid
  JOIN handoffs h ON h.text_version IS NULL AND h.assigned=COALESCE(v.utm_content, old.content)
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
  SELECT r.id, v.content FROM recorded_refs r JOIN revisions v ON v.code=substr(r.ref,4) WHERE r.ref LIKE '/s/%'
), owners AS (
  SELECT id, content, COUNT(*) OVER (PARTITION BY content) AS uses FROM observed
  WHERE content IN (SELECT p.assigned FROM posts p JOIN observed o ON o.id=p.id AND o.content=p.assigned
    UNION SELECT assigned FROM handoffs)
), redirects AS (
  SELECT content, SUM(clicks) AS clicks, SUM(preview_hits) AS preview_hits, MAX(incomplete) AS partial_clicks
  FROM revisions WHERE code IN (SELECT substr(ref,4) FROM recorded_refs WHERE ref LIKE '/s/%')
    OR content IN (SELECT assigned FROM handoffs WHERE text_version IS NULL)
  GROUP BY content
)`

export interface TrafficRow {
  text_version: number | null
  content: string | null; clicks: number | null; preview_hits: number | null; partial_clicks: number | null
}

export function counts(row: TrafficRow) {
  return { clicks: row.clicks, preview_hits: row.preview_hits, partial_clicks: !!row.partial_clicks }
}

/** Without posted text a zero cannot distinguish a plain link from a quiet one. */
export function provenTraffic<T extends { visits: number | null; signups: number | null; status: string; message: string | null }>(answer: T): T {
  if (answer.visits !== 0) return answer
  return { ...answer, visits: null, signups: null, status: 'unconfirmed',
    message: 'Vane has no visit with this hand-off\'s tag. Stump has not read the posted link, so this can mean no visits or a link posted without the tag. Open the post and check its link.' }
}

export async function postTraffic(ctx: ActionContext, entry: LedgerEntry) {
  const handoff = entry.route === 'handed_off'
  if (!handoff && (entry.route !== 'published' || entry.confirmation !== 'network' || !entry.posted_at)) return null
  const { results } = await ctx.db.prepare(`WITH ${evidence}
    SELECT content, text_version, uses, clicks, preview_hits, partial_clicks
    FROM owners LEFT JOIN handoffs USING(id) LEFT JOIN redirects USING(content)
    WHERE id=?`).bind(...await linkBindings(ctx), entry.id).all<TrafficRow & { uses: number }>()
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
  const preparedOnly = handoff && row.text_version === null
  return { shared, utm_content: row.content, ...counts(row), ...preparedOnly ? provenTraffic(answer) : answer }
}
