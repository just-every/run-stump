import { refuse } from '../actions/refusals.ts'
import { excerptTitle, isListedAuthor, type SourceKind } from '../lib/discovery/index.ts'
import { validZone, wallClock, WEEKDAYS, type Weekday } from '../publish/time.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import type { DigestSchedule } from './model.ts'
import type { DigestView } from './ui-types.ts'

export const digestSchema = {
  type: 'object', additionalProperties: false, required: ['frequency'],
  properties: {
    frequency: { enum: ['off', 'daily', 'weekly'] },
    time: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' },
    time_zone: { type: 'string', minLength: 1, maxLength: 100 },
    weekday: { enum: [...WEEKDAYS] },
  },
} as const

export function digestSchedule(input: unknown): DigestSchedule | null {
  const digest = input as { frequency: 'off' | 'daily' | 'weekly'; time?: string; time_zone?: string; weekday?: Weekday }
  if (digest.frequency === 'off') return null
  if (!digest.time) refuse('invalid_arguments', { field: 'digest.time', reason: 'Choose a local delivery time.' })
  if (!digest.time_zone || !validZone(digest.time_zone) || /^[+-]/.test(digest.time_zone)) {
    refuse('invalid_arguments', { field: 'digest.time_zone', reason: 'Choose a named time zone, such as America/New_York.' })
  }
  const local = { time: digest.time, time_zone: digest.time_zone }
  if (digest.frequency === 'daily') return { frequency: 'daily', ...local }
  if (!digest.weekday) refuse('invalid_arguments', { field: 'digest.weekday', reason: 'Choose a day for a weekly digest.' })
  return { frequency: 'weekly', ...local, weekday: digest.weekday }
}

const DAY = 86_400_000

function wallMinute(at: number, zone: string): number {
  const wall = wallClock(at, zone)
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute)
}

/** Take the first occurrence on a fall-back day. On a spring-forward day
 * move a skipped time forward by the clock change, keeping its minute. */
function deliveryMinute(local: number, zone: string): number {
  const candidates = [-DAY, DAY].map(delta => {
    const sample = local + delta
    return local - (wallMinute(sample, zone) - sample)
  })
  return Math.min(...candidates.filter(at => wallMinute(at, zone) >= local))
}

/** The next occurrence strictly after the given instant, in the saved zone. */
export function nextDigestAt(digest: DigestSchedule, after: number): number {
  const zone = digest.time_zone, wall = wallClock(after, zone)
  const [hour, minute] = digest.time.split(':').map(Number)
  const weekday = WEEKDAYS.indexOf(wall.weekday)
  const days = digest.frequency === 'weekly' ? (WEEKDAYS.indexOf(digest.weekday) - weekday + 7) % 7 : 0
  const local = Date.UTC(wall.year, wall.month - 1, wall.day + days, hour, minute)
  const at = deliveryMinute(local, zone)
  if (at > after) return at
  return deliveryMinute(local + (digest.frequency === 'weekly' ? 7 : 1) * DAY, zone)
}

interface Due { id: string; digest: string; digest_next_at: number; revision: number }

export async function deliverDueDigests(db: D1Database, now: number) {
  const due = (await db.prepare('SELECT id,digest,digest_next_at,revision FROM stump_watches WHERE digest_next_at<=? ORDER BY digest_next_at,id LIMIT 20')
    .bind(now).all<Due>()).results
  for (const watch of due) {
    const next = nextDigestAt(JSON.parse(watch.digest) as DigestSchedule, now)
    // The due slot and revision guard both writes, including concurrent ticks
    // or an edit or mute that lands between reading the schedule and this batch.
    await db.batch([
      db.prepare(`UPDATE stump_findings SET digest_at=?
        WHERE watch_id=? AND digest_at IS NULL AND backfill=0 AND state<>'dismissed' AND created_at<=?
        AND EXISTS (SELECT 1 FROM stump_watches WHERE id=? AND digest_next_at=? AND revision=?
          AND digest_started_at<=stump_findings.created_at
          AND (muted=0 OR muted_until<=?))`)
        .bind(now, watch.id, now, watch.id, watch.digest_next_at, watch.revision, now),
      db.prepare('UPDATE stump_watches SET digest_next_at=? WHERE id=? AND digest_next_at=? AND revision=?')
        .bind(next, watch.id, watch.digest_next_at, watch.revision),
    ])
  }
}

interface DigestRow {
  id: string; digest_at: number; title: string | null; text: string | null; url: string
  source: SourceKind; author: string | null; author_id: string | null; source_ref: string | null
}

export async function listDigests(db: D1Database, watchId: string): Promise<DigestView[]> {
  const rows = (await db.prepare(`SELECT id,digest_at,title,text,url,source,author,json_extract(raw,'$.author_id') AS author_id,
    json_extract(raw,'$.source_ref') AS source_ref FROM stump_findings WHERE watch_id=? AND state<>'dismissed' AND digest_at IN (
      SELECT DISTINCT digest_at FROM stump_findings WHERE watch_id=? AND state<>'dismissed' AND digest_at IS NOT NULL ORDER BY digest_at DESC LIMIT 10
    ) ORDER BY digest_at DESC,created_at,id`).bind(watchId, watchId).all<DigestRow>()).results
  const blocked = rows.length ? blockRefs(await blockedAuthors(db)) : []
  const digests = new Map<number, DigestView>()
  for (const row of rows) {
    if (isListedAuthor({ source: row.source, author: row.author ?? '', source_ref: row.source_ref ?? '', author_id: row.author_id ?? undefined }, blocked)) continue
    const digest = digests.get(row.digest_at) ?? { delivered_at: new Date(row.digest_at).toISOString(), findings: [] }
    digest.findings.push({ id: row.id, title: row.title || excerptTitle(row.text ?? '') || 'Open finding', url: row.url })
    digests.set(row.digest_at, digest)
  }
  return [...digests.values()]
}
