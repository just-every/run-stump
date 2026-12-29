// Which posts brought in from Buffer or another tool still wait for a person to confirm that
// it no longer holds them (STUMP-IMPORT-001). A queued post arrives paused with the import hold.
// A draft, or a post waiting for approval there, arrives as a draft and can go out from
// that tool just as well, so it waits for the same confirmation before it is scheduled or
// handed off. The confirmation stays on the draft through later edits; a later file that
// changes the post replaces it, so the post waits again.
import { refuse } from '../actions/refusals.ts'
import { heldForImport } from '../items/state.ts'
import { originOf, type Origin } from './origin.ts'

interface Row { id?: unknown; person_id?: unknown; state?: unknown; options?: unknown; hold?: unknown; venue_id?: unknown; flags?: unknown }
interface Options { source_cleared?: unknown }

/** The states an imported draft waits in. One that is on the schedule keeps its time. */
const DRAFT_STATES = ['draft', 'ready', 'held']
const optionsOf = (row: Row) => JSON.parse(String(row.options ?? '{}')) as Options

/** A post that was a draft or waited for approval in the old tool, and that nobody has confirmed is gone from there. */
export function waitingDraft(row: Row): boolean {
  if (!DRAFT_STATES.includes(String(row.state))) return false
  const options = optionsOf(row)
  return !options.source_cleared && row.id === originOf(options)?.draft
}

/** The old tool's post an item waits on, or null when it waits on none. */
export function waitingUpdate(row: Row): Origin | null {
  const origin = originOf(optionsOf(row))
  return origin && (waitingDraft(row) || row.state === 'paused' && heldForImport(row)) ? origin : null
}
const toolOf = (row: Row) => originOf(optionsOf(row))?.tool ?? 'Buffer'

/** An item's hold as every door shows it: a waiting draft reads as held by its import, unless something else holds it as well. */
export function shownHold(row: Row): Record<string, unknown> | null {
  if (typeof row.hold === 'string') {
    const hold = JSON.parse(row.hold) as Record<string, unknown> | null
    // A rule edit refreshes the blocking flag even on a draft already held.
    // Read the current explanation without changing the original hold or history.
    if (row.state !== 'held' || !hold?.rule || !row.venue_id || hold.venue_id !== row.venue_id || typeof row.flags !== 'string') return hold
    const flags = JSON.parse(row.flags) as Record<string, unknown>[]
    const current = flags.find(flag => flag.code === 'venue_rule' && flag.blocking === true && flag.venue_id === row.venue_id && flag.rule === hold.rule)
    if (typeof current?.reason !== 'string') return hold
    // Draft checks use a reason code. A hold imposed by a rule edit uses prose.
    return { ...hold, reason: hold.reason === hold.rule ? hold.reason : current.reason, detail: current.reason, source_url: current.source_url ?? null }
  }
  return waitingDraft(row) ? { owner_id: row.person_id, kind: 'import', next_attempt_at: null,
    reason: `Imported from ${toolOf(row)} as a draft. Remove it from ${toolOf(row)}, then confirm that here before it is scheduled, so it never posts twice.` } : null
}

/** Refuses to schedule or hand off an imported post until release_import has confirmed its removal from the old tool. */
export function refuseWaiting(row: Row): void {
  const draft = waitingDraft(row)
  if (!draft && !heldForImport(row)) return
  const hold = shownHold(row), clearance = hold?.clearance as { id?: string } | undefined
  refuse('held', { item_id: row.id, reason: 'import', from: toolOf(row), release: { tool: 'stump.calendar.plan', action: 'release_import' }, clearance_id: clearance?.id ?? null,
    detail: draft ? `${toolOf(row)} can still post this one. A person confirms it is gone from there before it is scheduled here.` : hold?.reason ?? null })
}
