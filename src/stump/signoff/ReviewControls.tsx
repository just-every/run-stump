import { useState } from 'react'
import { runAction } from '../ui/api.ts'
import { Outcome, useLoaded, useRun } from '../ui/kit.tsx'
import type { SignoffStatus } from './store.ts'

const tool = 'stump.drafts.revise'

export function ReviewControls({ itemId, accountId, revision, canMarkReady }: { itemId: string; accountId: string; revision: number; canMarkReady: boolean }) {
  const target = { item_id: itemId, account_id: accountId }
  const { data, error, refresh } = useLoaded(() => runAction<SignoffStatus>(tool, { action: 'review', ...target }))
  const { busy, message, run } = useRun()
  const [returning, setReturning] = useState(false)
  const [comment, setComment] = useState('')
  const status = data?.revision === revision ? data : null

  async function act(action: 'submit' | 'sign_off' | 'request_changes' | 'mark_ready') {
    const decision = action === 'sign_off' || action === 'request_changes'
    const args = action === 'mark_ready' ? { item_id: itemId, expected_revision: revision } : { ...target, revision }
    const result = await run(() => runAction(tool, {
      action, ...args, ...(decision ? { review_id: status?.review_id, step: status?.next_step } : {}),
      ...(action === 'request_changes' ? { comment } : {}), idempotency_key: crypto.randomUUID(),
    }), () => ({
      submit: 'Submitted for review.', sign_off: 'Sign-off recorded.', request_changes: 'Returned to the author.', mark_ready: 'Marked ready for an editor to schedule.',
    })[action])
    if (result) { setReturning(false); setComment('') }
    await refresh()
  }

  return <div className="st-spaced">
    {error ? <p className="st-error">{error}</p> : null}
    {status?.state === 'unsubmitted' ? <p className="st-meta">Revision {revision} needs sign-off.</p> : null}
    {status?.state === 'pending' ? <p className="st-meta">Revision {revision} · Step {status.next_step} of {status.total_steps} · {status.remaining.length
      ? `Waiting for ${status.remaining.join(', ')}` : 'No available reviewer'}</p> : null}
    {status?.state === 'approved' ? <p className="st-meta">Revision {revision} signed off.</p> : null}
    {status?.state === 'returned' ? <p className="st-note">Changes requested. {status.comment}</p> : null}
    {status?.may_submit ? <button type="button" className="st-button outline" disabled={busy} onClick={() => void act('submit')}>Submit for review</button> : null}
    {status?.state === 'off' && canMarkReady ? <button type="button" className="st-button outline" disabled={busy} onClick={() => void act('mark_ready')}>Mark ready</button> : null}
    {status?.may_sign && !returning ? <div className="st-actions">
      <button type="button" className="st-button primary" disabled={busy} onClick={() => void act('sign_off')}>Sign off revision {revision}</button>
      <button type="button" className="st-button quiet" disabled={busy} onClick={() => setReturning(true)}>Request changes</button>
    </div> : null}
    {status?.may_sign && returning ? <div>
      <label className="st-field">Changes requested
        <textarea className="st-textarea" value={comment} onChange={event => setComment(event.target.value)} maxLength={2000} />
      </label>
      <div className="st-actions">
        <button type="button" className="st-button outline" disabled={busy || !comment.trim()} onClick={() => void act('request_changes')}>Return to author</button>
        <button type="button" className="st-button quiet" disabled={busy} onClick={() => setReturning(false)}>Cancel</button>
      </div>
    </div> : null}
    {message ? <Outcome message={message} /> : null}
  </div>
}
