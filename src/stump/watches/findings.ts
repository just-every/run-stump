import { compileTerms, isListedAuthor, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { blockedAuthors, blockRefs, findingSourceRef } from './blocks.ts'
import { loadProducts, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor } from './routes.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: SourceKind; url: string; title: string | null; text: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
}

const CANDIDATES = 500
const FIELDS = 'id,watch_id,source,url,title,text,author,points,published_at,relevance,backfill,state,created_at,raw,source_key'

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
export async function rankedFindings(db: D1Database, watch: WatchRow, now: number, limit: number, focus?: string) {
  const blocked = blockRefs(await blockedAuthors(db))
  const visible = (row: Pick<Row, 'source' | 'author' | 'source_key'>, sourceRef?: string | null, authorId?: string | null) =>
    !isListedAuthor({ source: row.source, author: row.author ?? '', source_ref: findingSourceRef(row.source, row.source_key, sourceRef), author_id: authorId ?? undefined }, blocked)
  const rows = (await db.prepare(`SELECT ${FIELDS} FROM stump_findings WHERE watch_id=? AND state<>'dismissed' ORDER BY relevance DESC,published_at DESC,id LIMIT ?`).bind(watch.id, CANDIDATES).all<Row>()).results
  if (focus && !rows.some(row => row.id === focus)) {
    const linked = await db.prepare(`SELECT ${FIELDS} FROM stump_findings WHERE watch_id=? AND id=? AND state<>'dismissed'`).bind(watch.id, focus).first<Row>()
    if (linked) rows.push(linked)
  }
  const authors = (await db.prepare("SELECT source,author,source_key,json_extract(raw,'$.source_ref') AS source_ref,json_extract(raw,'$.author_id') AS author_id FROM stump_findings WHERE watch_id=? AND state<>'dismissed'").bind(watch.id)
    .all<Pick<Row, 'source' | 'author' | 'source_key'> & { source_ref: string | null; author_id: string | null }>()).results
  const total = blocked.length ? authors.filter(row => visible(row, row.source_ref, row.author_id)).length : authors.length
  const products = await loadProducts(db), venues = await loadVenues(db), context = rankContext(watch, products, now), terms = compileTerms(watch.terms)
  const read = rows.map(row => {
    const finding = row.raw ? JSON.parse(row.raw) as Finding : null
    return { row, finding, ranked: finding ? scoreFinding(finding, context) : null }
  }).filter(({ row, finding }) => visible(row, finding?.source_ref, finding?.author_id))
  // Each thread is listed once at its rank; a further finding in it (another comment under the same story) counts half.
  const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
  const scored = read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null })).sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0) || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  const selected = scored.slice(0, limit)
  if (focus && !selected.some(item => item.row.id === focus)) {
    const linked = scored.find(item => item.row.id === focus)
    if (linked) selected.splice(limit - 1, 1, linked)
  }
  const items = []
  for (const { row, finding, ranked } of selected) {
    const where = finding ? routesFor(venues, finding) : { routes: [], venue: null }
    const details = ranked?.reasons ?? []
    items.push({
      id: row.id, watch_id: row.watch_id, source: row.source, source_ref: finding?.source_ref ?? null, kind: finding?.kind ?? null, url: row.url, title: row.title ?? '', text: row.text ?? '', author: row.author ?? '', points: row.points,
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
