import { compileTerms, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { eligibleFindings, FINDINGS, visible } from './eligibility.ts'
import { loadProducts, loadVenueFit, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor, venueFinder } from './routes.ts'
import { readFeedback } from './feedback.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: SourceKind | 'brand24'; url: string; title: string | null; text: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
}

const WINDOW = 500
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
export async function rankedFindings(db: D1Database, watch: WatchRow, now: number, limit: number, personId: string,
  { offset = 0, historyOffset, focus, useFeedback = true }: { offset?: number; historyOffset?: number; focus?: string; useFeedback?: boolean } = {}) {
  const blocked = blockRefs(await blockedAuthors(db))
  const scope = historyOffset === undefined ? FINDINGS : `${FINDINGS} AND source='brand24'`
  const [products, venues, feedback] = await Promise.all([loadProducts(db), loadVenues(db), readFeedback(db, watch.id, personId, useFeedback)])
  const venueFit = await loadVenueFit(db, watch.product_ids, venues)
  const context = { ...rankContext(watch, products, now), venue_fit: venueFit, model: feedback.model }, terms = compileTerms(watch.terms)
  const findVenue = venueFinder(venues)
  const score = (row: Row) => {
    const finding = row.raw ? JSON.parse(row.raw) as Finding : null
    if (!visible(row, blocked, finding?.source_ref, finding?.author_id)) return null
    return { row, finding, ranked: finding ? scoreFinding(finding, context) : null }
  }
  const rank = (rows: Row[]) => {
    const read = rows.map(score).filter(item => item !== null)
    const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
    return read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null }))
      .sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0)
        || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  }
  const page: ReturnType<typeof rank> = []
  let total: number, focused: ReturnType<typeof score> | undefined
  if (historyOffset !== undefined) {
    const rows = await db.prepare(`SELECT ${FIELDS} ${scope} ORDER BY published_at DESC,id LIMIT ? OFFSET ?`).bind(watch.id, limit, historyOffset).all<Row>()
    total = (await db.prepare(`SELECT COUNT(*) AS total ${scope}`).bind(watch.id).first<number>('total'))!
    page.push(...rank(rows.results))
  } else {
    // Window boundaries depend only on eligible rank, never on the caller's page size. A page can
    // straddle two windows. Re-score each whole window independently so ties and repeat-thread
    // penalties stay in the same positions when the caller changes limit.
    const within = offset % WINDOW, start = offset - within
    const size = within + limit > WINDOW ? 2 * WINDOW : WINDOW
    const { counts, ids } = await eligibleFindings(db, watch.id, blocked, { start, size })
    total = counts.total
    for (let i = 0; i < ids.length; i += WINDOW) {
      const query = db.prepare(`SELECT ${FIELDS} ${scope} AND id IN (SELECT value FROM json_each(?))`)
        .bind(watch.id, JSON.stringify(ids.slice(i, i + WINDOW)))
      const ranked = rank((await query.all<Row>()).results)
      page.push(...ranked.slice(Math.max(0, within - i), within + limit - i))
      if (focus) focused ??= ranked.find(item => item.row.id === focus)
    }
  }
  if (focus && !page.some(item => item.row.id === focus)) {
    if (!focused) {
      const extra = await db.prepare(`SELECT ${FIELDS} ${scope} AND id=?`).bind(watch.id, focus).first<Row>()
      if (extra) focused = score(extra)
    }
    if (focused) page.push(focused)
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
