import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { publicFetch } from '../net/fetch.ts'
import { blueskyPostGone, canonicalUrl, describeError, scoreFinding, screenFindings, type ErrorDescription, type FetchFn, type Finding, type DropReason } from '../lib/discovery/index.ts'
import { erasedAmong } from '../data/tombstones.ts'
import { sendImmediateAlerts } from './alerts.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { loadProducts, mentionsOf, rankContext, teamHandles } from './context.ts'
import { filtersFor, runSource } from './sources.ts'
import {
  blankState, dueAt, isMuted, readSourceStates, readWatch, writeSourceState, type RecordedError, type SourceState, type WatchRow,
} from './store.ts'

export interface PollContext {
  db: D1Database
  env: StumpEnv
  now: () => number
}

export type SourceStatus = 'ok' | 'unchanged' | 'error' | 'waiting'
export interface SourceOutcome {
  source: string
  status: SourceStatus
  mode: 'poll' | 'backfill'
  /** Findings this run stored. */
  added: number
  /** Cached Bluesky posts this check confirmed gone. */
  cleared?: number
  /** Matches that were already findings, or were screened out. */
  dropped: Partial<Record<DropReason, number>>
  next_poll_at: number | null
  error?: RecordedError
  warnings?: string[]
}
export interface PollOutcome { watch_id: string; added: number; alerts: number; sources: SourceOutcome[]; next_poll_at: number | null }

const LEASE_MS = 5 * 60_000
const MAX_BACKOFF_MS = 6 * 3_600_000
const KEY_CHUNK = 80
const BLUESKY_CHECKS_PER_POLL = 24
const BLUESKY_CHECK_CONCURRENCY = 4

/** Takes the watch's poll lease; false when another poll holds it. */
export async function claimLease(db: D1Database, id: string, now: number): Promise<boolean> {
  return !!await db.prepare('UPDATE stump_watches SET lease_until=? WHERE id=? AND (lease_until IS NULL OR lease_until<?) RETURNING id').bind(now + LEASE_MS, id, now).first()
}

async function storedKeys(db: D1Database, watchId: string, keys: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  for (let index = 0; index < keys.length; index += KEY_CHUNK) {
    const chunk = keys.slice(index, index + KEY_CHUNK)
    const rows = (await db.prepare(`SELECT url_key FROM stump_findings WHERE watch_id=? AND url_key IN (${chunk.map(() => '?').join(',')})`).bind(watchId, ...chunk).all<{ url_key: string }>()).results
    for (const row of rows) found.add(row.url_key)
  }
  return found
}

interface Stored { id: string; finding: Finding; relevance: number; reasons: string[]; backfill: boolean }

// Oldest check first gives the whole cache a turn. Look up the same AT URI only once per poll;
// a confirmed removal applies to every copy in this company's database, including dismissed findings.
async function checkBlueskyCopies(ctx: PollContext, watchId: string, sourceKey: string, fetch: FetchFn, now: number) {
  const { db } = ctx
  const rows = (await db.prepare(`SELECT json_extract(raw, '$.source_id') AS source_id
    FROM stump_findings WHERE watch_id=? AND (source_key=? OR source_key IS NULL)
      AND source='bluesky' AND source_deleted_at IS NULL AND json_extract(raw, '$.source_id') GLOB 'bsky:at://did:*/app.bsky.feed.post/*'
    GROUP BY source_id ORDER BY MIN(COALESCE(source_checked_at, 0)), source_id LIMIT ?`).bind(watchId, sourceKey, BLUESKY_CHECKS_PER_POLL).all<{ source_id: string }>()).results
  const byPost = "source='bluesky' AND json_extract(raw, '$.source_id')=? AND source_deleted_at IS NULL"
  let cleared = 0
  let error: ErrorDescription | undefined
  for (let index = 0; index < rows.length; index += BLUESKY_CHECK_CONCURRENCY) {
    const ids = rows.slice(index, index + BLUESKY_CHECK_CONCURRENCY).map(row => row.source_id)
    const checked = await Promise.allSettled(ids.map(id => blueskyPostGone(id, { fetch, now: ctx.now })))
    const updates: D1PreparedStatement[] = []
    let stop = false
    for (const [offset, result] of checked.entries()) {
      const id = ids[offset]!
      if (result.status === 'fulfilled' && result.value) {
        updates.push(db.prepare(`UPDATE stump_watch_deliveries SET message='{}',next_attempt_at=NULL,
          state=CASE WHEN state IN ('pending','retry') THEN 'rejected' ELSE state END
          WHERE finding_id IN (SELECT id FROM stump_findings WHERE ${byPost})`).bind(id))
        updates.push(db.prepare(`UPDATE stump_findings SET title=NULL,text=NULL,points=NULL,relevance=NULL,
          reasons='[]',routes='[]',mentions='[]',source_deleted_at=?,
          raw=json_object('source_id',json_extract(raw,'$.source_id'),'source_ref',json_extract(raw,'$.source_ref'),'author_id',json_extract(raw,'$.author_id'))
          WHERE ${byPost}`).bind(now, id))
        cleared += 1
      } else {
        // Track attempts, including failures, so one unreadable post cannot starve the rest of the cache.
        updates.push(db.prepare(`UPDATE stump_findings SET source_checked_at=? WHERE ${byPost}`).bind(now, id))
        if (result.status === 'rejected') {
          const failure = describeError(result.reason)
          if (!error || (failure.retry_at ?? 0) > (error.retry_at ?? 0)) error = failure
          if (failure.retry_at || failure.kind === 'auth_required' || failure.kind === 'network' ||
              failure.kind === 'timeout' || (failure.status ?? 0) >= 500) stop = true
        }
      }
    }
    if (updates.length) await db.batch(updates)
    if (stop) break
  }
  return { cleared, error }
}

/**
 * Polls a watch's sources and stores what is new. A source in its own interval or told to wait is
 * skipped (a manual poll ignores the interval, never a source's rate limit); a source that has no
 * backfill yet, or whose history a filter change cleared, is read from its 30-day history and its
 * findings are marked backfill, so they raise no immediate alert (STUMP-WATCH-013.5).
 */
export async function pollWatch(ctx: PollContext, watch: WatchRow, options: { manual: boolean; only?: string; backfill?: boolean }): Promise<PollOutcome> {
  const { db } = ctx, now = ctx.now()
  const states = await readSourceStates(db, watch.id)
  const products = await loadProducts(db)
  const team = await teamHandles(db)
  const blocked = blockRefs(await blockedAuthors(db))
  const rank = rankContext(watch, products, now)
  // Sources, and the transcripts a feed names, are read from the public web only.
  const fetch = publicFetch(ctx.env)
  const outcome: PollOutcome = { watch_id: watch.id, added: 0, alerts: 0, sources: [], next_poll_at: null }
  const fresh: Stored[] = []
  let error: RecordedError | null = null
  const nextStates: SourceState[] = []

  for (const source of watch.sources) {
    if (options.only && options.only !== source.key) continue
    const previous = states.get(source.key) ?? blankState(watch.id, source.key)
    const backfill = options.backfill === true || previous.backfilled_at === null
    const mode = backfill ? 'backfill' as const : 'poll' as const
    const waitUntil = options.manual ? previous.blocked_until : dueAt(previous)
    if (waitUntil !== null && waitUntil > now) {
      outcome.sources.push({ source: source.key, status: 'waiting', mode, added: 0, dropped: {}, next_poll_at: dueAt(previous) })
      nextStates.push(previous)
      continue
    }
    const known = new Set<string>()
    if (source.kind === 'rss') for (const row of (await db.prepare('SELECT url_key FROM stump_findings WHERE watch_id=? AND source_key=? LIMIT 5000').bind(watch.id, source.key).all<{ url_key: string }>()).results) known.add(row.url_key)
    const interval = watch.interval_minutes * 60_000
    const next: SourceState = { ...previous, last_polled_at: now }
    let run: Awaited<ReturnType<typeof runSource>> | undefined
    let failure: ErrorDescription | undefined
    try {
      run = await runSource(source, previous, backfill, { fetch: (url, init) => fetch(url, init), now: ctx.now, terms: watch.terms, interval_ms: interval, known })
    } catch (cause) {
      failure = describeError(cause)
    }
    // Search and direct lookups can fail independently. Honour an explicit wait from either endpoint.
    const checked = source.kind === 'bluesky' && !failure?.retry_at ? await checkBlueskyCopies(ctx, watch.id, source.key, fetch, now) : null
    if (checked?.error?.retry_at || !failure) failure = checked?.error
    const cleared = checked?.cleared ?? 0
    const dropped: Partial<Record<DropReason, number>> = {}
    let added = 0
    const notes = run ? [...run.warnings.map(item => item.message), ...(run.truncated ? ['The source held more matches than one run reads; the oldest were left out.'] : [])] : []
    if (run) {
      const stored = await storedKeys(db, watch.id, run.findings.map(item => canonicalUrl(item.url)))
      // An erased person's post, or anything they wrote on this source, is never stored again (STUMP-DATA-002).
      const erased = await erasedAmong(db, run.findings)
      const screened = screenFindings(run.findings, { terms: watch.terms, filters: filtersFor(source), team_handles: team, blocked_authors: blocked, known_urls: stored, erased })
      for (const item of screened.dropped) dropped[item.reason] = (dropped[item.reason] ?? 0) + 1
      added = await store(ctx, watch, source.key, screened.kept, { products, rank, backfill }, fresh)
      outcome.added += added
      next.state = run.state
      if (backfill) next.backfilled_at = now
    }
    if (failure) {
      const { kind, message, status, retry_at, code } = failure
      const recorded: RecordedError = { at: now, source: source.key, kind, message,
        ...(status ? { status } : {}), ...(retry_at ? { retry_at } : {}), ...(code ? { code } : {}) }
      next.failures = previous.failures + 1
      next.last_error = recorded
      // A source that says when to come back (a rate limit, Retry-After) is polled then; any other failure backs off from the watch's own interval.
      next.blocked_until = failure.retry_at ?? null
      next.next_poll_at = failure.retry_at ?? now + Math.min(MAX_BACKOFF_MS, interval * 2 ** Math.min(next.failures - 1, 6))
      error = recorded
    } else {
      next.failures = 0; next.last_error = null; next.blocked_until = null
      next.next_poll_at = Math.max(now + interval, run?.next_poll_at ?? 0)
    }
    outcome.sources.push({ source: source.key, status: failure ? 'error' : run?.unchanged ? 'unchanged' : 'ok', mode, added, dropped, next_poll_at: dueAt(next),
      ...(next.last_error ? { error: next.last_error } : {}),
      ...(cleared ? { cleared } : {}), ...(notes.length ? { warnings: notes } : {}) })
    nextStates.push(next)
  }

  await db.batch(nextStates.map(state => writeSourceState(db, state)))
  const due = nextStates.map(dueAt).filter((value): value is number => value !== null)
  outcome.next_poll_at = due.length ? Math.min(...due) : null
  // A watch shows its newest source error with the time; a poll with no error clears it. A source skipped
  // while it waits keeps showing the error that made it wait.
  const waiting = nextStates.map(state => state.last_error).filter((item): item is RecordedError => item !== null)
  const shown = error ?? waiting.sort((a, b) => b.at - a.at)[0] ?? null
  await db.prepare('UPDATE stump_watches SET last_error=?,next_poll_at=?,lease_until=NULL,updated_at=? WHERE id=?')
    .bind(shown ? JSON.stringify(shown) : null, outcome.next_poll_at, now, watch.id).run()

  const alerting = fresh.filter(item => !item.backfill)
  if (alerting.length) {
    const current = await readWatch(db, watch.id)
    if (current) outcome.alerts = await sendImmediateAlerts(ctx, current, alerting.map(item => ({ id: item.id, finding: item.finding, relevance: item.relevance, reasons: item.reasons })))
  }
  return outcome
}

interface Basis { products: Awaited<ReturnType<typeof loadProducts>>; rank: ReturnType<typeof rankContext>; backfill: boolean }

/** Stores what is new (a finding already stored under its canonical URL is left as it is) and lists it in `fresh`. */
async function store(ctx: PollContext, watch: WatchRow, sourceKey: string, kept: Finding[], basis: Basis, fresh: Stored[]): Promise<number> {
  if (!kept.length) return 0
  const { db } = ctx, now = ctx.now()
  const statements = kept.map(finding => {
    const ranked = scoreFinding(finding, basis.rank)
    const row: Stored = { id: crypto.randomUUID(), finding, relevance: ranked.relevance, reasons: ranked.reasons.filter(reason => reason.points > 0).map(reason => reason.label), backfill: basis.backfill }
    return { row, statement: db.prepare(`INSERT INTO stump_findings(id,watch_id,source,url,url_key,title,text,author,points,published_at,relevance,reasons,routes,backfill,mentions,state,created_at,raw,source_key,source_checked_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'[]',?,?,'new',?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM stump_findings WHERE source='bluesky' AND json_extract(raw,'$.source_id')=? AND source_deleted_at IS NOT NULL
      ) ON CONFLICT(watch_id,url_key) DO NOTHING RETURNING id`)
      .bind(row.id, watch.id, finding.source, finding.url, canonicalUrl(finding.url), finding.title, finding.text, finding.author, finding.points, Date.parse(finding.published_at), ranked.relevance,
        JSON.stringify(ranked.reasons), basis.backfill ? 1 : 0, JSON.stringify(mentionsOf(finding, basis.products)), now, JSON.stringify(finding), sourceKey,
        finding.source === 'bluesky' ? now : null, finding.source === 'bluesky' ? finding.source_id : null) }
  })
  const results = await db.batch(statements.map(item => item.statement))
  let added = 0
  results.forEach((result, index) => { if (result.results.length) { added += 1; fresh.push(statements[index]!.row) } })
  return added
}

/** A manual poll or backfill of one watch (the action's own door). */
export async function pollNow(ctx: PollContext, id: string, options: { only?: string; backfill?: boolean } = {}): Promise<PollOutcome> {
  const watch = await readWatch(ctx.db, id)
  if (!watch) refuse('not_found', { watch_id: id })
  if (!await claimLease(ctx.db, id, ctx.now())) refuse('poll_in_progress', { watch_id: id })
  try { return await pollWatch(ctx, watch, { manual: true, ...options }) }
  catch (cause) { await ctx.db.prepare('UPDATE stump_watches SET lease_until=NULL WHERE id=?').bind(id).run(); throw cause }
}
