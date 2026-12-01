import { compileTerms, isListedAuthor, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { loadProducts, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor } from './routes.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: string; url: string; title: string | null; text: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
  notes: string; source_deleted_at: number | null
}

const CANDIDATES = 500

/**
 * What a finding says where it matched: a short passage around each watch term its text holds, so a person can judge
 * it without leaving for the thread; when only its title matched, the opening of its text.
 */
export function excerptsOf(text: string, terms: CompiledTerms): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const around = matchExcerpts(terms, clean, 2, 110)
  if (around.length) return around
  // Cut at a word: "…" replaces the word the cut fell in.
  const opening = truncateGraphemes(clean, 220)
  return [opening === clean ? clean : opening.replace(/\s+\S*…$/u, '…')]
}

/**
 * A watch's findings, ranked now: from the finding as its source gave it, the watch's current terms, the
 * company's products and the clock, so freshness and mentions are true on every read and a finding's own
 * text never changes its rank by instruction (D-7, STUMP-WATCH-005.5). Routes come from the venue's rules.
 * A dismissed finding and a finding by an author on the company's block list are not listed.
 */
export async function rankedFindings(db: D1Database, watch: WatchRow, now: number, limit: number, findingId?: string) {
  const blocked = blockRefs(await blockedAuthors(db))
  const visible = `SELECT id,watch_id,source,url,title,text,author,points,published_at,relevance,backfill,state,created_at,raw,source_key,notes,source_deleted_at
    FROM stump_findings WHERE watch_id=? AND state<>'dismissed'`
  const rows = (await db.prepare(`${visible} ORDER BY relevance DESC,published_at DESC,id LIMIT ?`).bind(watch.id, CANDIDATES).all<Row>()).results
  if (findingId && !rows.some(row => row.id === findingId)) {
    const requested = await db.prepare(`${visible} AND id=?`).bind(watch.id, findingId).first<Row>()
    if (requested) rows.push(requested)
  }
  const authors = (await db.prepare("SELECT source,author,json_extract(raw,'$.source_ref') AS source_ref,json_extract(raw,'$.author_id') AS author_id FROM stump_findings WHERE watch_id=? AND state<>'dismissed'").bind(watch.id)
    .all<{ source: SourceKind; author: string | null; source_ref: string | null; author_id: string | null }>()).results
  const total = blocked.length ? authors.filter(row => !isListedAuthor({ source: row.source, author: row.author ?? '', source_ref: row.source_ref ?? '', ...(row.author_id ? { author_id: row.author_id } : {}) } as Finding, blocked)).length : authors.length
  const products = await loadProducts(db), venues = await loadVenues(db), context = rankContext(watch, products, now), terms = compileTerms(watch.terms)
  const read = rows.map(row => {
    const raw = row.raw ? JSON.parse(row.raw) as Finding : null
    const finding = row.source_deleted_at === null ? raw : null
    return { row, raw, finding, ranked: finding ? scoreFinding(finding, context) : null }
  }).filter(({ row, raw }) => !raw || !isListedAuthor({ ...raw, source: row.source as SourceKind, author: row.author ?? '' }, blocked))
  // Each thread is listed once at its rank; a further finding in it (another comment under the same story) counts half.
  const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
  const scored = read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null })).sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0) || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  const items = []
  // A direct link can still open a retained finding after it falls out of the ranked list.
  for (const { row, raw, finding, ranked } of scored.filter(({ row }, index) => index < limit || row.id === findingId)) {
    const where = finding ? routesFor(venues, finding) : { routes: row.source_deleted_at === null ? [] : ['dismiss'], venue: null }
    const details = ranked?.reasons ?? []
    items.push({
      id: row.id, watch_id: row.watch_id, source: row.source, source_ref: raw?.source_ref ?? null, kind: finding?.kind ?? null, url: row.url, title: row.title ?? '', text: row.text ?? '', author: row.author ?? '', points: row.points,
      notes: row.notes, source_deleted_at: row.source_deleted_at === null ? null : new Date(row.source_deleted_at).toISOString(),
      published_at: row.published_at === null ? null : new Date(row.published_at).toISOString(),
      relevance: ranked?.relevance ?? row.relevance ?? 0,
      reasons: details.filter(reason => reason.points > 0).map(reason => reason.label),
      reason_details: details.map(reason => ({ factor: reason.factor, label: reason.label, points: reason.points, max: reason.max })),
      answerable: ranked?.answerable_question ?? false,
      // A passing mention: its terms are only deep in a thread about something else.
      passing: ranked?.passing ?? false,
      excerpts: excerptsOf(row.text ?? '', terms),
      routes: where.routes, venue: where.venue,
      backfill: row.backfill === 1,
      mentions: finding ? mentionsOf(finding, products) : [],
      transcript_url: finding?.transcript_url ?? null, transcript_match: finding?.transcript_match ?? null, thread_url: finding?.thread_url ?? null,
      counts: finding?.counts ?? {},
      found_at: new Date(row.created_at).toISOString(),
    })
  }
  return { items, total }
}
