import { isListedAuthor, type HandleRef, type SourceKind } from '../lib/discovery/index.ts'
import { findingSourceRef } from './blocks.ts'

export const FINDINGS = "FROM stump_findings WHERE watch_id=? AND state<>'dismissed'"
const ORDER = 'ORDER BY relevance DESC,published_at DESC,id'
const BATCH = 1000

interface Author {
  source: SourceKind | 'brand24'; author: string | null; source_key: string | null
}
interface Candidate extends Author {
  id: string; backfill: number; source_ref: string | null; author_id: string | null
  relevance: number | null; published_at: number | null; position: number
}

export function visible(row: Author, blocked: HandleRef[], ref?: string | null, id?: string | null) {
  return row.source === 'brand24' || !isListedAuthor({
    source: row.source, author: row.author ?? '', source_ref: findingSourceRef(row.source, row.source_key, ref), author_id: id ?? undefined,
  }, blocked)
}

/**
 * Count the same findings we can list. With blocks, exact totals require checking author identities
 * across the watch. Read only that metadata in batches and retain IDs only for the requested ranks.
 * Without blocks, SQL can count and page the findings directly.
 */
export async function eligibleFindings(db: D1Database, watchId: string, blocked: HandleRef[], ranks?: { start: number; size: number }) {
  const ids: string[] = []
  if (!blocked.length) {
    const counts = (await db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(backfill),0) AS backfill ${FINDINGS}`)
      .bind(watchId).first<{ total: number; backfill: number }>())!
    if (ranks && ranks.start < counts.total) {
      const page = await db.prepare(`SELECT id ${FINDINGS} ${ORDER} LIMIT ? OFFSET ?`).bind(watchId, ranks.size, ranks.start).all<{ id: string }>()
      for (const row of page.results) ids.push(row.id)
    }
    return { counts, ids }
  }
  const counts = { total: 0, backfill: 0 }
  // Seek past the last row, including ties. Negate descending keys for the tuple comparison
  // and sort missing scores and dates after every valid score or timestamp, as in ORDER.
  // Watch summaries need no rank order. Extract JSON only for rows in the current batch.
  const after = ranks
    ? 'AND (coalesce(-relevance,1e99),coalesce(-published_at,1e99),id) > (coalesce(-?,1e99),coalesce(-?,1e99),?)'
    : 'AND rowid > ?'
  const order = ranks ? ORDER : 'ORDER BY position'
  let cursor: (string | number | null)[] = []
  while (true) {
    const { results } = await db.prepare(`SELECT page.*,f.backfill,f.source,f.author,f.source_key,
        json_extract(f.raw,'$.source_ref') AS source_ref,json_extract(f.raw,'$.author_id') AS author_id
      FROM (SELECT rowid AS position,id,relevance,published_at ${FINDINGS} ${cursor.length ? after : ''} ${order} LIMIT ?) page
      JOIN stump_findings f ON f.rowid=page.position
      ORDER BY page.${ranks ? 'relevance DESC,page.published_at DESC,page.id' : 'position'}`)
      .bind(watchId, ...cursor, BATCH).all<Candidate>()
    for (const row of results) {
      if (!visible(row, blocked, row.source_ref, row.author_id)) continue
      if (ranks && counts.total >= ranks.start && ids.length < ranks.size) ids.push(row.id)
      counts.total++
      counts.backfill += row.backfill
    }
    if (results.length < BATCH) return { counts, ids }
    const last = results[results.length - 1]!
    cursor = ranks ? [last.relevance, last.published_at, last.id] : [last.position]
  }
}
