import { compileTerms, isListedAuthor, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { loadProducts, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor, venueFinder } from './routes.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: string; url: string; title: string | null; text: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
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
export async function rankedFindings(db: D1Database, watch: WatchRow, now: number, limit: number, { historyOffset, focus }: { historyOffset?: number; focus?: string } = {}) {
  const blocked = blockRefs(await blockedAuthors(db))
  const listed = (finding: Finding | null) => !finding || !isListedAuthor(finding, blocked)
  const columns = 'id,watch_id,source,url,title,text,author,points,published_at,relevance,backfill,state,created_at,raw,source_key'
  const scope = "FROM stump_findings WHERE watch_id=? AND state<>'dismissed'"
  const history = `${scope} AND source='brand24'`
  const rows = (await (historyOffset === undefined
    ? db.prepare(`SELECT ${columns} ${scope} ORDER BY relevance DESC,published_at DESC,id LIMIT ?`).bind(watch.id, CANDIDATES)
    : db.prepare(`SELECT ${columns} ${history} ORDER BY published_at DESC,id LIMIT ? OFFSET ?`).bind(watch.id, limit, historyOffset)).all<Row>()).results
  let total: number
  if (historyOffset === undefined) {
    const authors = (await db.prepare(`SELECT source,author,json_extract(raw,'$.source_ref') AS source_ref,json_extract(raw,'$.author_id') AS author_id ${scope}`).bind(watch.id)
      .all<{ source: SourceKind; author: string | null; source_ref: string | null; author_id: string | null }>()).results
    total = blocked.length ? authors.filter(row => !isListedAuthor({ source: row.source, author: row.author ?? '', source_ref: row.source_ref ?? '', ...(row.author_id ? { author_id: row.author_id } : {}) } as Finding, blocked)).length : authors.length
  } else {
    total = (await db.prepare(`SELECT COUNT(*) AS total ${history}`).bind(watch.id).first<{ total: number }>())?.total ?? 0
  }
  const extra = focus && !rows.some(row => row.id === focus)
    ? await db.prepare(`SELECT ${columns} ${historyOffset === undefined ? scope : history} AND id=?`).bind(watch.id, focus).first<Row>() : null
  const products = await loadProducts(db), venues = await loadVenues(db), context = rankContext(watch, products, now), terms = compileTerms(watch.terms)
  const findVenue = venueFinder(venues)
  const score = (row: Row) => {
    const finding = row.raw ? JSON.parse(row.raw) as Finding : null
    return { row, finding, ranked: finding ? scoreFinding(finding, context) : null }
  }
  const read = rows.map(score).filter(item => listed(item.finding))
  // Each thread is listed once at its rank; a further finding in it (another comment under the same story) counts half.
  const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
  const scored = read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null })).sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0) || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  const page = scored.slice(0, limit)
  if (focus && !page.some(item => item.row.id === focus)) {
    const focused = extra ? score(extra) : scored.find(item => item.row.id === focus)
    if (focused && listed(focused.finding)) page.push(focused)
  }
  const items = []
  for (const { row, finding, ranked } of page) {
    const where = watch.sources.some(source => source.hn_story_id) ? { routes: ['dismiss'], venue: null }
      : finding ? routesFor(findVenue, finding) : { routes: [], venue: null }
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
