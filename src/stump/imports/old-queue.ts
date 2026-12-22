// Which posts brought in from Buffer still wait for a person to confirm that Buffer no
// longer holds them (STUMP-IMPORT-001). A queued post arrives paused with the import hold.
// A draft, or a post waiting for approval there, arrives as a draft and can go out from
// Buffer just as well, so it waits for the same confirmation before it is scheduled or
// handed off. The confirmation stays on the draft through later edits; a later file that
// changes the post replaces it, so the post waits again.
import { refuse } from '../actions/refusals.ts'
import { heldForImport } from '../items/state.ts'
import { draftTargetId } from '../lib/imports/buffer.ts'
import { bufferId } from './social-targets.ts'

interface Row { id?: unknown; person_id?: unknown; state?: unknown; options?: unknown; hold?: unknown }
interface Options { imported_from?: string; buffer_update_id?: string; source_cleared?: unknown }

/** The states an imported draft waits in. One that is on the schedule keeps its time. */
const DRAFT_STATES = ['draft', 'ready', 'held']
const optionsOf = (row: Row) => JSON.parse(String(row.options ?? '{}')) as Options

/** A post that was a draft or waited for approval in Buffer, and that nobody has confirmed is gone from there. */
export function waitingDraft(row: Row): boolean {
  if (!DRAFT_STATES.includes(String(row.state))) return false
  const { imported_from, buffer_update_id, source_cleared } = optionsOf(row)
  return imported_from === 'buffer' && typeof buffer_update_id === 'string' && !source_cleared && row.id === bufferId(draftTargetId(buffer_update_id))
}

/** The id Buffer gave the post an item waits on, or null when it waits on none. */
export function waitingUpdate(row: Row): string | null {
  const { imported_from, buffer_update_id } = optionsOf(row)
  if (imported_from !== 'buffer' || typeof buffer_update_id !== 'string') return null
  return waitingDraft(row) || row.state === 'paused' && heldForImport(row) ? buffer_update_id : null
}

/** An item's hold as every door shows it: a waiting draft reads as held by its import, unless something else holds it as well. */
export function shownHold(row: Row): Record<string, unknown> | null {
  if (typeof row.hold === 'string') return JSON.parse(row.hold) as Record<string, unknown> | null
  return waitingDraft(row) ? { owner_id: row.person_id, kind: 'import', next_attempt_at: null,
    reason: 'Imported from Buffer as a draft. Remove it from Buffer, then confirm that here before it is scheduled, so it never posts twice.' } : null
}

/** Refuses to schedule or hand off an imported post until release_import has confirmed its removal from Buffer. */
export function refuseWaiting(row: Row): void {
  const draft = waitingDraft(row)
  if (!draft && !heldForImport(row)) return
  const hold = shownHold(row), clearance = hold?.clearance as { id?: string } | undefined
  refuse('held', { item_id: row.id, reason: 'import', release: { tool: 'stump.calendar.plan', action: 'release_import' }, clearance_id: clearance?.id ?? null,
    detail: draft ? 'Buffer can still post this one. A person confirms it is gone from there before it is scheduled here.' : hold?.reason ?? null })
}
