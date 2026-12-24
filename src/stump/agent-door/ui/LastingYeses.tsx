// What goes out without asking the owner: the lasting yeses they gave to a first post or reply, each with a way to take it back.
import { Outcome, PanelTitle, useRun, when } from '../../ui/kit.tsx'
import { takeBackYes, type LastingYes } from './policy.ts'

export function LastingYeses({ items, refresh }: { items: LastingYes[]; refresh(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const standing = items.filter(item => !item.revoked_at)
  if (!standing.length && !message) return null
  return <section className="st-panel" aria-labelledby="lasting-title">
    <PanelTitle icon="check" id="lasting-title">Goes out without asking you</PanelTitle>
    <p className="st-meta">You gave a lasting yes to these. Take one back and the next one asks you again, unless company policy decides it. Posts already scheduled on it are held, unless company policy lets them go out.</p>
    <ul className="st-list">{standing.map(item => <li className="st-row" key={item.id}>
      <div className="st-row-main"><div className="st-name">{item.words ?? 'Stump no longer sends this kind.'}</div>
        <div className="st-meta">Since {when(item.granted_at)}{item.in_force ? '' : ' · not in use now: agents are paused or the policy decides this'}</div></div>
      <button className="st-button danger small" type="button" disabled={busy}
        onClick={() => void run(() => takeBackYes(item.id), () => 'Taken back. The next one asks you, unless company policy decides it.').then(refresh)}>Take back</button>
    </li>)}</ul>
    <Outcome message={message} />
  </section>
}
