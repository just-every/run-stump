// What a near-duplicate says wherever it is met (STUMP-TRUTH-004): the earlier
// posts and their dates, the company's window, and the setting that changes it.
import { EDITORS } from '../people/roles.ts'

export interface DuplicateMatch {
  id: string; kind: 'item' | 'ledger'; score: number; url: string | null; handoff_id?: string
  /** When the earlier one went out, or is due out; neither when it only waits. */
  posted_at?: string; scheduled_at?: string
}

/** The days the window may be set to; 30 until someone changes it. */
export const WINDOW_DAYS = { minimum: 1, maximum: 365 } as const
/** The company-wide setting behind the hold, and who may change it. */
export const CHANGE_WINDOW = { tool: 'stump.drafts.check', action: 'set_duplicate_window', days: WINDOW_DAYS, roles: EDITORS } as const

/** The earlier posts by link or record id, each with its date, and the window they fall in. */
export function repeats(matches: readonly DuplicateMatch[], windowDays: unknown) {
  const named = matches.map(match => {
    const when = match.posted_at ? `posted ${match.posted_at.slice(0, 10)}` : match.scheduled_at ? `due ${match.scheduled_at.slice(0, 10)}` : 'not sent yet'
    return `${match.url ?? `${match.kind === 'ledger' ? 'ledger entry' : 'item'} ${match.id}`} (${when})`
  })
  return `${named.join(', ') || 'an earlier post'}, inside the company's ${String(windowDays)}-day window`
}

/** The step that changes the window, as an agent calls it. */
export const changeWindow = `An owner, admin or editor can change the window for the whole company with ${CHANGE_WINDOW.tool} ${CHANGE_WINDOW.action} (days, ${WINDOW_DAYS.minimum} to ${WINDOW_DAYS.maximum})`
