import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { HydrationUnit } from '../../base/hydration/unit.tsx'
import { runAction } from '../ui/api.ts'
import { Outcome, SelectField, useRun, when, words } from '../ui/kit.tsx'
import type { ReleasePlan, releaseList } from './release.ts'
import { accountLabel, flagLine, networkName, type Account, type ClaimView } from './view.ts'

type SavedPlan = Awaited<ReturnType<typeof releaseList>>['items'][number]

export function ReleaseStart({ accounts, products, plans, canCreate, noProvider, open }: {
  accounts: Account[]; products: Array<{ id: string; name: string }>; plans: SavedPlan[]
  canCreate: boolean; noProvider: boolean; open: (id: string) => void
}) {
  const [source, setSource] = useState('')
  const [product, setProduct] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const { busy, message, run } = useRun()
  const company = accounts.filter(account => account.owner_kind === 'company' && account.state === 'connected')
  const productId = product || (products.length === 1 ? products[0]!.id : '')
  async function create() {
    const made = await run(() => runAction<ReleasePlan>('stump.loop.release_posts', {
      action: 'create', source_url: source.trim(), product_id: productId,
      account_ids: picked, idempotency_key: crypto.randomUUID(),
    }))
    if (made) open(made.id)
  }

  return <HydrationUnit>
    <section className="st-card" aria-labelledby="release-start">
      <h2 className="st-card-head" id="release-start">Plan from a changelog</h2>
      {canCreate ? <form className="st-form" onSubmit={event => { event.preventDefault(); void create() }}>
        <label className="st-field">Changelog entry URL
          <input type="url" value={source} onChange={event => setSource(event.target.value)} required />
        </label>
        <SelectField label="Release product" value={productId} onChange={event => setProduct(event.target.value)}>
          <option value="">Choose a product</option>
          {products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </SelectField>
        {!products.length ? <p className="st-meta"><Link to="/app/settings/brand">Add a product</Link> to plan a release.</p> : null}
        {!company.length ? <p className="st-meta"><Link to="/app/settings/accounts">Connect a company account</Link> to draft release posts.</p> : null}
        {noProvider ? <p className="st-meta"><Link to="/app/settings/connections">Set an AI provider</Link> to draft release posts.</p> : null}
        {company.length ? <fieldset>
          <legend>Company accounts</legend>
          <div className="st-chips">
            {company.map(account => <button key={account.id} className="st-chip" type="button" aria-pressed={picked.includes(account.id)}
              disabled={busy || (!picked.includes(account.id) && picked.length === 12)}
              onClick={() => setPicked(current => current.includes(account.id) ? current.filter(id => id !== account.id) : [...current, account.id])}>
              {accountLabel(account)}
            </button>)}
          </div>
        </fieldset> : null}
        <div className="st-actions">
          <button className="st-button primary" disabled={busy || !source.trim() || !productId || !picked.length || noProvider}>Create release plan</button>
        </div>
      </form> : null}
      {plans.length ? <ul className="st-list">{plans.map(plan => <li className="st-row" key={plan.id}>
        <Link to="/app/compose" search={{ plan: plan.id }}>{plan.source_title ?? plan.source_url}</Link>
      </li>)}</ul> : null}
      <Outcome message={message} />
    </section>
  </HydrationUnit>
}

type Draft = ReleasePlan['drafts'][number]
type Handoff = ReleasePlan['handoffs'][number]

export function ReleaseReview({ plan, claims, canApprove, refresh }: { plan: ReleasePlan; claims: ClaimView[]; canApprove: boolean; refresh: () => Promise<unknown> }) {
  const { busy, message, run } = useRun()
  async function approvePost(draft: Draft) {
    await run(() => runAction<{ item: { state: string } }>('stump.calendar.plan', {
      action: 'queue', item_id: draft.id, account_id: draft.account_id, at: draft.proposed_at,
      reviewed_revision: draft.revision, idempotency_key: crypto.randomUUID(),
    }).finally(refresh), result => result.item.state === 'paused' ? 'Post approved. Publishing is paused.' : 'Post queued.')
  }
  async function approveHandoff(handoff: Handoff) {
    await run(() => runAction('stump.handoffs.prepare', {
      action: 'prepare', release_plan_id: plan.id, product_id: plan.product_id, venue_id: handoff.venue_id,
      person_id: handoff.person_id, due_at: handoff.due_at, lapse: 'expire',
      ...(handoff.thread_url ? { thread_url: handoff.thread_url } : {}), idempotency_key: crypto.randomUUID(),
    }).finally(refresh), () => 'Hand-off prepared.')
  }

  return <HydrationUnit>
    <section className="st-page" aria-labelledby="release-title">
      <Link className="st-quiet-link" to="/app/compose" search={{}}>Back to Compose</Link>
      <h1 id="release-title">Release plan</h1>
      <p><a href={plan.source_url} target="_blank" rel="noreferrer">{plan.source_title ?? plan.source_url}</a></p>
      <Outcome message={message} />
      <section className="st-card" aria-labelledby="release-drafts">
        <h2 className="st-card-head" id="release-drafts">Account drafts</h2>
        {plan.drafts.length ? <ul className="st-list">{plan.drafts.map(draft => {
          const flags = draft.flags.filter(flag => flag.blocking)
          const label = draft.handle ? accountLabel({ ...draft, handle: draft.handle }) : networkName(draft.network)
          const used = claims.filter(claim => draft.claims_used.includes(claim.id)).map(claim => claim.text)
          return <li className="st-row" key={draft.id}>
            <div>
              <Link className="st-name" to="/app/compose" search={{ item: draft.id }}>{label}</Link>
              <div className="st-release-text">{draft.text}</div>
              {used.length ? <p className="st-meta">Claims used · {used.join(' · ')}</p> : null}
              <p className="st-meta">{words(draft.state)}{draft.scheduled_at ? ` · ${when(draft.scheduled_at)}` : ''}
                {draft.proposed_at ? ` · Proposed slot ${when(draft.proposed_at)}` : ['draft', 'ready', 'held', 'failed'].includes(draft.state) ? ' · No open queue slot' : ''}</p>
              {flags.map((flag, index) => <p className="st-error" key={index}>{flagLine(flag)}</p>)}
            </div>
            {canApprove && draft.proposed_at && !flags.length ? <button className="st-button quiet" type="button" disabled={busy}
              onClick={() => void approvePost(draft)} aria-label={`Approve and queue ${label}`}>Approve and queue</button> : null}
          </li>
        })}</ul> : <p className="st-meta">No account drafts remain.</p>}
      </section>
      <section className="st-card" aria-labelledby="release-handoffs">
        <h2 className="st-card-head" id="release-handoffs">Named hand-offs</h2>
        {plan.handoffs.length ? <ul className="st-list">{plan.handoffs.map(handoff => <li className="st-row" key={handoff.venue_id}>
          <div>
            {handoff.handoff_id ? <Link className="st-name" to="/app/handoffs/$handoffId" params={{ handoffId: handoff.handoff_id }}>{handoff.venue}</Link>
              : <span className="st-name">{handoff.venue}</span>}
            <p className="st-meta">{handoff.person ?? 'Member unavailable'} · {when(handoff.due_at)}{handoff.state ? ` · ${words(handoff.state)}` : ''}</p>
            {handoff.thread_url && !handoff.blocked ? <p><a href={handoff.thread_url} target="_blank" rel="noreferrer">Promotion thread</a></p> : null}
            {handoff.brief ? <ul>{handoff.brief.talking_points.map((point, index) => <li key={index} className="st-release-text">{point}</li>)}</ul> : null}
            {handoff.brief?.attestation_required ? <p className="st-meta">The member must confirm they wrote the post.</p> : null}
            {handoff.blocked ? <p className="st-error">{handoff.blocked}</p> : null}
          </div>
          {canApprove && plan.product_id && handoff.person && !handoff.handoff_id && !handoff.blocked ? <button className="st-button quiet" type="button" disabled={busy}
            onClick={() => void approveHandoff(handoff)} aria-label={`Prepare hand-off for ${handoff.venue}`}>Prepare hand-off</button> : null}
        </li>)}</ul> : <p className="st-meta">No hand-offs proposed.</p>}
      </section>
      {plan.skipped.length ? <section className="st-card" aria-labelledby="release-skipped">
        <h2 className="st-card-head" id="release-skipped">Skipped venues</h2>
        <ul className="st-list">{plan.skipped.map(venue => <li className="st-row" key={venue.venue_id}>
          <div><span className="st-name">{venue.venue}</span><p className="st-meta">{venue.reason}</p>
            {venue.next_open_at ? <p className="st-meta">Next opening · {when(venue.next_open_at)}</p> : null}</div>
        </li>)}</ul>
      </section> : null}
    </section>
  </HydrationUnit>
}
