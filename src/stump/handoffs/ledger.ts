// A named poster can add or correct their account of the text on the recorded
// link. Each change stays alongside the earlier receipt in the ledger.
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { LedgerVersion } from '../ledger/entry.ts'
import { one } from '../ledger/query.ts'
import { reviseLedger } from '../ledger/record.ts'
import { recordedDisclosure } from './disclosure.ts'
import type { HandoffRow } from './model.ts'

function wasAttested(versions: LedgerVersion[], text: string): boolean {
  return versions.some(version => version.text === text && (version.fields.handoff_text as { source?: string } | undefined)?.source === 'person')
}

export async function attestPostedText(ctx: ActionContext, handoff: HandoffRow, text: string, attested: boolean) {
  const id = handoff.ledger_id!
  const { row, entry, versions } = await one(ctx, id)
  if (!entry.handoff_proof || row.handoff_id !== handoff.id || row.person_id !== handoff.person_id || row.url !== handoff.url || entry.state !== 'posted') {
    refuse('conflict', { entry_id: id, reason: 'The ledger no longer has an active receipt for this link.' })
  }
  const source = entry.handoff_proof.text.source
  if (source === 'network' && entry.text === text) return false
  if (wasAttested(versions, text)) return false
  if (source === 'network') refuse('text_conflict', { entry_id: id, reason: 'The ledger has text read from the network for this post.' })
  if (handoff.attestation_required === 1 && !attested) {
    refuse('attestation_required', { handoff_id: handoff.id, rule: 'D-8', reason: 'Attest that the words you posted are your own.' })
  }
  await recordedDisclosure(ctx.db, handoff, text, 'own_words', entry.network, ctx.now())
  const note = entry.text === null ? 'Posted text supplied by the poster' : 'Posted text corrected by the poster'
  const proof = { source: 'person' as const, person_id: ctx.person.id, ...(attested ? { own_words_attested: true } : {}) }
  if (!await reviseLedger(ctx.db, row, versions, { changes: { text }, evidence: { handoff_text: proof },
    note, person_id: ctx.person.id, agent_id: null, now: ctx.now() })) {
    const latest = await one(ctx, id)
    if (latest.entry.state === 'posted' && latest.entry.url === handoff.url && wasAttested(latest.versions, text)) return false
    refuse('revision_conflict', { entry_id: id })
  }
  ctx.emit('ledger.corrected', `stump://ledger/${id}`, { fields: ['text'] })
  return true
}
