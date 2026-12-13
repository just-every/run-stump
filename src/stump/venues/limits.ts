// A venue's shared limit: how often the company as a whole may post there,
// across every product and person (STUMP-VENUE-003.4, .6). Usage is counted
// live from what is scheduled, handed off and on the ledger, so cancelling an
// item frees its place at once.
import { refuse } from '../actions/refusals.ts'
import { moveItem, type ItemState, type Mover } from '../items/state.ts'
import { limitOf, rulesOf, type SharedLimit, type VenueRow } from './model.ts'
import { periodOf } from './period.ts'
import { holdFor, type ItemAtVenue } from './rules.ts'

const DAY = 86_400_000

// Scheduled and going-out items hold a place; posted ones count through their ledger entry.
const PLACED: readonly ItemState[] = ['scheduled', 'posting', 'paused', 'uncertain']

export interface Counted { kind: 'item' | 'handoff' | 'ledger'; id: string; at: string }

const PLACEMENTS = `WITH placement(venue,start_at,end_at,except_id,states) AS (VALUES (?,?,?,?,?)),
  counted AS (
    SELECT 'item' AS kind,id,scheduled_at AS at FROM stump_items,placement
      WHERE venue_id=venue AND state IN (SELECT value FROM json_each(states)) AND scheduled_at>=start_at AND scheduled_at<end_at AND id IS NOT except_id
    UNION ALL SELECT 'handoff',id,due_at FROM stump_handoffs,placement
      WHERE venue_id=venue AND state IN ('open','join_first') AND due_at>=start_at AND due_at<end_at
    UNION ALL SELECT 'ledger',id,posted_at FROM stump_ledger,placement
      WHERE venue_id=venue AND state='posted' AND route IN ('published','handed_off') AND posted_at>=start_at AND posted_at<end_at
        AND (item_id IS NULL OR item_id IS NOT except_id)
  )`
const placementArgs = (venueId: string, window: { start: number; end: number }, except: string | null) =>
  [venueId, window.start, window.end, except, JSON.stringify(PLACED)]

/** What counts against the limit in one period, apart from `except` (an item being placed). */
export async function counted(db: D1Database, venueId: string, window: { start: number; end: number }, except: string | null = null): Promise<Counted[]> {
  const rows = (await db.prepare(`${PLACEMENTS} SELECT * FROM counted ORDER BY at,id`)
    .bind(...placementArgs(venueId, window, except)).all<{ kind: Counted['kind']; id: string; at: number }>()).results
  return rows.map(row => ({ kind: row.kind, id: row.id, at: new Date(row.at).toISOString() }))
}

/** The hand-off states that reserve an existing variant for a single delivery. */
const RESERVED_HANDOFFS = "('open','join_first','held','posted')"

// A facts-only brief links its source variant in the prepared history. Only
// the variant whose words are actually handed over belongs in item_id.
export const variantReservation = `SELECT h.id FROM stump_handoffs h
  LEFT JOIN stump_handoff_history history ON history.handoff_id=h.id AND history.action='prepared'
  WHERE h.state IN ${RESERVED_HANDOFFS} AND (h.item_id=? OR json_extract(history.detail,'$.source_item_id')=?)`

export function placementGuard(venue: Pick<VenueRow, 'id' | 'shared_limit'>, at: number, itemId: string | null, handoffId: string | null = null) {
  const limit = limitOf(venue)
  return {
    sql: `EXISTS (SELECT 1 FROM stump_venues WHERE id=? AND shared_limit IS ?)${limit ? ` AND (${PLACEMENTS} SELECT COUNT(*) FROM counted WHERE kind<>'handoff' OR id IS NOT ?)<?` : ''}`,
    values: [venue.id, venue.shared_limit, ...(limit ? [...placementArgs(venue.id, periodOf(at, limit.per), itemId), handoffId, limit.posts] : [])],
  }
}

/** A calendar write and a hand-off cannot both reserve the same variant. */
export function sharedLimitGuard(venue: VenueRow, at: number, itemId: string) {
  const capacity = placementGuard(venue, at, itemId)
  return {
    sql: `${capacity.sql} AND EXISTS(SELECT 1 FROM stump_venues WHERE id=? AND revision=?)
      AND NOT EXISTS(${variantReservation})`,
    values: [...capacity.values, venue.id, venue.revision, itemId, itemId],
  }
}

export interface Usage { limit: SharedLimit | null; window: { start: string; end: string } | null; used: number; counted: Counted[]; open: boolean; next_open_at: string | null }

/** The limit's use in the period holding `at`, and when the next post is allowed. */
export async function usage(db: D1Database, venue: Pick<VenueRow, 'id' | 'shared_limit'>, at: number, except: string | null = null): Promise<Usage> {
  const limit = limitOf(venue)
  if (!limit) return { limit: null, window: null, used: 0, counted: [], open: true, next_open_at: null }
  let window = periodOf(at, limit.per)
  const first = await counted(db, venue.id, window, except)
  const result = { limit, window: { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString() }, used: first.length, counted: first }
  if (first.length < limit.posts) return { ...result, open: true, next_open_at: new Date(Math.max(at, window.start)).toISOString() }
  if (limit.posts <= 0) return { ...result, open: false, next_open_at: null }
  // The first later period with room, looking a year ahead.
  for (let step = 0; step < 400; step++) {
    window = periodOf(window.end, limit.per)
    if ((await counted(db, venue.id, window, except)).length < limit.posts) return { ...result, open: false, next_open_at: new Date(window.start).toISOString() }
    if (window.start - at > 366 * DAY) break
  }
  return { ...result, open: false, next_open_at: null }
}

/**
 * The hold an item placed at this venue at `at` meets, if the shared limit is
 * full in that period: the rule and the next open date (STUMP-VENUE-003.4, D-3).
 * The scheduling path calls this before it schedules an item at a venue.
 */
export async function sharedLimitHold(db: D1Database, venue: VenueRow, at: number, itemId: string | null) {
  if (itemId) {
    const reserved = await db.prepare(`${variantReservation} LIMIT 1`).bind(itemId, itemId).first<{ id: string }>()
    if (reserved) refuse('delivery_reserved', { item_id: itemId, handoff_id: reserved.id })
    const item = await db.prepare('SELECT text,parts,reply_to,options FROM stump_items WHERE id=?').bind(itemId)
      .first<Pick<ItemAtVenue, 'text' | 'parts' | 'reply_to' | 'options'>>()
    const hold = item && holdFor(venue, { ...item, account_id: 'publishing' }, at)
    // Legacy venues with no posting record still use the scheduler's existing draft checks.
    if (hold && (hold.rule !== 'posting' || hold.source_url || rulesOf(venue).posting)) refuse('venue_rule', { venue_id: venue.id, ...hold })
  }
  const use = await usage(db, venue, at, itemId)
  if (use.open || !use.limit) return null
  const per = use.limit.per, posts = use.limit.posts
  return { rule: 'shared_limit' as const, venue_id: venue.id, reason: `${venue.name} takes ${posts} post${posts === 1 ? '' : 's'} a ${per} from the whole company, and this ${per} is full.`, next_open_at: use.next_open_at }
}

/**
 * After a limit changes, scheduled items beyond it in any period are held with
 * the next open date, earliest first keeping their places.
 */
export async function holdOverLimit(db: D1Database, venue: VenueRow, mover: Mover): Promise<D1PreparedStatement[]> {
  const limit = limitOf(venue)
  if (!limit) return []
  const items = (await db.prepare("SELECT id,state,scheduled_at FROM stump_items WHERE venue_id=? AND state='scheduled' AND scheduled_at IS NOT NULL ORDER BY scheduled_at,id")
    .bind(venue.id).all<{ id: string; state: ItemState; scheduled_at: number }>()).results
  const statements: D1PreparedStatement[] = [], placed = new Map<number, number>(), over: typeof items = []
  for (const item of items) {
    const window = periodOf(item.scheduled_at, limit.per)
    // Places already taken in the period by hand-offs and posts, counted once per period.
    if (!placed.has(window.start)) placed.set(window.start, (await counted(db, venue.id, window)).filter(entry => entry.kind !== 'item').length)
    const used = placed.get(window.start)!
    if (used >= limit.posts) over.push(item)
    else placed.set(window.start, used + 1)
  }
  for (const item of over) {
    const use = await usage(db, venue, item.scheduled_at, item.id)
    const next = use.next_open_at
    statements.push(...moveItem(mover, item, 'held', `${venue.name}: shared limit of ${limit.posts} a ${limit.per} is full`, {
      hold: JSON.stringify({ owner_id: mover.person?.id ?? null, reason: `${venue.name}'s shared limit is full.`, rule: 'shared_limit', venue_id: venue.id, next_attempt_at: next }),
    }))
  }
  return statements
}
