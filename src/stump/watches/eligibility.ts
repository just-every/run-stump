import { isListedAuthor, type HandleRef, type SourceKind } from '../lib/discovery/index.ts'
import { findingSourceRef } from './blocks.ts'

export const FINDINGS = "FROM stump_findings WHERE watch_id=? AND state<>'dismissed'"
const ORDER = 'ORDER BY relevance DESC,published_at DESC,id'
const BATCH = 2000

interface Author {
  source: SourceKind | 'brand24'; author: string | null; source_key: string | null
}
interface Candidate extends Author {
  id: string; source_ref: string | null; author_id: string | null
  relevance: number | null; published_at: number | null
}

export function visible(row: Author, blocked: HandleRef[], ref?: string | null, id?: string | null) {
  return row.source === 'brand24' || !isListedAuthor({
    source: row.source, author: row.author ?? '', source_ref: findingSourceRef(row.source, row.source_key, ref), author_id: id ?? undefined,
  }, blocked)
}

type Counts = { total: number; backfill: number }
const identity = `source,author,CASE WHEN source='mastodon' THEN source_key END AS source_key,
  CASE WHEN source='mastodon' THEN json_extract(raw,'$.source_ref') END AS source_ref,
  json_extract(raw,'$.author_id') AS author_id`

/** Summaries need neither bodies nor rank. Walk the existing (watch_id,state,rowid)
 * index in bounded batches. Collapse repeated identities before returning them to
 * the Worker. Only the last key of a full batch is needed to continue. */
export async function findingCounts(db: D1Database, watches: string[], blocked: HandleRef[]) {
  const counts = new Map<string, Counts>(watches.map(id => [id, { total: 0, backfill: 0 }]))
  const selection = JSON.stringify(watches)
  const scope = "FROM stump_findings WHERE watch_id IN (SELECT value FROM json_each(?)) AND state<>'dismissed'"
  if (!blocked.length) {
    const rows = await db.prepare(`SELECT watch_id,COUNT(*) AS total,SUM(backfill) AS backfill ${scope} GROUP BY watch_id`)
      .bind(selection).all<Counts & { watch_id: string }>()
    for (const { watch_id, total, backfill } of rows.results) counts.set(watch_id, { total, backfill })
    return counts
  }
  let cursor: (string | number)[] = []
  while (true) {
    // Seek within the last watch separately so SQLite can use both state
    // and rowid even when the list contains many other watches.
    const resume = cursor.length ? `SELECT watch_id,state,rowid AS position FROM stump_findings
      WHERE watch_id=? AND state<>'dismissed' AND (state,rowid)>(?,?) UNION ALL` : ''
    const rows = await db.prepare(`WITH keys AS (
      ${resume}
      SELECT watch_id,state,rowid AS position ${scope} ${cursor.length ? 'AND watch_id>?' : ''}
      ORDER BY watch_id,state,position LIMIT ?
    ), page AS MATERIALIZED (
      SELECT f.watch_id,f.state,position,backfill,${identity}
      FROM keys CROSS JOIN stump_findings f ON f.rowid=keys.position
    )
    SELECT watch_id,NULL AS state,NULL AS position,COUNT(*) AS total,SUM(backfill) AS backfill,
      source,author,source_key,source_ref,author_id FROM page
      GROUP BY watch_id,source,author,source_key,source_ref,author_id
    UNION ALL SELECT watch_id,state,position,0,0,NULL,NULL,NULL,NULL,NULL FROM
      (SELECT watch_id,state,position FROM page ORDER BY watch_id,state,position LIMIT 1 OFFSET ?)`)
      .bind(...cursor, selection, ...cursor.slice(0, 1), BATCH, BATCH - 1).all<Author & Counts & {
        watch_id: string; state: string; position: number | null; source_ref: string | null; author_id: string | null
      }>()
    cursor = []
    for (const row of rows.results) {
      if (row.position !== null) { cursor = [row.watch_id, row.state, row.position]; continue }
      if (!visible(row, blocked, row.source_ref, row.author_id)) continue
      const count = counts.get(row.watch_id)!
      count.total += row.total
      count.backfill += row.backfill
    }
    if (!cursor.length) return counts
  }
}

/** Retain only the requested eligible ranks. Never load bodies to count skipped rows. */
export async function eligibleFindings(db: D1Database, watchId: string, blocked: HandleRef[], ranks: { start: number; size: number }) {
  const ids: string[] = []
  if (!blocked.length) {
    const total = (await db.prepare(`SELECT COUNT(*) AS total ${FINDINGS}`).bind(watchId).first<number>('total'))!
    if (ranks.start < total) {
      const page = await db.prepare(`SELECT id ${FINDINGS} ${ORDER} LIMIT ? OFFSET ?`).bind(watchId, ranks.size, ranks.start).all<{ id: string }>()
      for (const row of page.results) ids.push(row.id)
    }
    return { total, ids }
  }
  let total = 0
  // Negate descending keys for the tuple comparison. Missing scores and
  // dates follow valid values, as in ORDER. Extract JSON after the LIMIT.
  const after = 'AND (coalesce(-relevance,1e99),coalesce(-published_at,1e99),id) > (coalesce(-?,1e99),coalesce(-?,1e99),?)'
  let cursor: (string | number | null)[] = []
  while (true) {
    const { results } = await db.prepare(`SELECT page.*,${identity}
      FROM (SELECT rowid AS position,id,relevance,published_at ${FINDINGS} ${cursor.length ? after : ''} ${ORDER} LIMIT ?) page
      JOIN stump_findings f ON f.rowid=page.position
      ORDER BY page.relevance DESC,page.published_at DESC,page.id`)
      .bind(watchId, ...cursor, BATCH).all<Candidate>()
    for (const row of results) {
      if (!visible(row, blocked, row.source_ref, row.author_id)) continue
      if (total >= ranks.start && ids.length < ranks.size) ids.push(row.id)
      total++
    }
    if (results.length < BATCH) return { total, ids }
    // No more sorts once the requested windows are full.
    if (ids.length === ranks.size) return { total: (await findingCounts(db, [watchId], blocked)).get(watchId)!.total, ids }
    const last = results[results.length - 1]!
    cursor = [last.relevance, last.published_at, last.id]
  }
}
