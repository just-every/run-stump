// What a save did to where a post stood, in the answer to that save. A new
// revision needs a new decision (STUMP-SURFACE-009, D-2), so saving a post that
// was scheduled takes it off the schedule: whoever saved it is told, with the
// time it had and the step that puts it back.
import type { ItemState } from '../items/state.ts'
import { originOf } from '../imports/origin.ts'
import { iso, parse, type Row } from './records.ts'

export interface AfterSave {
  item_id: string; from: ItemState; to: ItemState
  /** The time it had before the save, when it had one. */
  was_scheduled_at: string | null; time_zone: string | null
  message: string; next: string
}

const WAS: Partial<Record<ItemState, string>> = { ready: 'was marked ready', scheduled: 'was scheduled', paused: 'was paused with its time kept', failed: 'had failed to go out' }

/** The change a save made besides the words, or null when the post stands where it stood. */
export function afterSave(row: Row, to: ItemState, now: number): AfterSave | null {
  const from = row.state as ItemState, at = typeof row.scheduled_at === 'number' ? row.scheduled_at : null
  const stands = { item_id: String(row.id), from, to, was_scheduled_at: iso(at), time_zone: (row.time_zone as string | null) ?? null }
  if (parse<{ clearance?: unknown } | null>(row.hold, null)?.clearance) return { ...stands,
    message: `The recorded removal from ${originOf(parse(row.options, {}))?.tool ?? 'Buffer'} covered the version before this save, so it no longer counts. The post still waits.`,
    next: 'Ask an editor to record the removal again for this version, then call stump.calendar.plan release_import with the new hold.clearance.id.' }
  const was = WAS[from]
  if (from === to || !was) return null
  // Marked ready and never given a time: nobody decided to send it, so the way back is ready, not a schedule.
  if (from === 'ready' && at === null) return { ...stands,
    message: `Saved as a new revision. The post was marked ready and is now ${to === 'held' ? 'held' : 'a draft'}.`,
    next: `${to === 'held' ? 'Clear what hold names first. ' : ''}When its checks pass, mark it ready again with stump.drafts.revise mark_ready. It was not on the schedule.` }
  const timed = at !== null && from !== 'failed'
  const time = at === null ? '' : at > now ? ` at ${iso(at)}, the time it had, or at another time` : ` at a new time (${iso(at)} has passed)`
  return { ...stands,
    message: `Saved as a new revision. The post ${was}${timed ? ` for ${iso(at)}` : ''} and is now ${to === 'held' ? 'held' : 'a draft'}, so it will not go out${timed ? ' at that time' : ''} until it is scheduled again.`,
    next: `${to === 'held' ? 'Clear what hold names first. ' : ''}When its checks pass, schedule it again with stump.items.schedule (action schedule, with item_id, account_id and at)${time}. If the account needs sign-off, submit this revision first with stump.drafts.revise submit.` }
}
