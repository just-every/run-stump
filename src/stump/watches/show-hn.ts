import { hnItemId } from '../lib/discovery/hn.ts'
import type { WatchSource } from './model.ts'
import { DEFAULT_WATCH_INTERVAL } from './cadence.ts'
import { readWatch } from './store.ts'
import { rankedFindings } from './findings.ts'

const watchIdFor = (id: string) => `show-hn-${id}`

export function showHnWatch(db: D1Database, input: { id: string; title: string; productId: string | null; personId: string; handoffId: string; ledgerId: string; now: number }) {
  const id = watchIdFor(input.id)
  const source: WatchSource = { kind: 'hn', key: 'hn', hn_story_id: input.id, story_types: ['comment'] }
  return db.prepare(`INSERT INTO stump_watches(id,name,product_ids,terms,sources,interval_minutes,next_poll_at,created_by,created_at,updated_at)
    SELECT ?,?,?,'{}',?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM stump_handoffs WHERE id=? AND ledger_id=?)
    ON CONFLICT(id) DO NOTHING`)
    .bind(id, input.title, JSON.stringify(input.productId ? [input.productId] : []), JSON.stringify([source]), DEFAULT_WATCH_INTERVAL,
      input.now, input.personId, input.now, input.now, input.handoffId, input.ledgerId)
}

export async function showHnComments(db: D1Database, url: string, now: number, personId: string) {
  const id = hnItemId(new URL(url))
  const watch = id ? await readWatch(db, watchIdFor(id)) : null
  return watch ? { watch_id: watch.id, last_error: watch.last_error?.message ?? null, ...await rankedFindings(db, watch, now, 200, personId) }
    : { watch_id: null, last_error: null, items: [], total: 0 }
}
