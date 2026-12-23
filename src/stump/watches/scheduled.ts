import type { StumpEnv } from '../env.ts'
import { MAX_RATE_LIMIT_WAIT_MS } from '../lib/discovery/http.ts'
import { retryDueDeliveries } from './alerts.ts'
import { claimLease, pollWatch } from './poll.ts'
import { readWatch, type RecordedError } from './store.ts'

/** Watches one scheduled tick polls at most; the rest wait for the next minute. */
const PER_TICK = 3

/**
 * The scheduled event's share for watches: each watch whose own interval has come is polled (its
 * sources keep their own cadence and rate limits), then alerts a receiver asked to retry go again.
 */
export async function pollDueWatches(env: StumpEnv, now = Date.now()) {
  const ctx = { db: env.DB, env, now: () => Date.now() }
  const due = (await env.DB.prepare(`SELECT id FROM stump_watches WHERE sources<>'[]' AND (next_poll_at IS NULL OR next_poll_at<=? OR next_poll_at>?) AND (lease_until IS NULL OR lease_until<?) ORDER BY next_poll_at IS NOT NULL,next_poll_at,id LIMIT ?`)
    .bind(now, now + MAX_RATE_LIMIT_WAIT_MS, now, PER_TICK).all<{ id: string }>()).results
  const polled: string[] = []
  for (const { id } of due) {
    const lease = await claimLease(env.DB, id, now)
    if (!lease) continue
    let revision = 0
    try {
      const watch = await readWatch(env.DB, id)
      revision = watch?.revision ?? 0
      if (watch?.lease_until === lease) { await pollWatch(ctx, watch, { manual: false }); polled.push(id) }
    } catch (error) {
      // One watch failing never stops the others: it says so and waits its interval, so the watches due behind it are read.
      const failed: RecordedError = { at: ctx.now(), kind: 'unexpected', message: 'This watch could not be read. Stump tries again by itself.' }
      // One edited while it was read is not a failure: it is read again as it now stands.
      await env.DB.prepare(`UPDATE stump_watches SET lease_until=NULL,last_error=CASE WHEN revision=?1 THEN ?2 ELSE last_error END,
        next_poll_at=CASE WHEN revision=?1 THEN ?3+interval_minutes*60000 ELSE next_poll_at END WHERE id=?4 AND lease_until=?5`)
        .bind(revision, JSON.stringify(failed), now, id, lease).run()
      console.error(`watch ${id} poll failed`, error instanceof Error ? error.message : 'unknown')
    }
  }
  const redelivered = await retryDueDeliveries(ctx)
  return { polled, redelivered }
}
