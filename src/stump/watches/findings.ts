import { compileTerms, isListedAuthor, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { blockedAuthors, blockRefs, findingSourceRef } from './blocks.ts'
import { loadProducts, loadVenueFit, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor, venueFinder } from './routes.ts'
import { readFeedback } from './feedback.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: SourceKind | 'brand24'; url: string; title: string | null; text: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
}

const CANDIDATES = 500
const FIELDS = 'id,watch_id,source,url,title,text,author,points,published_at,relevance,backfill,state,created_at,raw,source_key'

// Only a post address belonging to the recorded author can identify an inbox
// interaction. A search hit alone never establishes engagement.
function blueskyNetworkId(finding: Finding | null) {
  if (!finding?.source_id?.startsWith('bsky:at://did:')) return null
  const uri = finding.source_id.slice('bsky:'.length)
  const at = parseAtUri(uri)
  return at && at.collection === 'app.bsky.feed.post' && at.repo === finding.author_id ? uri : null
}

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
export async function rankedFindings(db: D1Database, watch: WatchRow, now: number, limit: number, personId: string, { historyOffset, focus, useFeedback = true }: { historyOffset?: number; focus?: string; useFeedback?: boolean } = {}) {
  const blocked = blockRefs(await blockedAuthors(db))
  const visible = (row: Pick<Row, 'source' | 'author' | 'source_key'>, sourceRef?: string | null, authorId?: string | null) =>
    row.source === 'brand24' || !isListedAuthor({ source: row.source, author: row.author ?? '', source_ref: findingSourceRef(row.source, row.source_key, sourceRef), author_id: authorId ?? undefined }, blocked)
  const scope = "FROM stump_findings WHERE watch_id=? AND state<>'dismissed'"
  const history = `${scope} AND source='brand24'`
  const rows = (await (historyOffset === undefined
    ? db.prepare(`SELECT ${FIELDS} ${scope} ORDER BY relevance DESC,published_at DESC,id LIMIT ?`).bind(watch.id, CANDIDATES)
    : db.prepare(`SELECT ${FIELDS} ${history} ORDER BY published_at DESC,id LIMIT ? OFFSET ?`).bind(watch.id, limit, historyOffset)).all<Row>()).results
  let total: number
  if (historyOffset === undefined) {
    const authors = (await db.prepare(`SELECT source,author,source_key,json_extract(raw,'$.source_ref') AS source_ref,json_extract(raw,'$.author_id') AS author_id ${scope}`).bind(watch.id)
      .all<{ source: Row['source']; author: string | null; source_key: string | null; source_ref: string | null; author_id: string | null }>()).results
    total = blocked.length ? authors.filter(row => visible(row, row.source_ref, row.author_id)).length : authors.length
  } else {
    total = (await db.prepare(`SELECT COUNT(*) AS total ${history}`).bind(watch.id).first<{ total: number }>())?.total ?? 0
  }
  const extra = focus && !rows.some(row => row.id === focus)
    ? await db.prepare(`SELECT ${FIELDS} ${historyOffset === undefined ? scope : history} AND id=?`).bind(watch.id, focus).first<Row>() : null
  const [products, venues, feedback] = await Promise.all([loadProducts(db), loadVenues(db), readFeedback(db, watch.id, personId, useFeedback)])
  const venueFit = await loadVenueFit(db, watch.product_ids, venues)
  const context = { ...rankContext(watch, products, now), venue_fit: venueFit, model: feedback.model }, terms = compileTerms(watch.terms)
  const findVenue = venueFinder(venues)
  const score = (row: Row) => {
    const finding = row.raw ? JSON.parse(row.raw) as Finding : null
    return { row, finding, ranked: finding ? scoreFinding(finding, context) : null }
  }
  const read = rows.map(score).filter(({ row, finding }) => visible(row, finding?.source_ref, finding?.author_id))
  // Each thread is listed once at its rank; a further finding in it (another comment under the same story) counts half.
  const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
  const scored = read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null })).sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0) || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  const page = scored.slice(0, limit)
  if (focus && !page.some(item => item.row.id === focus)) {
    const focused = extra ? score(extra) : scored.find(item => item.row.id === focus)
    if (focused && visible(focused.row, focused.finding?.source_ref, focused.finding?.author_id)) page.push(focused)
  }
  const items = []
  for (const { row, finding, ranked } of page) {
    const where = finding ? routesFor(findVenue, finding) : { routes: [], venue: null, refusal: null }
    const showHn = watch.sources.some(source => source.hn_story_id)
    const details = ranked?.reasons ?? []
    items.push({
      id: row.id, watch_id: row.watch_id, source: row.source, source_ref: finding?.source_ref ?? null, kind: finding?.kind ?? null, url: row.url, title: row.title ?? '', text: row.text ?? '', author: row.author ?? '', points: row.points,
      ...(row.source === 'bluesky' ? { network_id: blueskyNetworkId(finding) } : {}),
      published_at: row.published_at === null ? null : new Date(row.published_at).toISOString(),
      relevance: ranked?.relevance ?? row.relevance ?? 0,
      reasons: details.filter(reason => reason.points > 0 || reason.factor === 'marks').map(reason => reason.label),
      reason_details: details.map(reason => ({ factor: reason.factor, label: reason.label, points: reason.points, max: reason.max })),
      useful: feedback.own.get(row.id) ?? null,
      answerable: ranked?.answerable_question ?? false,
      // A passing mention: its terms are only deep in a thread about something else.
      passing: ranked?.passing ?? false,
      excerpts: excerptsOf(row.text ?? '', terms),
      routes: showHn ? ['dismiss'] : where.routes, venue: showHn ? null : where.venue, refusal: where.refusal,
      backfill: row.backfill === 1,
      mentions: finding ? mentionsOf(finding, products) : [],
      transcript_url: finding?.transcript_url ?? null, transcript_match: finding?.transcript_match ?? null, thread_url: finding?.thread_url ?? null,
      category: finding?.category ?? null,
      counts: finding?.counts ?? {},
      found_at: new Date(row.created_at).toISOString(),
    })
  }
  return { items, total }
}
