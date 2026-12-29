import { useId, useState } from 'react'
import { composeTone, toneLabel } from '../../drafting/drafts-list.ts'
import type { DraftHandoff } from '../../drafting/records.ts'
import type { ToneReview, ToneStatus } from '../../drafting/tone.ts'
import { EDITORS, type Role } from '../../people/roles.ts'
import { runAction } from '../../ui/api.ts'
import { Outcome, useRun, when } from '../../ui/kit.tsx'
import type { Team } from '../../ui/types.ts'

type Venue = { id: string; name: string; routes: string[]; archived: boolean; status?: string; excluded?: unknown }
type Person = { id: string; role: string }
type Draft = { id: string; revision: number; person_id?: unknown; product_id: unknown; handoff?: DraftHandoff
  tone_status?: ToneStatus; tone_reviews?: ToneReview[] }

export const takesDraft = (venue: Venue) => !venue.archived && !venue.excluded && venue.status !== 'excluded'
  && venue.routes.includes('handoff_draft') && !venue.routes.includes('publish')

export function canPrepare(person: Person, forId: unknown) {
  return EDITORS.includes(person.role as Role) || person.role === 'contributor' && person.id === forId
}

/** Compose and the plan open the same venue form. The URL pins the revision
 * on screen so a save in another tab cannot silently change the selection. */
export function SavedDraft({ draft, venue, team, person, busy, refresh }: {
  draft: Draft; venue?: Venue; team: Team; person: Person; busy: boolean; refresh?(): Promise<void>
}) {
  const { busy: saving, message, run } = useRun()
  const [comment, setComment] = useState('')
  const { handoff, id, revision, tone_status: status, tone_reviews: reviews } = draft
  const refreshHint = useId()
  const latest = reviews?.at(-1)
  const current = latest?.revision === revision ? latest : null
  const earlier = current ? reviews?.slice(0, -1) : reviews
  const held = status && status !== 'released'
  if (!handoff && !status && (!venue || !takesDraft(venue))) return null
  const member = team.items.find(entry => entry.id === draft.person_id)
  const editor = EDITORS.includes(person.role as Role)
  const canDecide = editor && current && ![current.saved_by, current.requested_by].includes(person.id)
  const writer = canPrepare(person, draft.person_id)
  const disabled = busy || saving
  const name = (id: string) => team.items.find(p => p.id === id)?.display_name ?? 'Former teammate'

  async function change(action: 'request_tone_review' | 'decide_tone' | 'release_tone', decision?: string) {
    if (!refresh || disabled) return
    await run(async () => {
      try {
        await runAction('stump.drafts.revise', {
          action, item_id: id, revision, expected_revision: revision, idempotency_key: crypto.randomUUID(),
          ...(action === 'request_tone_review' ? {} : { review_id: current?.id }), ...(decision ? { decision, comment } : {}),
        })
      } finally { await refresh() }
    })
  }

  function review(entry: ToneReview) {
    const request = entry.saved_by === entry.requested_by && !entry.agent_id
      ? `${name(entry.saved_by)} saved these words and requested review`
      : `Saved by ${name(entry.saved_by)} · Review requested by ${name(entry.requested_by)}`
    return <div key={entry.id} className="st-variant-review">
      <strong>Revision {entry.revision}</strong>
      <div className="st-meta">{request}{entry.agent_id ? ' through an agent' : ''} · {when(entry.requested_at)}</div>
      <blockquote style={{ whiteSpace: 'pre-wrap', marginInline: 0 }}>{entry.text}</blockquote>
      {entry.reviewer_id ? <>
        <strong>{entry.decision === 'approved' ? 'Approved' : 'Changes requested'} by {name(entry.reviewer_id)} · {when(entry.decided_at)}</strong>
        <p style={{ whiteSpace: 'pre-wrap' }}>{entry.comment}</p>
      </> : null}
      {entry.released_by ? <p className="st-meta">Released by {name(entry.released_by)} · {when(entry.released_at)}</p> : null}
    </div>
  }

  function nextStep() {
    if (handoff) {
      const changed = handoff.state !== 'posted' && (handoff.item_revision === null ? revision > 1 : handoff.item_revision !== revision)
      return <>
        {changed ? <p className="st-error">Hand-off withdrawn. {handoff.item_revision === null
          ? 'No draft revision was recorded.' : `It covered revision ${handoff.item_revision}.`}
          {' '}Check with the member. If nothing went out, skip that hand-off before {held ? 'requesting a new tone review' : 'preparing this revision'}.</p>
          : handoff.state !== 'posted' ? <p className="st-note">Saving a new revision withdraws this hand-off.</p> : null}
        <a className="st-quiet-link" href={`/app/handoffs/${encodeURIComponent(handoff.id)}`}>Open hand-off</a>
      </>
    }
    if (held || !venue || !takesDraft(venue) || !writer) return null
    if (member?.status !== 'active' || member.role === 'viewer') return <p className="st-note">This person cannot post here.</p>
    if (!draft.product_id) return <p className="st-note">Choose a product to hand off this draft.</p>
    if (disabled) return <p className="st-note">Finish editing before handing off.</p>
    return <a className="st-quiet-link" href={`/app/venues/${encodeURIComponent(venue.id)}?item=${encodeURIComponent(id)}&revision=${revision}`}>Hand off saved draft</a>
  }
  return <div className="st-panel" style={{ overflowWrap: 'anywhere' }}>
    <strong>{member?.display_name ?? 'Former teammate'}{venue ? ` · ${venue.name}` : ''}</strong>
    <div className="st-meta">Draft {id} · Revision {revision}</div>
    {status && !refresh ? <p role="status"><strong>{toneLabel[status]}</strong></p> : null}
    {status && latest && refresh ? <section aria-label="Tone review">
      <p role="status"><strong>Stump tone review</strong> · {composeTone[status].state}</p>
      {status === 'pending' ? <>
        <p>{canDecide ? 'Review the exact words below and explain your decision.'
          : 'Ask another Stump editor, admin or owner to review these exact words. They can’t have saved this revision or requested the review.'}</p>
        <p className="st-note">{writer && !canDecide ? 'If they ask for changes, save new wording and request review again.'
          : 'If changes are requested, the writer must revise and ask again.'} Approval keeps the post on hold until an editor releases it.</p>
      </> : null}
      {current ? review(current) : null}
      {status === 'stale' ? <p>The review of revision {latest.revision} doesn’t cover this revision, even if the words match.
        {!handoff && !writer ? ' The writer must request a new review.' : null}</p> : null}
      {status === 'changes_requested' ? <p>{writer && current?.saved_by === person.id
        ? 'Save the revised words, then request a new tone review.'
        : 'The writer must save the revised words and request a new tone review.'}</p> : null}
      {status === 'pending' && canDecide ? <>
        <label className="st-field">Tone feedback on revision {revision}
          <textarea className="st-textarea" rows={2} required maxLength={2000} value={comment} disabled={disabled}
            style={{ border: '1px solid var(--stump-field-border)', padding: '10px 12px' }} onChange={event => setComment(event.target.value)} />
        </label>
        <div className="st-actions" style={{ marginTop: 12 }}>
          <button type="button" className="st-button primary" disabled={disabled || !comment.trim()} onClick={() => void change('decide_tone', 'approved')}>Approve tone</button>
          <button type="button" className="st-button outline" style={{ whiteSpace: 'normal' }} disabled={disabled || !comment.trim()} onClick={() => void change('decide_tone', 'changes_requested')}>Request tone changes</button>
        </div>
      </> : null}
      {status === 'approved' ? <p>{editor ? 'You can release this revision.' : 'An editor, admin or owner must release this revision.'} Release lifts only the tone hold. It won’t put the post in the queue.</p> : null}
      {status === 'released' && !handoff ? <p className="st-note">The usual checks still apply. Hand-off is a separate step.</p> : null}
      {earlier?.length ? <details>
        <summary className="st-quiet-link">Earlier tone reviews · {earlier.length}</summary>
        {earlier.map(review)}
      </details> : null}
    </section> : null}
    {refresh && !handoff && !status && writer ? <p className="st-note">A tone hold is optional. It requires another Stump editor’s approval and a separate release. Access stays the same.</p> : null}
    {refresh && !handoff && status !== 'released' && (writer || held) ? <div className="st-actions" style={{ marginBlock: 12 }}>
      {writer && (!status || status === 'stale') ?
        <button type="button" className="st-button quiet" style={{ whiteSpace: 'normal' }} disabled={disabled} onClick={() => void change('request_tone_review')}>Hold revision {revision} for tone review</button> : null}
      {status === 'approved' && editor ?
        <button type="button" className="st-button primary" disabled={disabled} onClick={() => void change('release_tone')}>Release revision {revision}</button> : null}
      {held ? <>
        <button type="button" className="st-button quiet" aria-describedby={refreshHint} disabled={disabled} onClick={() => void run(refresh)}>Refresh review</button>
        <span id={refreshHint} className="st-note">Refresh shows the latest review saved in Stump. It can’t import outside feedback or approvals.</span>
      </> : null}
    </div> : null}
    {message && <Outcome message={message} />}
    {nextStep()}
  </div>
}
