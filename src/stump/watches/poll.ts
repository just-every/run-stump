import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { publicFetch } from '../net/fetch.ts'
import { findingKey, describeError, scoreFinding, screenFindings, type Finding, type DropReason } from '../lib/discovery/index.ts'
import { MAX_RATE_LIMIT_WAIT_MS } from '../lib/discovery/http.ts'
import { erasedAmong } from '../data/tombstones.ts'
import type { ActionContext } from '../actions/types.ts'
import { alertActor, type AlertActor } from './authority.ts'
import { enqueueAlerts, sendImmediateAlerts } from './alerts.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { loadProducts, loadVenueFit, mentionsOf, rankContext, teamHandles } from './context.ts'
import { loadVenues } from './routes.ts'
import { filtersFor, runSource } from './sources.ts'
import {
  blankState, dueAt, readSourceStates, readWatch, writeSourceState, type RecordedError, type SourceState, type WatchRow,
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
  /** Matches that were already findings, or were screened out. */
  dropped: Partial<Record<DropReason, number>>
  next_poll_at: number | null
  error?: RecordedError
  warnings?: string[]
}
export interface PollOutcome { watch_id: string; added: number; alerts: number; queued: number; sources: SourceOutcome[]; next_poll_at: number | null }

const LEASE_MS = 5 * 60_000
const MAX_BACKOFF_MS = 6 * 3_600_000
const KEY_CHUNK = 80

/** Takes the watch's poll lease; returning its expiry as the ownership check for writes and cleanup. */
export async function claimLease(db: D1Database, id: string, now: number): Promise<number | null> {
  return db.prepare('UPDATE stump_watches SET lease_until=? WHERE id=? AND (lease_until IS NULL OR lease_until<?) RETURNING lease_until').bind(now + LEASE_MS, id, now).first<number>('lease_until')
}

async function storedKeys(db: D1Database, watchId: string, findings: Finding[]): Promise<Set<string>> {
  const keys = findings.map(findingKey)
  const found = new Set<string>()
  for (let index = 0; index < keys.length; index += KEY_CHUNK) {
    const chunk = keys.slice(index, index + KEY_CHUNK)
    const rows = (await db.prepare(`SELECT url_key FROM stump_findings WHERE watch_id=? AND url_key IN (${chunk.map(() => '?').join(',')})`).bind(watchId, ...chunk).all<{ url_key: string }>()).results
    for (const row of rows) found.add(row.url_key)
  }
  // A Bluesky handle can change between polls. Keep the original URL, evidence and
  // dismissal, even for older rows stored under a different handle.
  const candidates = new Map<string, string>()
  for (const [index, finding] of findings.entries()) {
    const key = keys[index]!
    if (finding.source === 'bluesky' && !found.has(key)) candidates.set(finding.source_id, key)
  }
  if (candidates.size) {
    const rows = await db.prepare(`SELECT json_extract(raw,'$.source_id') AS source_id FROM stump_findings
      WHERE watch_id=? AND source='bluesky' AND json_extract(raw,'$.source_id') IN (SELECT value FROM json_each(?))`)
      .bind(watchId, JSON.stringify([...candidates.keys()])).all<{ source_id: string }>()
    for (const row of rows.results) found.add(candidates.get(row.source_id)!)
  }
  return found
}

/**
 * A finding holds what a post is, whatever its source sent: a name or a tag of megabytes would not fit its row, and
 * the watch would fail on it at every poll. Real posts are far inside these sizes.
 */
function bounded(finding: Finding): Finding {
  return { ...finding, title: finding.title.slice(0, 2_000), text: finding.text.slice(0, 100_000), author: finding.author.slice(0, 300), source_id: finding.source_id.slice(0, 4_096),
    links: finding.links.filter(link => link.length <= 4_096).slice(0, 50), ...(finding.hashtags ? { hashtags: finding.hashtags.slice(0, 50).map(tag => tag.slice(0, 200)) } : {}) }
}

interface Queued { event: string; relevance: number; channels: number }

/**
 * Polls a watch's sources and stores what is new. A source in its own interval or told to wait is
 * skipped (a manual poll ignores the interval, never a source's rate limit); a source that has no
 * backfill yet, or whose history a filter change cleared, is read from its 30-day history and its
 * findings are marked backfill, so they raise no immediate alert (STUMP-WATCH-013.5).
 */
export async function pollWatch(ctx: PollContext, watch: WatchRow, options: { manual: boolean; actor?: AlertActor; only?: string; backfill?: boolean }): Promise<PollOutcome> {
  const { db } = ctx, now = ctx.now()
  const states = await readSourceStates(db, watch.id)
  const [products, venues] = await Promise.all([loadProducts(db), loadVenues(db)])
  const team = await teamHandles(db)
  const blocked = blockRefs(await blockedAuthors(db))
  const rank = { ...rankContext(watch, products, now), venue_fit: await loadVenueFit(db, watch.product_ids, venues) }
  // Sources, and the transcripts a feed names, are read from the public web only.
  const fetch = publicFetch(ctx.env)
  const outcome: PollOutcome = { watch_id: watch.id, added: 0, alerts: 0, queued: 0, sources: [], next_poll_at: null }
  const fresh: Queued[] = []
  let error: RecordedError | null = null
  const nextStates: SourceState[] = []

  for (const source of watch.sources) {
    if (options.only && options.only !== source.key) continue
    const previous = states.get(source.key) ?? blankState(watch.id, source.key)
    const backfill = options.backfill === true || previous.backfilled_at === null
    const mode = backfill ? 'backfill' as const : 'poll' as const
    const forum = source.kind === 'discourse' ? new URL(source.url!).origin : null
    const forumRetry = forum ? await db.prepare('SELECT retry_at FROM stump_discourse_backoffs WHERE origin=? AND retry_at>?').bind(forum, now).first<number>('retry_at') : null
    // A wait past the limit was stored before there was one: the source is asked again.
    const within = (at: number | null) => at !== null && at <= now + MAX_RATE_LIMIT_WAIT_MS ? at : 0
    const blockedUntil = Math.max(within(previous.blocked_until), within(forumRetry))
    const waitUntil = options.manual ? blockedUntil : Math.max(blockedUntil, within(previous.next_poll_at))
    if (waitUntil > now) {
      const waiting = forumRetry ? { ...previous, blocked_until: blockedUntil } : previous
      outcome.sources.push({ source: source.key, status: 'waiting', mode, added: 0, dropped: {}, next_poll_at: dueAt(waiting) })
      nextStates.push(waiting)
      continue
    }
    const known = new Set<string>()
    if (source.kind === 'rss') for (const row of (await db.prepare('SELECT url_key FROM stump_findings WHERE watch_id=? AND source_key=? LIMIT 5000').bind(watch.id, source.key).all<{ url_key: string }>()).results) known.add(row.url_key)
    const interval = watch.interval_minutes * 60_000
    const next: SourceState = { ...previous, last_polled_at: now }
    let run: Awaited<ReturnType<typeof runSource>>
    try {
      run = await runSource(source, previous, backfill, { fetch: (url, init) => fetch(url, init), now: ctx.now, terms: watch.terms, interval_ms: interval, known })
    } catch (cause) {
      const described = describeError(cause)
      const recorded: RecordedError = { at: now, kind: described.kind, message: described.message.slice(0, 500), source: source.key, ...(described.status ? { status: described.status } : {}), ...(described.retry_at ? { retry_at: described.retry_at } : {}), ...(described.code ? { code: described.code } : {}) }
      if (forum && described.retry_at) {
        await db.prepare(`INSERT INTO stump_discourse_backoffs(origin,retry_at) VALUES(?,?)
          ON CONFLICT(origin) DO UPDATE SET retry_at=MAX(retry_at,excluded.retry_at)`).bind(forum, described.retry_at).run()
      }
      next.failures = previous.failures + 1
      next.last_error = recorded
      // A source that says when to come back (a rate limit, Retry-After) is polled then; any other failure backs off from the watch's own interval.
      next.blocked_until = described.retry_at ?? null
      next.next_poll_at = described.retry_at ?? now + Math.min(MAX_BACKOFF_MS, interval * 2 ** Math.min(next.failures - 1, 6))
      error = recorded
      outcome.sources.push({ source: source.key, status: 'error', mode, added: 0, dropped: {}, next_poll_at: dueAt(next), error: recorded })
      nextStates.push(next)
      continue
    }
    const findings = run.findings.filter(finding => finding.url.length <= 4_096).map(bounded)
    const stored = await storedKeys(db, watch.id, findings)
    // An erased person's post, or anything they wrote on this source, is never stored again (STUMP-DATA-002).
    const erased = await erasedAmong(db, findings)
    const screened = screenFindings(findings, { terms: watch.terms, filters: filtersFor(source), team_handles: team, blocked_authors: blocked, known_keys: stored, erased })
    const dropped: Partial<Record<DropReason, number>> = {}
    for (const item of screened.dropped) dropped[item.reason] = (dropped[item.reason] ?? 0) + 1
    const added = await store(ctx, watch, source.key, screened.kept, { products, rank, backfill }, fresh, options.actor)
    outcome.added += added
    next.state = run.state
    next.failures = 0; next.last_error = null; next.blocked_until = null
    next.next_poll_at = Math.max(now + interval, run.next_poll_at ?? 0)
    if (backfill) next.backfilled_at = now
    const notes = [...run.warnings.map(item => item.message), ...(run.truncated ? ['The source held more matches than one run reads; the oldest were left out.'] : [])]
    outcome.sources.push({ source: source.key, status: run.unchanged ? 'unchanged' : 'ok', mode, added, dropped, next_poll_at: next.next_poll_at, ...(notes.length ? { warnings: notes } : {}) })
    nextStates.push(next)
  }

  for (const state of nextStates) states.set(state.source_key, state)
  const currentStates = [...states.values()]
  const due = currentStates.map(dueAt).filter((value): value is number => value !== null)
  outcome.next_poll_at = due.length ? Math.min(...due) : null
  // A watch shows its newest source error with the time; a poll with no error clears it. A source skipped
  // while it waits keeps showing the error that made it wait.
  const waiting = currentStates.map(state => state.last_error).filter((item): item is RecordedError => item !== null)
  const shown = error ?? waiting.sort((a, b) => b.at - a.at)[0] ?? null
  const writes = await db.batch([
    ...nextStates.map(state => writeSourceState(db, state, watch)),
    db.prepare(`UPDATE stump_watches SET last_error=?,next_poll_at=?,lease_until=NULL,updated_at=?
      WHERE id=? AND revision=? AND lease_until=? RETURNING id`)
      .bind(shown ? JSON.stringify(shown) : null, outcome.next_poll_at, now, watch.id, watch.revision, watch.lease_until),
  ])
  if (!writes.at(-1)?.results.length) refuse('revision_conflict', { watch_id: watch.id })

  outcome.queued = fresh.reduce((sum, item) => sum + item.channels, 0)
  outcome.alerts = await sendImmediateAlerts(ctx, fresh.sort((a, b) => b.relevance - a.relevance).map(item => item.event))
  return outcome
}

interface Basis { products: Awaited<ReturnType<typeof loadProducts>>; rank: ReturnType<typeof rankContext>; backfill: boolean }

/** Stores what is new (a finding already stored under its deduplication key is left as it is) and lists it in `fresh`. */
async function store(ctx: PollContext, watch: WatchRow, sourceKey: string, kept: Finding[], basis: Basis, fresh: Queued[], actor?: AlertActor): Promise<number> {
  if (!kept.length) return 0
  const { db } = ctx, now = ctx.now()
  let added = 0
  // At most 48 statements per transaction including both channels. Advance
  // the source cursor only after every batch has committed.
  for (let start = 0; start < kept.length; start += 16) {
    const statements = await Promise.all(kept.slice(start, start + 16).map(async finding => {
      const ranked = scoreFinding(finding, basis.rank)
      const row = { id: crypto.randomUUID(), finding, relevance: ranked.relevance, reasons: ranked.reasons.filter(reason => reason.points > 0).map(reason => reason.label) }
      const deliveries = basis.backfill ? [] : await enqueueAlerts(ctx, watch, row, actor)
      return { row, deliveries, statement: db.prepare(`INSERT INTO stump_findings(id,watch_id,source,url,url_key,title,text,author,points,published_at,relevance,reasons,routes,backfill,mentions,state,created_at,raw,source_key)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'[]',?,?,'new',?,?,? FROM stump_watches
        WHERE id=? AND revision=? AND lease_until=? ON CONFLICT(watch_id,url_key) DO NOTHING RETURNING id`)
        .bind(row.id, watch.id, finding.source, finding.url, findingKey(finding), finding.title, finding.text, finding.author, finding.points, Date.parse(finding.published_at), ranked.relevance,
          JSON.stringify(ranked.reasons), basis.backfill ? 1 : 0, JSON.stringify(mentionsOf(finding, basis.products)), now, JSON.stringify(finding), sourceKey, watch.id, watch.revision, watch.lease_until) }
    }))
    const results = await db.batch<{ id?: string; event_id?: string }>(statements.flatMap(item => [item.statement, ...item.deliveries]))
    let index = 0
    for (const { row, deliveries } of statements) {
      if (results[index++]!.results.length) added++
      // Either channel can independently lose authority before this batch.
      const queued = results.slice(index, index + deliveries.length).flatMap(result => result.results)
      const event = queued[0]?.event_id
      if (event) fresh.push({ event, relevance: row.relevance, channels: queued.length })
      index += deliveries.length
    }
  }
  return added
}

/** A manual poll or backfill of one watch (the action's own door). */
export async function pollNow(ctx: ActionContext, id: string, options: { only?: string; backfill?: boolean } = {}): Promise<PollOutcome> {
  const watch = await readWatch(ctx.db, id)
  if (!watch) refuse('not_found', { watch_id: id })
  const lease = await claimLease(ctx.db, id, ctx.now())
  if (!lease) refuse('poll_in_progress', { watch_id: id })
  try { return await pollWatch(ctx, { ...watch, lease_until: lease }, { manual: true, actor: await alertActor(ctx), ...options }) }
  catch (cause) { await ctx.db.prepare('UPDATE stump_watches SET lease_until=NULL WHERE id=? AND lease_until=?').bind(id, lease).run(); throw cause }
}
