import { useState, type FormEvent } from 'react'
import { runAction } from '../../ui/api.ts'
import { Outcome, useRun } from '../../ui/kit.tsx'
import type { FitRanking, FitSettings, FitWeights } from '../fit.ts'
import type { Venue } from './types.ts'

const labels: Record<keyof FitWeights, string> = {
  audience_match: 'Audience match', allowed_route: 'Allowed posting route', past_reception: 'Past reception', recent_findings: 'Recent findings',
}
const factors = Object.keys(labels) as Array<keyof FitWeights>

export function FitWeightsForm({ settings, onSaved, onCancel }: { settings: FitSettings; onSaved(): void; onCancel(): void }) {
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const weights = Object.fromEntries(factors.map(factor => [factor, Number(form.get(factor))]))
    const done = await run(() => runAction('stump.venues.fit', {
      action: 'set_weights', idempotency_key: crypto.randomUUID(), expected_revision: settings.revision, weights,
    }))
    if (done) onSaved()
  }
  return <form className="st-card" aria-label="Fit weights" onSubmit={submit}>
    <h2>Fit weights</h2>
    <p className="st-meta">Weights apply to every product. Set a factor to zero to leave it out of the score.</p>
    <div className="st-form">
      {factors.map(factor => <label className="st-field" key={factor}>{labels[factor]}
        <input type="number" name={factor} min={0} max={100} step={1} required defaultValue={settings.weights[factor]} />
      </label>)}
    </div>
    <Outcome message={message} />
    <div className="st-actions">
      <button className="st-button primary pill" type="submit" disabled={busy}>Save weights</button>
      <button className="st-button pill" type="button" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

export function ProductFit({ venue, productId, ranking, editor, onChanged }: {
  venue: Venue; productId: string; ranking: FitRanking; editor: boolean; onChanged(): void
}) {
  const [editing, setEditing] = useState(false)
  const { busy, message, run } = useRun()
  const { score, computed_score, override, factors } = ranking
  async function save(action: 'set_override' | 'clear_override', values?: { score: number; reason: string }) {
    const done = await run(() => runAction('stump.venues.fit', {
      action, idempotency_key: crypto.randomUUID(), venue_id: venue.id, product_id: productId, expected_revision: venue.revision, ...values,
    }))
    if (done) { setEditing(false); onChanged() }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void save('set_override', { score: Number(form.get('score')), reason: String(form.get('reason')).trim() })
  }
  return <div>
    <p className="st-meta"><strong>Fit {score}/100</strong>{override ? ` · Overridden by ${override.display_name ?? 'a former team member'}` : ''}</p>
    {override ? <p style={{ overflowWrap: 'anywhere' }}>{override.reason}</p> : null}
    <details>
      <summary>Score breakdown{override ? ` · Computed fit ${computed_score}/100` : ''}</summary>
      <dl>
        {factors.map(factor => <div key={factor.factor}>
          <dt><strong>{labels[factor.factor]}</strong></dt>
          <dd className="st-meta" style={{ marginInlineStart: 0 }}>
            {factor.score}/100 · weight {factor.weight} · {factor.contribution} points. {factor.detail}
          </dd>
        </div>)}
      </dl>
    </details>
    {editor && (editing ? <form onSubmit={submit} className="st-form">
      <label className="st-field">Override score<input name="score" type="number" min={0} max={100} step="any" required defaultValue={score} /></label>
      <label className="st-field">Reason<input name="reason" required maxLength={1000} defaultValue={override?.reason} /></label>
      <div className="st-actions">
        <button className="st-button primary pill" type="submit" disabled={busy}>Save override</button>
        <button className="st-button pill" type="button" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form> : <div className="st-actions">
      <button className="st-button pill outline" type="button" disabled={busy} onClick={() => setEditing(true)}>{override ? 'Edit override' : 'Override fit'}</button>
      {override ? <button className="st-button pill" type="button" disabled={busy} onClick={() => void save('clear_override')}>Clear override</button> : null}
    </div>)}
    <Outcome message={message} />
  </div>
}
