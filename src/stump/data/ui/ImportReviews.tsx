import { useState } from 'react'
import type { PlannedChange, WaitingPlan } from '../../imports/pending.ts'
import { runAction } from '../../ui/api.ts'
import { Outcome, PanelTitle, useLoaded, useRun } from '../../ui/kit.tsx'
import { FieldChanges } from './FieldChanges.tsx'

const SOURCES: Record<string, string> = { buffer: 'Buffer', posts: 'Posts file', hootsuite: 'Hootsuite', 'sprout-social': 'Sprout Social', 'venues-csv': 'Venue list', 'outreach-md': 'Outreach list' }
const review = <T,>(args: Record<string, unknown> = {}) => runAction<T>('stump.data.import', { action: 'import_review', ...args })

/** Imports that were previewed and not applied, an agent's too, with every change the approval page only sums up. */
export function ImportReviews() {
  const { data } = useLoaded(() => review<{ waiting: WaitingPlan[] }>())
  const changing = data?.waiting.filter(plan => plan.updated > 0) ?? []
  if (!changing.length) return null
  return <section className="st-card" aria-labelledby="reviews-title">
    <PanelTitle icon="arrows" id="reviews-title">Waiting to be applied</PanelTitle>
    <p className="st-meta">These files were previewed, here or by an agent, and change what Stump holds. Nothing is written until the import is applied.</p>
    {changing.map(plan => <Changes key={plan.plan_id} plan={plan} />)}
  </section>
}

function Changes({ plan }: { plan: WaitingPlan }) {
  const [items, setItems] = useState<PlannedChange[]>([])
  const [next, setNext] = useState<number | null>(0)
  const { busy, message, run } = useRun()
  const more = () => run(async () => {
    const page = await review<{ items: PlannedChange[]; next_offset: number | null }>({ plan_id: plan.plan_id, offset: next })
    setItems(shown => [...shown, ...page.items]); setNext(page.next_offset)
  })
  return <div className="st-spaced">
    <h3 style={{ overflowWrap: 'anywhere' }}>{SOURCES[plan.source] ?? plan.source}{plan.file ? ` · ${plan.file}` : ''}</h3>
    <p className="st-meta">{plan.updated} changed · {plan.created} new{items.length ? ` · showing ${items.length} changed` : ''}</p>
    {items.length ? <ul className="st-list">{items.map(item => <li className="st-row" key={`${item.kind}|${item.id}`}>
      <div className="st-row-main" style={{ overflowWrap: 'anywhere' }}><div className="st-name">{item.name ?? item.id}</div><div className="st-meta"><FieldChanges fields={item.fields} /></div></div></li>)}</ul> : null}
    <Outcome message={message} />
    {next !== null ? <div className="st-actions"><button className="st-button" type="button" disabled={busy} onClick={() => void more()}>{items.length ? 'Show more changes' : 'Show every change'}</button></div> : null}
  </div>
}
