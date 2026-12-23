import { refuse } from '../actions/refusals.ts'
import { blockedAuthors, blockRefs, type BlockedAuthor } from './blocks.ts'
import { findingCounts } from './eligibility.ts'
import { isMuted, summaryStates, dueAt, type SummaryState, type RecordedError, type WatchRow } from './store.ts'
import { destinationStatuses } from './authority.ts'
import { receiverFailure, type Channel } from './alerts.ts'
import { WATCH_ID } from '../imports/brand24-targets.ts'

/** A time outside the calendar, stored before waits had a limit, is no date to show. */
export const iso = (ms: number | null | undefined) => ms === null || ms === undefined || Number.isNaN(new Date(ms).getTime()) ? null : new Date(ms).toISOString()
const shownError = (error: RecordedError | null) => error ? { ...error, at: iso(error.at), ...(error.retry_at ? { retry_at: iso(error.retry_at) } : {}) } : null

function deliveryError(raw: string | null | undefined) {
  if (!raw) return null
  const error = JSON.parse(raw) as RecordedError
  if (error.status && (error.kind === 'retry' || error.kind === 'rejected')) {
    return shownError({ at: error.at, kind: error.kind, status: error.status, message: receiverFailure(error.status) })
  }
  return shownError(error)
}

interface DeliveryRow { event_id: string; channel: Channel; finding_id: string | null; state: string; attempts: number; last_error: string | null; last_attempt_at: number | null; next_attempt_at: number | null; delivered_at: number | null; created_at: number }

// A position carries no authority. Keep both channels when a page splits an event.
function position(cursor: string): [number, string, Channel] {
  let key: unknown
  try { key = JSON.parse(cursor) } catch { refuse('invalid_arguments', { field: 'delivery_cursor' }) }
  if (!Array.isArray(key) || key.length !== 3 || !Number.isSafeInteger(key[0]) || typeof key[1] !== 'string'
    || !['slack', 'webhook'].includes(key[2])) refuse('invalid_arguments', { field: 'delivery_cursor' })
  return [key[0], key[1], key[2]]
}

type Delivery = DeliveryRow & { watch_id: string; historical: number }
const deliveryFields = `watch_id,event_id,channel,finding_id,state,attempts,last_error,last_attempt_at,next_attempt_at,delivered_at,created_at,
  json_type(message,'$.dispatch') IS NULL AS historical`
const deliveryOrder = 'ORDER BY created_at DESC,event_id,channel'

/** Load the latest 21 per watch using the watch/date index, without reading entire delivery histories. */
async function deliveryPages(db: D1Database, ids: string[], after: ReturnType<typeof position> | null) {
  const pages = new Map(ids.map(id => [id, [] as Delivery[]]))
  const query = after
    ? db.prepare(`SELECT ${deliveryFields} FROM stump_watch_deliveries WHERE watch_id=?
        AND (created_at<? OR (created_at=? AND (event_id,channel)>(?,?))) ${deliveryOrder} LIMIT 21`)
      .bind(ids[0], after[0], ...after)
    : db.prepare(`SELECT ${deliveryFields} FROM json_each(?) w CROSS JOIN stump_watch_deliveries d
        WHERE d.rowid IN (SELECT rowid FROM stump_watch_deliveries WHERE watch_id=w.value ${deliveryOrder} LIMIT 21)
        ${deliveryOrder}`).bind(JSON.stringify(ids))
  for (const row of (await query.all<Delivery>()).results) pages.get(row.watch_id)!.push(row)
  return pages
}

export async function presentWatch(db: D1Database, watch: WatchRow, now: number, cursor?: string) {
  return (await presentWatches(db, [watch], now, await blockedAuthors(db), cursor))[0]!
}

/** A list shares reads across watches. Never reuse an authority result outside this request. */
export async function presentWatches(db: D1Database, watches: WatchRow[], now: number, blocks: BlockedAuthor[], cursor?: string) {
  const after = cursor ? position(cursor) : null
  const blocked = blockRefs(blocks)
  const statuses = new Map<string, Awaited<ReturnType<typeof destinationStatuses>>>()
  const items = []
  for (let start = 0; start < watches.length; start += 64) {
    const group = watches.slice(start, start + 64), ids = group.map(watch => watch.id)
    const forums = [...new Set(group.flatMap(watch => watch.sources.flatMap(source => source.kind === 'discourse' ? [new URL(source.url!).origin] : [])))]
    const backoffs = forums.length ? (await db.prepare(`SELECT origin,retry_at FROM stump_discourse_backoffs
      WHERE retry_at>? AND origin IN (SELECT value FROM json_each(?))`).bind(now, JSON.stringify(forums)).all<{ origin: string; retry_at: number }>()).results : []
    const forumRetries = new Map(backoffs.map(row => [row.origin, row.retry_at]))
    const [states, counts, pages] = await Promise.all([
      summaryStates(db, ids), findingCounts(db, ids, blocked), deliveryPages(db, ids, after),
    ])
    for (const watch of group) {
      const { alerts } = watch
      const binding = JSON.stringify([alerts?.slack?.actor ?? !!alerts?.slack, alerts?.webhook?.actor ?? !!alerts?.webhook])
      if (!statuses.has(binding)) statuses.set(binding, await destinationStatuses(db, alerts, now))
      const rows = pages.get(watch.id)!
      const recent = after ? (await db.prepare(`SELECT channel,last_error FROM stump_watch_deliveries WHERE watch_id=? ${deliveryOrder} LIMIT 20`)
        .bind(watch.id).all<Pick<DeliveryRow, 'channel' | 'last_error'>>()).results : rows
      items.push(summary(watch, now, states.get(watch.id)!, counts.get(watch.id)!, rows, recent, forumRetries, statuses.get(binding)!))
    }
  }
  return items
}

function summary(watch: WatchRow, now: number, states: Map<string, SummaryState>, counts: { total: number; backfill: number },
  rows: Delivery[], recent: Pick<DeliveryRow, 'channel' | 'last_error'>[], forumRetries: Map<string, number>,
  status: Awaited<ReturnType<typeof destinationStatuses>>) {
  const sources = watch.sources.map(source => {
    const state = states.get(source.key)
    const retry = source.kind === 'discourse' ? forumRetries.get(new URL(source.url!).origin) ?? null : null
    const due = state ? dueAt(state) : null
    return {
      source, state, due: retry === null ? due : Math.max(due ?? 0, retry), retry,
    }
  })
  const due = sources.flatMap(source => source.due === null ? [] : [source.due])
  const last = rows[19]
  const next_delivery_cursor = rows.length > 20 && last ? JSON.stringify([last.created_at, last.event_id, last.channel]) : null
  const deliveries = rows.slice(0, 20)
    .map(row => ({ historical: !!row.historical, event_id: row.event_id, channel: row.channel, finding_id: row.finding_id, state: row.state, attempts: row.attempts, last_error: deliveryError(row.last_error),
      last_attempt_at: iso(row.last_attempt_at), next_attempt_at: iso(row.next_attempt_at), delivered_at: iso(row.delivered_at), created_at: iso(row.created_at) }))
  const latest = (channel: Channel) => {
    const error = recent.find(row => row.channel === channel)?.last_error
    return deliveryError(error)
  }
  const alerts = watch.alerts
  return {
    id: watch.id, name: watch.name, category: watch.category, product_ids: watch.product_ids, terms: watch.terms,
    ...(watch.id === WATCH_ID ? { history_source: 'brand24' as const } : {}),
    sources: sources.map(({ source, state, due, retry }) => ({
      ...source, backfilled_at: iso(state?.backfilled_at ?? null), last_polled_at: iso(state?.last_polled_at ?? null),
      next_poll_at: iso(due), last_error: shownError(state?.last_error ?? null),
      ...(retry === null ? {} : { forum_retry_at: iso(retry) }),
    })),
    alerts: alerts ? {
      immediate_min_relevance: alerts.immediate_min_relevance,
      slack: alerts.slack ? { configured: true, ...status.slack, host: alerts.slack.host, last_error: latest('slack') } : null,
      webhook: alerts.webhook ? { configured: true, ...status.webhook, host: alerts.webhook.host, secret_set: true, last_error: latest('webhook') } : null,
    } : null,
    interval_minutes: watch.interval_minutes,
    muted: isMuted(watch, now), muted_until: iso(watch.muted_until),
    last_error: shownError(watch.last_error), next_poll_at: iso(sources.some(source => source.retry !== null) && due.length ? Math.min(...due) : watch.next_poll_at),
    findings: counts,
    deliveries, next_delivery_cursor,
    revision: watch.revision, created_at: iso(watch.created_at), updated_at: iso(watch.updated_at),
  }
}
