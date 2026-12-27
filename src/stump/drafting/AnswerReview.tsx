import { Link, useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { runAction } from '../ui/api.ts'
import { Outcome, useLoaded, useRun } from '../ui/kit.tsx'
import { ruleLines } from '../handoffs/ui/words.ts'
import type { inspectAnswer } from './decide-answer.ts'

const tool = 'stump.drafts.check'

export function AnswerControls({ itemId, revision, editing, refresh, passed }: {
  itemId: string; revision: number; editing: boolean; passed: boolean; refresh(): Promise<void>
}) {
  const navigate = useNavigate()
  const { data, error, refresh: reload } = useLoaded(() => runAction<Awaited<ReturnType<typeof inspectAnswer>>>(tool, { action: 'answer_review', item_id: itemId }))
  const [reason, setReason] = useState('')
  const { busy, message, run } = useRun()
  const review = data?.review
  if (error) return <p className="st-error">{error}</p>
  if (!review) return null
  const { context, fingerprint, decision, status, problem } = review
  const disabled = editing || busy || !reason.trim() || context.revision !== revision

  async function decide(choice: string) {
    const saved = await run(() => runAction(tool, { action: 'decide_answer', item_id: itemId, revision, fingerprint,
      reason, decision: choice, idempotency_key: crypto.randomUUID() }), () => 'Review recorded. Check the remaining flags before hand-off.')
    setReason('')
    await reload()
    if (saved) await refresh()
  }

  async function handOff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const made = await run(() => runAction<{ id: string }>('stump.handoffs.prepare', {
      action: 'prepare', item_id: itemId, expected_revision: revision, answer_review_id: decision?.id, venue_id: context.venue_id,
      product_id: context.product_id, person_id: context.person?.id, lapse: String(form.get('lapse')),
      due_at: new Date(String(form.get('due'))).toISOString(), idempotency_key: crypto.randomUUID(),
    }))
    if (made) await navigate({ to: '/app/handoffs/$handoffId', params: { handoffId: made.id } })
    else await reload()
  }

  return <section className="st-spaced st-variant-review" style={{ overflowWrap: 'anywhere' }} aria-label="Review community answer">
    <h3>Does the promotion rule apply?</h3>
    <p>{context.venue} · {context.person?.display_name} · {context.member?.handle} · Revision {revision}</p>
    <p>Question <a href={context.question?.startsWith('https://') ? context.question : undefined} target="_blank" rel="noreferrer">{context.question}</a></p>
    <blockquote style={{ whiteSpace: 'pre-wrap' }}>{context.text}</blockquote>
    <ul>{ruleLines(context.rules).map(({ key, text, rule }) => <li key={key}>{text} {rule.source_url
      ? <a href={rule.source_url} target="_blank" rel="noreferrer">Source · {rule.read_at}</a> : 'No source'}</li>)}</ul>
    <p>{context.agent_written ? 'Agent draft' : context.ai_written ? 'AI draft' : 'Saved reply'} · {context.venue_url}</p>
    {context.rules.disclosure_line ? <p>Disclosure · {String(context.rules.disclosure_line.value)}</p> : null}
    <p>Promotion thread · {context.rules.self_promotion?.thread_url}</p>
    <p role="status">{status} {decision ? `· ${decision.agent_id ? `${decision.agent_name} (${decision.agent_id}) for ` : ''}${decision.reviewer} · ${decision.reason}` : ''}. {status === 'noncommercial'
      ? 'The promotion thread rule does not apply to this answer. Check the other flags before handing it off.' : review.next}</p>
    {review.history.length > 0 && <details>
      <summary>Recent answer decisions</summary>
      <ol>{review.history.map(entry => <li key={entry.id}>
        Revision {entry.revision} · {entry.decision} · {entry.at} · {entry.agent_id && <>{entry.agent_name} ({entry.agent_id}) for </>}
        {entry.reviewer_id} · {entry.reason}
      </li>)}</ol>
    </details>}
    {!problem ? <>
      <label className="st-field">Why does this answer help the member or promote an offer?
        <textarea value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
      </label>
      <div className="st-actions">
        {status === 'noncommercial'
          ? <button className="st-button outline" type="button" disabled={disabled} onClick={() => void decide('withdrawn')}>Withdraw review</button>
          : <button className="st-button outline" type="button" disabled={disabled} onClick={() => void decide('noncommercial')}>Confirm noncommercial answer</button>}
        <button className="st-button quiet" type="button" disabled={disabled} onClick={() => void decide('promotion')}>Keep promotion in its thread</button>
      </div>
      <p className="st-meta">This decision covers the saved reply only. All other checks and approvals still apply. Only the member can post.</p>
    </> : null}
    {review.handoff_id ? <Link to="/app/handoffs/$handoffId" params={{ handoffId: review.handoff_id }}>Read existing hand-off</Link>
      : status === 'noncommercial' && passed && decision ? <form className="st-form" onSubmit={handOff}>
        <label className="st-field">Due in your time zone<input type="datetime-local" name="due" required /></label>
        <label className="st-field">If overdue<select name="lapse" required>
          <option value="expire">Let it expire</option><option value="next_slot">Move to the next opening</option>
        </select></label>
        <button type="submit" className="st-button primary" disabled={editing || busy || context.revision !== revision}>Hand off to {context.member?.handle}</button>
      </form> : null}
    {message ? <Outcome message={message} /> : null}
  </section>
}
