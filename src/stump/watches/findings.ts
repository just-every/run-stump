import { compileTerms, matchExcerpts, scoreFinding, spreadThreads, truncateGraphemes, type CompiledTerms, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { eligibleFindings, FINDINGS, visible } from './eligibility.ts'
import { loadProducts, loadVenueFit, mentionsOf, rankContext } from './context.ts'
import { loadVenues, routesFor, venueFinder } from './routes.ts'
import { readFeedback } from './feedback.ts'
import type { WatchRow } from './store.ts'

interface Row {
  id: string; watch_id: string; source: SourceKind | 'brand24'; url: string; title: string | null; author: string | null; points: number | null
  published_at: number | null; relevance: number | null; backfill: number; state: string; created_at: number; raw: string | null; source_key: string | null
}

const WINDOW = 500
const BODY_BATCH = 50
const FIELDS = 'f.id,watch_id,source,url,title,author,points,published_at,relevance,backfill,state,created_at,raw,source_key'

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
  { offset = 0, historyOffset, focus, compact = false, useFeedback = true }: { compact?: boolean; offset?: number; historyOffset?: number; focus?: string; useFeedback?: boolean } = {}) {
  const blocked = blockRefs(await blockedAuthors(db))
  const scope = historyOffset === undefined ? FINDINGS : `${FINDINGS} AND source='brand24'`
  // Always re-score complete groups, independent of page size. A page can
  // straddle two groups. Brand24 history keeps its own chronological pages.
  const within = historyOffset === undefined ? offset % WINDOW : 0
  let total: number, ids: string[]
  if (historyOffset !== undefined) {
    const rows = await db.prepare(`SELECT id ${scope} ORDER BY published_at DESC,id LIMIT ? OFFSET ?`).bind(watch.id, limit, historyOffset).all<{ id: string }>()
    total = (await db.prepare(`SELECT COUNT(*) AS total ${scope}`).bind(watch.id).first<number>('total'))!
    ids = rows.results.map(row => row.id)
  } else {
    const size = within + limit > WINDOW ? 2 * WINDOW : WINDOW
    const selection = await eligibleFindings(db, watch.id, blocked, { start: offset - within, size })
    total = selection.total
    ids = selection.ids
  }
  if (!total || (!focus && (offset >= total || !ids.length))) return { items: [], total }

  const items = await readPage(db, watch, now, personId, blocked, ids, {
    within, limit, focus, useFeedback, compact, history: historyOffset !== undefined,
  })
  return { items, total }
}

// Like an out-of-window focus, score the selection on its own. No watch
// count, neighbouring stories or position from a previous read is needed.
export async function findingDetail(db: D1Database, watch: WatchRow, now: number, personId: string, id: string, useFeedback: boolean) {
  const blocked = blockRefs(await blockedAuthors(db))
  const items = await readPage(db, watch, now, personId, blocked, [id], { within: 0, limit: 1, useFeedback })
  return items[0]
}

// Bound even a single grapheme made of thousands of combining characters.
function preview(value: string, limit: number) {
  const cut = value.length <= limit ? value : value.slice(0, limit - 1) + '…'
  // A term window or the length cap can cut through a surrogate pair.
  return cut.replace(/[\uD800-\uDFFF]/gu, '')
}

async function readPage(db: D1Database, watch: WatchRow, now: number, personId: string, blocked: ReturnType<typeof blockRefs>, ids: string[],
  { within, limit, focus, useFeedback, history, compact }: {
    within: number; limit: number; focus?: string; useFeedback: boolean; history?: boolean; compact?: boolean
  }) {
  // Drive the join from the short ID list. With watch_id and id IN (...),
  // SQLite can choose to walk the whole watch again for every body batch.
  const selected = `FROM json_each(?) ids CROSS JOIN stump_findings f
    WHERE f.id=ids.value AND watch_id=? AND state<>'dismissed'${!history ? '' : " AND source='brand24'"}`
  const [products, venues, feedback] = await Promise.all([loadProducts(db), loadVenues(db), readFeedback(db, watch.id, personId, useFeedback)])
  const venueFit = await loadVenueFit(db, watch.product_ids, venues)
  const context = { ...rankContext(watch, products, now), venue_fit: venueFit, model: feedback.model }, terms = compileTerms(watch.terms)
  const findVenue = venueFinder(venues)
  const score = (row: Row) => {
    const finding = row.raw ? JSON.parse(row.raw) as Finding : null
    if (!visible(row, blocked, finding?.source_ref, finding?.author_id)) return null
    const ranked = finding ? scoreFinding(finding, context) : null
    // The ranking and thread comparison no longer need the body. Load display
    // text only for the returned page, including legacy rows without raw JSON.
    row.raw = null
    if (finding) finding.text = ''
    return { row, finding, ranked }
  }
  type Scored = NonNullable<ReturnType<typeof score>>
  const rank = async (ids: string[]) => {
    const read: Scored[] = []
    for (let start = 0; start < ids.length; start += BODY_BATCH) {
      const rows = await db.prepare(`SELECT ${FIELDS} ${selected}`)
        .bind(JSON.stringify(ids.slice(start, start + BODY_BATCH)), watch.id).all<Row>()
      for (const row of rows.results) {
        const item = score(row)
        if (item) read.push(item)
      }
    }
    const spread = new Map(spreadThreads(read.flatMap(item => item.ranked ? [item.ranked] : [])).map(ranked => [ranked.finding, ranked]))
    return read.map(item => ({ ...item, ranked: item.finding ? spread.get(item.finding) ?? item.ranked : null }))
      .sort((a, b) => (b.ranked?.relevance ?? b.row.relevance ?? 0) - (a.ranked?.relevance ?? a.row.relevance ?? 0)
        || (b.row.published_at ?? 0) - (a.row.published_at ?? 0) || (a.row.id < b.row.id ? -1 : 1))
  }
  const page: Scored[] = []
  let focused: Scored | null | undefined
  for (let i = 0; i < ids.length; i += WINDOW) {
    const ranked = await rank(ids.slice(i, i + WINDOW))
    page.push(...ranked.slice(Math.max(0, within - i), within + limit - i))
    if (focus) focused ??= ranked.find(item => item.row.id === focus)
  }
  if (focus && !page.some(item => item.row.id === focus)) {
    if (!focused) {
      const extra = await db.prepare(`SELECT ${FIELDS} ${selected}`).bind(JSON.stringify([focus]), watch.id).first<Row>()
      if (extra) focused = score(extra)
    }
    if (focused) page.push(focused)
  }
  const texts = new Map<string, string>()
  for (let start = 0; start < page.length; start += BODY_BATCH) {
    const ids = page.slice(start, start + BODY_BATCH).map(item => item.row.id)
    const rows = await db.prepare(`SELECT f.id,f.text ${selected}`)
      .bind(JSON.stringify(ids), watch.id).all<{ id: string; text: string | null }>()
    for (const row of rows.results) texts.set(row.id, row.text ?? '')
  }
  // Bluesky lets software answer only someone who engaged first: an author in the inbox, or one in a company post's own thread.
  const keys = page.flatMap(({ row, finding }) => row.source === 'bluesky' ? [blueskyNetworkId(finding), finding?.thread_url].filter(Boolean) : [])
  const engaged = new Set(!keys.length ? [] : (await db.prepare(`WITH keys(key) AS (SELECT value FROM json_each(?))
    SELECT network_id AS key FROM stump_inbox_items WHERE network='bluesky' AND engaged_first=1 AND network_id IN keys
    UNION SELECT url FROM stump_ledger WHERE network='bluesky' AND route='published' AND url IN keys`).bind(JSON.stringify(keys)).all<{ key: string }>()).results.map(row => row.key))
  const items = []
  for (const { row, finding, ranked } of page) {
    const text = texts.get(row.id)
    if (text === undefined) continue
    const where = finding ? routesFor(findVenue, finding) : { routes: [], venue: null, refusal: null }
    if (row.source === 'bluesky' && !engaged.has(blueskyNetworkId(finding) ?? '') && !engaged.has(finding?.thread_url ?? '')) where.routes = where.routes.filter(route => route !== 'publish')
    const showHn = watch.sources.some(source => source.hn_story_id)
    const details = ranked?.reasons ?? []
    const common = {
      id: row.id, watch_id: row.watch_id, source: row.source, kind: finding?.kind ?? null,
      published_at: row.published_at === null ? null : new Date(row.published_at).toISOString(),
      relevance: ranked?.relevance ?? row.relevance ?? 0,
      useful: feedback.own.get(row.id) ?? null,
      answerable: ranked?.answerable_question ?? false,
      passing: ranked?.passing ?? false,
      routes: showHn ? ['dismiss'] : where.routes,
      backfill: row.backfill === 1,
    }
    const excerpts = excerptsOf(text, terms)
    if (compact) {
      // Allowlist the scan fields. Never truncate a link into another URL.
      const thread = finding?.thread_url ?? row.url
      items.push({
        ...common, title: preview(row.title ?? '', 140), author: preview(row.author ?? '', 64),
        thread_url: thread.length <= 256 ? thread : null,
        excerpt: preview(excerpts[0] ?? '', 160),
        reasons: details.filter(reason => reason.points !== 0).map(reason => preview(reason.label, 96)),
      })
      continue
    }
    items.push({
      ...common, source_ref: finding?.source_ref ?? null, url: row.url, title: row.title ?? '', text, author: row.author ?? '', points: row.points,
      ...(row.source === 'bluesky' ? { network_id: blueskyNetworkId(finding) } : {}),
      reasons: details.filter(reason => reason.points > 0 || reason.factor === 'marks').map(reason => reason.label),
      reason_details: details.map(reason => ({ factor: reason.factor, label: reason.label, points: reason.points, max: reason.max })),
      excerpts, venue: showHn ? null : where.venue, refusal: where.refusal,
      mentions: finding ? mentionsOf({ ...finding, text }, products) : [],
      transcript_url: finding?.transcript_url ?? null, transcript_match: finding?.transcript_match ?? null, thread_url: finding?.thread_url ?? null,
      category: finding?.category ?? null,
      counts: finding?.counts ?? {},
      found_at: new Date(row.created_at).toISOString(),
    })
  }
  return items
}
