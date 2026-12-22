// What Compose says after a save: that it is saved and, when the save took posts
// off the schedule or out of ready, that they are drafts again.
import { when } from '../ui/kit.tsx'
import type { AfterSave } from './after-save.ts'

export function savedNote(changes: ReadonlyArray<AfterSave | undefined>): string {
  const moved = changes.filter((change): change is AfterSave => !!change && change.from !== change.to)
  const timed = moved.filter(change => change.was_scheduled_at !== null && change.from !== 'failed')
  if (timed.length === 1) return `Saved. This post was due ${when(timed[0]!.was_scheduled_at)} and is off the schedule now. Schedule it again when it is ready.`
  if (timed.length) return `Saved. ${timed.length} posts came off the schedule. Schedule them again when they are ready.`
  return moved.some(change => change.from === 'ready') ? 'Saved. It is a draft again: mark it ready or schedule it when you are done.' : 'Saved'
}
