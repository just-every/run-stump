import type { ActionContext } from '../actions/types.ts'
import { alertActor, authorityFor, type AlertActor } from './authority.ts'
import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { stumpFetch } from '../net/fetch.ts'
import {
  buildAlertEvent, deliverWebhook, deriveEventId, describeError, excerptTitle, postSlackAlert,
  type AlertFinding, type AlertMessage, type DeliveryResult, type Finding,
} from '../lib/discovery/index.ts'
import { open } from './seal.ts'
import { isMuted, readWatch, type RecordedError, type WatchRow } from './store.ts'

interface AlertContext { db: D1Database; env: StumpEnv; now: () => number }
export type Channel = 'slack' | 'webhook'
export interface AlertSubject { id: string; finding: Finding; relevance: number; reasons: string[] }

/** Spend at most ten findings here. The scheduler drains the remaining channel rows. */
const MAX_PER_POLL = 10
const MAX_ATTEMPTS = 5
const RETRY_MS = [5, 15, 60, 240].map(minutes => minutes * 60_000)

/** The page of the app a person lands on from an alert. */
export const watchPage = (env: Pick<StumpEnv, 'AUTH_ORIGIN'>, watchId: string, findingId?: string) =>
  `${env.AUTH_ORIGIN.replace(/\/+$/, '')}/app/listening?watch=${encodeURIComponent(watchId)}${findingId ? `&finding=${encodeURIComponent(findingId)}` : ''}`

const iso = (ms: number) => new Date(ms).toISOString()
const channelsOf = (watch: WatchRow): Channel[] => [...(watch.alerts?.slack?.actor ? ['slack' as const] : []), ...(watch.alerts?.webhook?.actor ? ['webhook' as const] : [])]

function messageFor(ctx: AlertContext, watch: WatchRow, subject: AlertSubject): AlertMessage {
  const f = subject.finding
  const item: AlertFinding = {
    id: subject.id, title: f.title || excerptTitle(f.text), url: watchPage(ctx.env, watch.id, subject.id), source_url: f.url, source: f.source, author: f.author,
    published_at: f.published_at, relevance: subject.relevance, reasons: subject.reasons, ...(f.text ? { excerpt: f.text.slice(0, 280).replace(/[\uD800-\uDBFF]$/, '') } : {}),
  }
  return { kind: 'immediate', watch_name: watch.name, watch_url: watchPage(ctx.env, watch.id), findings: [item], generated_at: iso(ctx.now()) }
}

interface DeliveryRow { event_id: string; channel: Channel; watch_id: string; finding_id: string | null; message: string; state: string; attempts: number }

interface StoredMessage extends AlertMessage {
  dispatch?: { destination: string; actors: AlertActor[] }
}

// Bind the event to the exact sealed configuration without copying credentials.
const destination = (watch: WatchRow, channel: Channel) => deriveEventId([channel, JSON.stringify(watch.alerts?.[channel] ?? null)])

/** These statements share the finding's transaction. A conflict on url_key leaves
 * no finding with this fresh UUID, so neither channel can acquire an old match. */
export async function enqueueAlerts(ctx: AlertContext, watch: WatchRow, subject: AlertSubject, actor?: AlertActor) {
  const now = ctx.now()
  if (!watch.alerts || (!watch.alerts.slack && !watch.alerts.webhook) || subject.relevance < watch.alerts.immediate_min_relevance || isMuted(watch, now)) return []
  const event = await deriveEventId(['watch.alert', watch.id, subject.id])
  const message = messageFor(ctx, watch, subject)
  return Promise.all(channelsOf(watch).map(async channel => {
    const owner = watch.alerts![channel]!.actor!
    const actors = [owner, ...(actor ? [actor] : [])]
    const dispatch = { destination: await destination(watch, channel), actors }
    const guard = authorityFor(actors, ctx.now())
    return ctx.db.prepare(`INSERT INTO stump_watch_deliveries(event_id,channel,watch_id,finding_id,message,state,attempts,created_at)
      SELECT ?,?,f.watch_id,f.id,?,'pending',0,? FROM stump_findings f JOIN stump_watches w ON w.id=f.watch_id
      WHERE f.id=? AND f.backfill=0 AND w.revision=? AND ${guard.sql} RETURNING event_id`)
      .bind(event, channel, JSON.stringify({ ...message, dispatch }), now, subject.id, watch.revision, ...guard.values)
  }))
}

// A receiver can echo the private URL in its response body. Use only the
// HTTP status in new failure records, replay results and older history views.
export const receiverFailure = (status: number) => `The receiver answered HTTP ${status}.`

const unchanged = 'event_id=? AND channel=? AND state=? AND attempts=? AND message=?'

/** Claim before I/O. If the Worker dies after the claim, leave an uncertain
 * attempt for reconciliation. Neither a tick nor a second poll can repeat it. */
async function attempt(ctx: AlertContext, row: DeliveryRow, replay?: AlertActor): Promise<DeliveryResult | null> {
  const watch = await readWatch(ctx.db, row.watch_id)
  const { dispatch, ...message } = JSON.parse(row.message) as StoredMessage
  const match = [row.event_id, row.channel, row.state, row.attempts, row.message]
  const allowed = watch?.alerts?.[row.channel]?.actor && dispatch?.actors?.length && !isMuted(watch, ctx.now())
    && message.findings[0]?.id === row.finding_id
    && (message.findings[0]?.relevance ?? -1) >= watch.alerts.immediate_min_relevance
    && dispatch.destination === await destination(watch, row.channel)
  const now = ctx.now()
  const guard = authorityFor([...(dispatch?.actors ?? []), ...(replay ? [replay] : [])], now)
  const claimed = allowed && watch && await ctx.db.prepare(`UPDATE stump_watch_deliveries
    SET state='unknown', attempts=attempts+1,last_attempt_at=?,next_attempt_at=NULL,last_error=?
    WHERE ${unchanged} AND EXISTS(SELECT 1 FROM stump_watches WHERE id=? AND revision=?)
    AND EXISTS(SELECT 1 FROM stump_findings WHERE id=? AND watch_id=? AND backfill=0 AND relevance>=?)
    AND ${guard.sql} RETURNING event_id`)
    .bind(now, JSON.stringify({ at: now, kind: 'unknown', in_flight: true, message: 'Attempt started. Check the receiver before deciding what to do.' }),
      ...match, watch.id, watch.revision, row.finding_id, watch.id, watch.alerts!.immediate_min_relevance, ...guard.values).first()
  if (!claimed || !watch) {
    // If a concurrent edit won, evaluate that revision on the next tick.
    if (!replay) await ctx.db.prepare(`UPDATE stump_watch_deliveries SET state='rejected',next_attempt_at=NULL,last_error=?
      WHERE ${unchanged} AND (SELECT revision FROM stump_watches WHERE id=?) IS ?`)
      .bind(JSON.stringify({ at: now, kind: 'rejected', message: 'The original alert settings or authority no longer permit delivery.' }), ...match, row.watch_id, watch?.revision ?? null).run()
    return null
  }
  let result: DeliveryResult
  try {
    const named = row.channel === 'webhook' && watch.alerts?.webhook ? await open(ctx.env, `${watch.id}:webhook.url`, watch.alerts.webhook.url) : null
    const fetch = stumpFetch(ctx.env, undefined, { named: [named] }), send = (url: string, init?: RequestInit) => fetch(url, init)
    if (row.channel === 'slack' && watch.alerts?.slack) {
      result = await postSlackAlert({ webhook_url: await open(ctx.env, `${watch.id}:slack.url`, watch.alerts.slack.url), message, fetch: send, now: ctx.now })
    } else if (row.channel === 'webhook' && watch.alerts?.webhook && named) {
      const secret = await open(ctx.env, `${watch.id}:webhook.secret`, watch.alerts.webhook.secret)
      result = await deliverWebhook({ url: named, secret, event_id: row.event_id, body: JSON.stringify(buildAlertEvent(row.event_id, message)), fetch: send, now: ctx.now })
    } else {
      result = { outcome: 'rejected', detail: `The ${row.channel} alert is no longer set on this watch.` }
    }
  } catch (cause) {
    // Addresses and secrets never reach the record: only the kind of failure does.
    const described = describeError(cause)
    result = { outcome: 'rejected', detail: described.kind === 'unexpected' ? 'The alert could not be sent.' : described.message }
  }
  const attempts = row.attempts + 1
  if (result.outcome === 'unknown') result.detail = 'Check the receiver for this finding and channel. Do not resend.'
  if (result.status && (result.outcome === 'retry' || result.outcome === 'rejected')) {
    result.detail = receiverFailure(result.status)
    delete result.code
  }
  const error: RecordedError | null = result.outcome === 'delivered' ? null : { at: now, kind: result.outcome, message: result.detail, ...(result.status ? { status: result.status } : {}), ...(result.code ? { code: result.code } : {}) }
  const next = !replay && result.outcome === 'retry' && attempts < MAX_ATTEMPTS ? result.retry_at ?? now + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)]! : null
  // An opt-out during I/O still permits recording the answer, never another try.
  const saved = await ctx.db.prepare(`UPDATE stump_watch_deliveries SET state=?,last_error=?,
    next_attempt_at=CASE WHEN json_extract(last_error,'$.cancelled_at') IS NULL THEN ? END,
    delivered_at=COALESCE(delivered_at,?)
    WHERE event_id=? AND channel=? AND state='unknown' AND attempts=? AND message=? AND last_attempt_at=? RETURNING event_id`)
    .bind(result.outcome, error ? JSON.stringify(error) : null, next, result.outcome === 'delivered' ? now : null, row.event_id, row.channel, attempts, row.message, now).first()
  return saved ? result : null
}

export async function sendImmediateAlerts(ctx: AlertContext, events: string[]): Promise<number> {
  if (!events.length) return 0
  const rows = await ctx.db.prepare(`SELECT * FROM stump_watch_deliveries
    WHERE event_id IN (SELECT value FROM json_each(?)) AND state='pending' AND attempts=0
    ORDER BY created_at,event_id,channel`).bind(JSON.stringify(events.slice(0, MAX_PER_POLL))).all<DeliveryRow>()
  let delivered = 0
  for (const row of rows.results) if ((await attempt(ctx, row))?.outcome === 'delivered') delivered++
  return delivered
}

export interface Replayed { channel: Channel; outcome: DeliveryResult['outcome']; status: number | null; detail: string }

/**
 * Sends an event again with the same event id and body: a receiver that handled the id has no second
 * effect (STUMP-WATCH-004.5). Only the signed webhook carries an event id, so a replay resends that
 * delivery; a Slack incoming webhook cannot recognise a repeat, so Slack is posted again only when the
 * call names `channel: 'slack'`.
 */
export async function replayEvent(ctx: ActionContext, eventId: string, channel: Channel = 'webhook'): Promise<{ event_id: string; watch_id: string; deliveries: Replayed[] }> {
  const all = (await ctx.db.prepare('SELECT event_id,channel,watch_id,finding_id,message,state,attempts FROM stump_watch_deliveries WHERE event_id=?').bind(eventId).all<DeliveryRow>()).results
  if (!all.length) refuse('not_found', { event_id: eventId })
  const rows = all.filter(row => row.channel === channel)
  if (!rows.length) refuse('not_found', { event_id: eventId, channel, reason: channel === 'webhook' ? 'This alert went to Slack only. Name channel "slack" to post it to Slack again.' : 'This alert did not go to Slack.' })
  const watch = await readWatch(ctx.db, rows[0]!.watch_id)
  if (!watch) refuse('not_found', { watch_id: rows[0]!.watch_id })
  if (isMuted(watch, ctx.now())) refuse('watch_muted', { watch_id: watch.id, reason: 'A muted watch sends nothing. Unmute it to replay.' })
  const deliveries: Replayed[] = []
  for (const row of rows) {
    const result = row.state === 'delivered' && await attempt(ctx, row, await alertActor(ctx))
    if (!result) refuse('forbidden', { reason: 'Replay requires a confirmed delivery and its original destination and authority.' })
    deliveries.push({ channel: row.channel, outcome: result.outcome, status: result.status ?? null, detail: result.detail })
  }
  return { event_id: eventId, watch_id: watch.id, deliveries }
}

/** The scheduled event's share: alerts a receiver asked to retry, and ones a stopped poll left unsent. */
export async function retryDueDeliveries(ctx: AlertContext): Promise<number> {
  const now = ctx.now()
  const rows = (await ctx.db.prepare(`SELECT event_id,channel,watch_id,finding_id,message,state,attempts FROM stump_watch_deliveries
    WHERE ((state='retry' AND next_attempt_at<=? AND attempts<?) OR (state='pending' AND attempts=0))
      AND json_type(message,'$.dispatch')='object'
    ORDER BY created_at,event_id,channel LIMIT 20`).bind(now, MAX_ATTEMPTS).all<DeliveryRow>()).results
  let delivered = 0
  for (const row of rows) if ((await attempt(ctx, row))?.outcome === 'delivered') delivered++
  return delivered
}
