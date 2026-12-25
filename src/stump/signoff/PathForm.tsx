import { useEffect, useState, type FormEvent } from 'react'
import { CONTRIBUTORS, type Role } from '../people/roles.ts'
import { runAction } from '../ui/api.ts'
import { Outcome, SelectField, useLoaded, useRun } from '../ui/kit.tsx'
import type { TeamPerson } from '../ui/types.ts'
import type { SignoffStep } from './store.ts'

type Step = { key: string; mode: SignoffStep['mode']; kind: 'role' | 'people'; role: Role | ''; person_ids: string[] }
const blank = (): Step => ({ key: crypto.randomUUID(), mode: 'one', kind: 'people', role: '', person_ids: [] })
const title = (role: string) => role[0]!.toUpperCase() + role.slice(1)

export function SignoffPathForm({ accountId, people }: { accountId: string; people: TeamPerson[] }) {
  const { data, error } = useLoaded(() => runAction<{ steps: SignoffStep[]; note?: string }>('stump.team.signoff', { action: 'get', account_id: accountId }))
  const { busy, message, run } = useRun()
  const [steps, setSteps] = useState<Step[]>([])
  const [savedOn, setSavedOn] = useState(false)
  useEffect(() => {
    if (!data) return
    setSteps(data.steps.map(step => 'role' in step
      ? { ...blank(), ...step, kind: 'role' }
      : { ...blank(), ...step }))
    setSavedOn(data.steps.length > 0)
  }, [data])
  const eligible = people.filter(person => CONTRIBUTORS.includes(person.role as Role))
  const update = (key: string, change: Partial<Step>) => setSteps(current => current.map(step => step.key === key ? { ...step, ...change } : step))
  function move(index: number, offset: number) {
    setSteps(current => {
      const next = [...current], to = index + offset
      if (to < 0 || to >= next.length) return current
      const step = next[index]!
      next[index] = next[to]!
      next[to] = step
      return next
    })
  }
  const valid = steps.every(step => step.kind === 'role' ? !!step.role : step.person_ids.length > 0 && step.person_ids.length <= 12)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid) return
    const path = steps.map(step => step.kind === 'role'
      ? { role: step.role, mode: step.mode }
      : { person_ids: step.person_ids, mode: step.mode })
    const saved = await run(() => runAction('stump.team.signoff', { action: 'set', account_id: accountId, steps: path, idempotency_key: crypto.randomUUID() }),
      () => path.length ? 'Sign-off path saved.' : 'Sign-off turned off for this account.')
    if (saved) setSavedOn(path.length > 0)
  }

  return <form className="st-spaced" onSubmit={save} aria-label="Post sign-off">
    <h3>Post sign-off</h3>
    {error ? <p className="st-error">{error}</p> : null}
    {data ? <>
      {!savedOn && !steps.length ? <p className="st-meta">Posts can be scheduled without sign-off on this account.</p> : null}
      {steps.map((step, index) => <fieldset key={step.key} className="st-panel st-spaced" disabled={busy}>
        <legend>Step {index + 1}</legend>
        <div className="st-form">
          <SelectField label="Reviewer type" value={step.kind} onChange={event => update(step.key, { kind: event.target.value as Step['kind'] })}>
            <option value="people">Named people</option><option value="role">Team role</option>
          </SelectField>
          {step.kind === 'role' ? <SelectField label="Role" value={step.role} onChange={event => update(step.key, { role: event.target.value as Step['role'] })}>
            <option value="">Choose a role</option>{CONTRIBUTORS.map(role => <option key={role} value={role}>{title(role)}</option>)}
          </SelectField> : <SelectField label="Reviewers" value={step.person_ids} multiple size={Math.min(Math.max(eligible.length, 2), 5)}
            onChange={event => update(step.key, { person_ids: Array.from(event.target.selectedOptions, option => option.value) })}>
            {step.person_ids.filter(id => !eligible.some(person => person.id === id)).map(id => <option key={id} value={id}>Unavailable reviewer</option>)}
            {eligible.map(person => <option key={person.id} value={person.id}>{person.display_name}</option>)}
          </SelectField>}
          <SelectField label="Approval required from" value={step.mode} onChange={event => update(step.key, { mode: event.target.value as Step['mode'] })}>
            <option value="one">Any one reviewer</option><option value="all">All reviewers</option>
          </SelectField>
        </div>
        <div className="st-actions st-spaced">
          <button type="button" className="st-button quiet" disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
          <button type="button" className="st-button quiet" disabled={index === steps.length - 1} onClick={() => move(index, 1)}>Move down</button>
          <button type="button" className="st-button quiet" onClick={() => setSteps(steps.filter(entry => entry.key !== step.key))}>Remove step</button>
        </div>
      </fieldset>)}
      {data.note && steps.length ? <p className="st-note">{data.note}</p> : null}
      {savedOn && !steps.length ? <p className="st-meta">Saving the empty path turns off sign-off for this account.</p> : null}
      <div className="st-actions st-spaced">
        <button type="button" className="st-button outline" disabled={busy || steps.length >= 8} onClick={() => setSteps([...steps, blank()])}>Add step</button>
        {steps.length || savedOn ? <button type="submit" className="st-button primary" disabled={busy || !valid}>Save sign-off path</button> : null}
      </div>
    </> : null}
    <Outcome message={message} />
  </form>
}
