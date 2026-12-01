import type { FormEvent } from 'react'
import { runAction } from '../../ui/api.ts'
import { Outcome, sourceName, useRun, when } from '../../ui/kit.tsx'
import type { ruleReview } from '../review.ts'
import type { Venue } from './types.ts'

export type RuleReviewView = Awaited<ReturnType<typeof ruleReview>>

export function RuleReview({ venue, review, editor, admin, names, onSaved }: {
  venue: Venue; review: RuleReviewView; editor: boolean; admin: boolean; names: Map<string, string>; onSaved(): void
}) {
  const { busy, message, run } = useRun()
  const act = (action: string, args: Record<string, unknown>, outcome: string) => run(
    () => runAction('stump.venues.rules', { action, idempotency_key: crypto.randomUUID(), ...args }), () => outcome,
  ).then(done => { if (done) onSaved() })
  function saveSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void act('set_check_schedule', { check_every_hours: Number(form.get('hours')), max_rule_age_days: Number(form.get('days')) }, 'Company schedule saved.')
  }
  const { check_every_hours: hours, max_rule_age_days: days } = review.schedule
  return <div className="st-rule-row">
    <h3>Rule page checks</h3>
    {review.stale_rules.length ? <p className="st-chip held">Rules read more than {days} days ago</p> : null}
    {review.pages.length ? <ul className="st-list">{review.pages.map(page => <li className="st-row" key={page.source_url}>
      <div className="st-row-main">
        <a href={page.source_url} target="_blank" rel="noreferrer noopener">{sourceName(page.source_url)} ↗</a>
        <div className="st-meta">{page.checked_at ? `Checked ${when(page.checked_at)}` : 'Waiting for the first check'}</div>
        {page.error ? <div role="status"><span className="st-chip held">Check failed</span> {page.error}
          {page.succeeded_at ? <div className="st-meta">Last successful check {when(page.succeeded_at)}</div> : null}</div> : null}
      </div>
      {editor ? <button type="button" className="st-button pill outline" disabled={busy}
        aria-label={`Check now at ${sourceName(page.source_url)}`}
        onClick={() => void act('check_page', { venue_id: venue.id, source_url: page.source_url }, 'Page check finished.')}>Check now</button> : null}
    </li>)}</ul> : <p className="st-meta">Add a source page to a saved rule to start checking it.</p>}
    {review.changes.map(change => <div className="st-panel" key={change.id}>
      <details>
        <summary>Rule change awaiting review at {sourceName(change.source_url)}</summary>
        <p className="st-meta">{names.get(change.owner_id) ?? 'Venue owner'} · {when(change.opened_at)}</p>
        <div className="st-form">
          <div><strong>Before</strong><p className="st-rule-snapshot">{change.before_text}</p></div>
          <div><strong>After</strong><p className="st-rule-snapshot">{change.after_text}</p></div>
        </div>
        {editor && (change.can_accept ? <div className="st-actions">
          <p className="st-meta">Edit any affected rules above, then confirm the review.</p>
          <button className="st-button primary pill" type="button" disabled={busy}
            onClick={() => void act('accept_change', { venue_id: venue.id, review_id: change.id, expected_revision: venue.revision }, 'Rule change reviewed.')}>Confirm review</button>
        </div> : <p className="st-meta">Review the earlier change to this page first.</p>)}
      </details>
    </div>)}
    {admin ? <details>
      <summary>Company rule-check schedule</summary>
      <form onSubmit={saveSchedule} key={`${hours}:${days}`}>
        <div className="st-form">
          <label className="st-field">Check every (hours)<input name="hours" type="number" min={1} max={720} required defaultValue={hours} /></label>
          <label className="st-field">Warn after (days)<input name="days" type="number" min={1} max={365} required defaultValue={days} /></label>
        </div>
        <button className="st-button pill outline" type="submit" disabled={busy}>Save company schedule</button>
      </form>
    </details> : <p className="st-meta">Checks every {hours} hours · Warnings after {days} days</p>}
    <Outcome message={message} />
  </div>
}
