import type { DraftHandoff } from '../../drafting/records.ts'
import { EDITORS, type Role } from '../../people/roles.ts'
import type { Team } from '../../ui/types.ts'

type Venue = { id: string; name: string; routes: string[]; archived: boolean; status?: string; excluded?: unknown }
type Person = { id: string; role: string }
type Draft = { id: string; revision: number; person_id?: unknown; product_id: unknown; handoff?: DraftHandoff }

export const takesDraft = (venue: Venue) => !venue.archived && !venue.excluded && venue.status !== 'excluded'
  && venue.routes.includes('handoff_draft') && !venue.routes.includes('publish')

export function canPrepare(person: Person, forId: unknown) {
  return EDITORS.includes(person.role as Role) || person.role === 'contributor' && person.id === forId
}

/** Compose and the plan open the same venue form. The URL pins the revision
 * on screen so a save in another tab cannot silently change the selection. */
export function SavedDraft({ draft, venue, team, person, busy }: {
  draft: Draft; venue?: Venue; team: Team; person: Person; busy: boolean
}) {
  const { handoff, id, revision } = draft
  if (!handoff && (!venue || !takesDraft(venue))) return null
  const member = team.items.find(entry => entry.id === draft.person_id)
  function nextStep() {
    if (handoff) {
      const changed = handoff.item_revision !== null && handoff.item_revision !== revision
      return <>
        {changed ? <p className="st-error">Hand-off withdrawn. It covered revision {handoff.item_revision}.</p>
          : handoff.state !== 'posted' && handoff.item_revision ? <p className="st-note">Saving a new revision withdraws this hand-off.</p> : null}
        <a className="st-quiet-link" href={`/app/handoffs/${encodeURIComponent(handoff.id)}`}>Open hand-off</a>
      </>
    }
    if (!venue || !canPrepare(person, draft.person_id)) return null
    if (member?.status !== 'active' || member.role === 'viewer') return <p className="st-note">This person cannot post here.</p>
    if (!draft.product_id) return <p className="st-note">Choose a product to hand off this draft.</p>
    if (busy) return <p className="st-note">Finish editing before handing off.</p>
    return <a className="st-quiet-link" href={`/app/venues/${encodeURIComponent(venue.id)}?item=${encodeURIComponent(id)}&revision=${revision}`}>Hand off saved draft</a>
  }
  return <div className="st-panel" style={{ overflowWrap: 'anywhere' }}>
    <strong>{member?.display_name ?? 'Former teammate'}{venue ? ` · ${venue.name}` : ''}</strong>
    <div className="st-meta">Draft {id} · Revision {revision}</div>
    {nextStep()}
  </div>
}
