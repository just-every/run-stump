// What holds a hand-off at its venue (D-3): a venue rule that forbids it now,
// read from the rules as they are, or the company's shared limit there being
// full in its due period (STUMP-VENUE-003.4), held with the next open date, or
// a draft that nearly repeats what the company queued or posted (STUMP-TRUTH-004),
// held with the matches until a rewrite clears the drafting check's flag.
import { answerReview } from '../drafting/answer.ts'
import { CHANGE_WINDOW, type DuplicateMatch } from '../drafting/duplicates.ts'
import { usage } from '../venues/limits.ts'
import { type SharedLimit, type VenueRow } from '../venues/model.ts'
import { holdFor, routesFor } from '../venues/rules.ts'
import { revisionFor, withdrawn, type HandoffRow, type Hold } from './model.ts'

export interface RuleHold extends Pick<Hold, 'next_open_at' | 'matches' | 'window_days' | 'change_window'> { rule: string; reason: string; source_url: string | null }

/** The rule a near-duplicate hold names: the drafting check's own (STUMP-TRUTH-004). */
export const DUPLICATE_RULE = 'STUMP-TRUTH-004'

/**
 * The hold a draft's blocking near_duplicate flag puts on its hand-off, naming
 * the matches and the company's window, or null when the draft check found none
 * (STUMP-TRUTH-004.1). The same flags a rewrite clears release it.
 */
export function duplicateHold(flags: ReadonlyArray<{ code: string; blocking?: unknown; matches?: unknown; window_days?: unknown }>): RuleHold | null {
  const flag = flags.find(entry => entry.code === 'near_duplicate' && entry.blocking === true)
  if (!flag) return null
  const matches = Array.isArray(flag.matches) ? flag.matches as DuplicateMatch[] : []
  const named = matches.map(match => match.url ?? `${match.kind === 'ledger' ? 'ledger entry' : 'queued item'} ${match.id}`)
  return { rule: DUPLICATE_RULE, reason: `The draft nearly repeats ${named.join(', ') || 'an earlier post'}. Rewrite it to clear the hold.`, source_url: null, matches,
    window_days: Number(flag.window_days), change_window: CHANGE_WINDOW }
}

/** The near-duplicate hold the hand-off's draft item carries now, from the flags its last check stored. */
export async function draftDuplicateHold(db: D1Database, itemId: string | null): Promise<RuleHold | null> {
  if (!itemId) return null
  const row = await db.prepare('SELECT flags FROM stump_items WHERE id=?').bind(itemId).first<{ flags: string }>()
  return row ? duplicateHold(JSON.parse(row.flags) as Array<{ code: string }>) : null
}

/** The venue rule that forbids this hand-off now, if any. */
export function ruleHold(venue: VenueRow, handoff: { draft_text: string | null; thread_url: string | null; due_at?: number | null }, demoUrl?: string, reviewedAnswer = false): RuleHold | null {
  const answer = routesFor(venue)
  if (!answer.routes.length) {
    const closed = answer.reasons[0]!
    return { rule: closed.rule ?? 'status', reason: `${venue.name}: ${closed.because}`, source_url: closed.source_url ?? null }
  }
  // A generated draft where the venue no longer takes AI-written text waits for the person's own words.
  if (handoff.draft_text !== null && !answer.routes.includes('handoff_draft')) {
    const reason = answer.reasons.find(entry => entry.route === 'handoff_draft')!
    return { rule: 'ai_text', reason: `${venue.name}: ${reason.because} The draft cannot be posted there.`, source_url: reason.source_url ?? null }
  }
  return holdFor(venue, { account_id: null, text: handoff.draft_text ?? demoUrl ?? null, parts: null, reply_to: null,
    options: JSON.stringify({ thread_url: handoff.thread_url }) }, handoff.due_at, reviewedAnswer)
}

export function fullPeriodHold(venue: VenueRow, { posts, per }: SharedLimit, next: string | null): RuleHold {
  return { rule: 'shared_limit', reason: `${venue.name} takes ${posts} post${posts === 1 ? '' : 's'} a ${per} from the whole company, and this ${per} is full.`,
    source_url: null, next_open_at: next }
}

/**
 * The shared-limit hold a hand-off due at `at` meets, if the company's limit at
 * the venue is full in that period apart from the hand-off itself: the rule, the
 * reason and the first later period with room. Null when there is room.
 */
export async function limitHold(db: D1Database, venue: VenueRow, at: number, self: string | null): Promise<RuleHold | null> {
  const use = await usage(db, venue, at)
  if (!use.limit) return null
  const others = use.counted.filter(entry => !(entry.kind === 'handoff' && entry.id === self))
  if (others.length < use.limit.posts) return null
  return fullPeriodHold(venue, use.limit, use.next_open_at)
}

export const ruleHoldJson = (hold: RuleHold, now: number) => JSON.stringify({ kind: 'rule', reason: hold.reason, rule: hold.rule, source_url: hold.source_url, by: null, by_name: null, agent: null,
  review_at: null, at: new Date(now).toISOString(), ...(hold.next_open_at !== undefined ? { next_open_at: hold.next_open_at } : {}), ...(hold.matches ? { matches: hold.matches, window_days: hold.window_days, change_window: hold.change_window } : {}) } satisfies Hold)

// Only a hand-off prepared with this decision may use it. An unrelated
// reservation or a later review cannot silently reopen a held hand-off.
export async function currentRuleHold(db: D1Database, venue: VenueRow, row: HandoffRow, now: number, demoUrl?: string) {
  const hold = ruleHold(venue, row, demoUrl)
  if (row.item_id && !row.answer_review_id && !hold) {
    const revision = await revisionFor(db, row.id)
    if (revision !== null) {
      const reason = withdrawn(revision, await db.prepare('SELECT revision FROM stump_items WHERE id=?').bind(row.item_id).first<number>('revision'))
      if (reason) return { rule: 'draft_revision', reason, source_url: null }
    }
  }
  if (!row.answer_review_id || !row.item_id || !row.draft_text || row.route !== 'handoff_draft') return hold
  const item = await db.prepare('SELECT * FROM stump_items WHERE id=?').bind(row.item_id).first()
  const review = item && await answerReview(db, venue, item, now)
  if (review?.status !== 'noncommercial' || review.decision?.id !== row.answer_review_id || review.context.question !== row.thread_url
    || item?.person_id !== row.person_id || item.product_id !== row.product_id || item.text !== row.draft_text) {
    if (hold && hold.rule !== 'self_promotion') return hold
    return { rule: 'self_promotion', reason: 'This answer review no longer applies. Check the saved answer and venue again.', source_url: hold?.source_url ?? null }
  }
  return ruleHold(venue, row, demoUrl, true)
}
