// What a near-duplicate says wherever it is met (STUMP-TRUTH-004): the earlier
// posts and their dates, the company's window, and the setting that changes it.
import { EDITORS } from '../people/roles.ts'

export interface DuplicateMatch {
  id: string; kind: 'item' | 'ledger'; score: number; url: string | null; handoff_id?: string
  /** When the earlier one went out, or is due out; neither when it only waits. */
  posted_at?: string; scheduled_at?: string
  /** The network never confirmed it, so it may be up already. */
  uncertain?: true
  /** Days between the two posts, once both have a time. */
  days_apart?: number
}

/** The days the window may be set to; 30 until someone changes it. */
export const WINDOW_DAYS = { minimum: 1, maximum: 365 } as const
/** The company-wide setting behind the hold, and who may change it. */
export const CHANGE_WINDOW = { tool: 'stump.drafts.check', action: 'set_duplicate_window', days: WINDOW_DAYS, roles: EDITORS } as const

const when = (match: DuplicateMatch) =>
  match.uncertain ? 'may already be posted' : `${match.posted_at ? `posted ${match.posted_at.slice(0, 10)}` : match.scheduled_at ? `due ${match.scheduled_at.slice(0, 10)}`
    : match.kind === 'ledger' ? 'already recorded' : 'not sent yet'}${match.days_apart === undefined ? '' : `, ${match.days_apart} days apart`}`

/** A post still due is let go by another time for this one; the window itself matters once both have a time, or the earlier one is out. */
const windowMatters = (matches: readonly DuplicateMatch[]) => matches.some(match => !match.scheduled_at || match.days_apart !== undefined)
const waitsForTime = (matches: readonly DuplicateMatch[]) => matches.some(match => (match.scheduled_at || match.posted_at) && match.days_apart === undefined && !match.uncertain)

/** The earlier posts by link or record id, each with its date, and the window they fall in. */
export function repeats(matches: readonly DuplicateMatch[], windowDays: unknown) {
  const named = matches.map(match => `${match.url ?? `${match.kind === 'ledger' ? 'ledger entry' : 'item'} ${match.id}`} (${when(match)})`)
  return `${named.join(', ') || 'an earlier post'}${windowMatters(matches) ? `, inside the company's ${String(windowDays)}-day window` : ''}`
}

/** The way on when the earlier post was wrong and this one corrects it; nothing where the earlier one has not gone out. */
export const takeDown = (matches: readonly DuplicateMatch[], then: string) => matches.some(match => match.posted_at)
  ? ` If the earlier post is wrong and this corrects it, get that one down first: find its entry with stump.ledger.search and call stump.ledger.correct mark_removed. That deletes a post Stump published from a company account; anywhere else it only records the removal, so have its poster take it down before you record it. Then ${then}.` : ''

/** The step that changes the window, as an agent calls it, and what to do `then`; nothing where the window does not matter. A post meant to come round again passes at a time further from the others than the window. */
export const changeWindow = (matches: readonly DuplicateMatch[], then: string) => (waitsForTime(matches)
  ? ' If it is meant to come round again, the same words pass at a time further from these than the window: schedule it as it is with stump.items.schedule and that time.' : '') + (windowMatters(matches)
  ? ` An owner, admin or editor can change the window for the whole company with ${CHANGE_WINDOW.tool} ${CHANGE_WINDOW.action} (days, ${WINDOW_DAYS.minimum} to ${WINDOW_DAYS.maximum}), then ${then}.` : '')
