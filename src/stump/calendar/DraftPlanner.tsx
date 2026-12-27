import { useEffect, useRef, useState, type FormEvent } from 'react'
import { draftPlan, planTime, preference, type DraftPlan, type PlanInput, type PlanItem } from '../drafting/plan.ts'
import { networkName } from '../drafting/view.ts'
import { SavedDraft } from '../handoffs/ui/SavedDraft.tsx'
import { Chip, Parts, SelectField, useLoaded } from '../ui/kit.tsx'
import type { Rule } from '../venues/model.ts'
import { periodOf } from '../venues/period.ts'
import { draftActions, planError, type DraftActions } from './draft-actions.ts'
import type { PlanData, PlanVenue } from './draft-sheet.ts'
import { DraftSheet, PlanFlag } from './DraftSheet.tsx'
import { draftTurns, turnName, type Turn } from './turns.ts'

const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
function dateLabel(date: string) {
  return dayName.format(new Date(date)) + (date.includes('T') ? ` · ${date.slice(11, 16)} UTC` : '')
}

const valueLabel = (value: unknown) => typeof value === 'string' ? value.replaceAll('_', ' ')
  : Object.entries(value ?? {}).map(([key, fact]) => `${key.replaceAll('_', ' ')} · ${String(fact)}`).join(', ')
const ruleLabel = (rule: Rule) => [valueLabel(rule.value), rule.detail].filter(Boolean).join(' · ')
const limitLabel = (limit: PlanVenue['shared_limit']) => limit ? `${limit.posts} per ${limit.per}` : 'No shared limit recorded'

function Changes({ checked, venue }: { checked: DraftPlan['checked']; venue: PlanVenue }) {
  if (checked.venue_revision === venue.revision) return null
  const limit = limitLabel(venue.shared_limit), previous = limitLabel(checked.shared_limit)
  return <div className="st-meta">
    {Object.entries(venue.rules).map(([key, rule]) => {
      const was = checked.rules[key]
      if (JSON.stringify(was ?? null) === JSON.stringify(rule)) return null
      return <div key={key}>
        <strong>{key.replaceAll('_', ' ')}</strong> · {was ? ruleLabel(was) : 'Not recorded'} → {rule ? ruleLabel(rule) : 'Removed'}
        {rule?.thread_url ? <> · <a href={rule.thread_url}>Current thread</a></> : null}
        {rule?.source_url ? <> · <a href={rule.source_url}>Current source</a></> : null}
        {rule?.read_at ? ` · Read ${rule.read_at}` : null}
      </div>
    })}
    {[...new Set([...Object.keys(checked.instructions), ...Object.keys(venue.how_to_post)])].map(key => {
      const now = String(venue.how_to_post[key] ?? '').trim(), was = checked.instructions[key]?.trim()
      return now === (was ?? '') ? null : <div key={key}>How to post · {key} · {was || 'Not recorded'} → {now || 'Removed'}</div>
    })}
    {limit !== previous ? <div>Shared limit · {previous} → {limit}</div> : null}
  </div>
}

function RuleList({ rules, instructions }: { rules: DraftPlan['checked']['rules'] | PlanVenue['rules']; instructions: Record<string, unknown> }) {
  return <ul className="st-list">
    {Object.entries(rules).map(([name, rule]) => rule ? <li key={name} className="st-meta">
      <strong>{name.replaceAll('_', ' ')}</strong> · {ruleLabel(rule)}
      {rule.thread_url ? <> · <a href={rule.thread_url}>Thread</a></> : null}
      {rule.source_url ? <> · <a href={rule.source_url}>Source</a></> : ' · No source'}
      {rule.read_at ? ` · Read ${rule.read_at}` : ' · Read date unknown'}
    </li> : null)}
    {Object.entries(instructions).map(([field, text]) => typeof text === 'string' && text ?
      <li className="st-meta" key={field}>How to post · {field} · {text}</li> : null)}
  </ul>
}

function Decisions({ actions, item }: { actions: DraftActions; item: PlanItem }) {
  const { data, error } = useLoaded(() => actions.history(item.id), String(item.revision))
  if (error) return <p className="st-error">{error}</p>
  if (!data) return <p role="status">Loading decisions…</p>
  return <ol>{data.map(({ reason, at }, i) => {
    // Venue history also records delivery routes. Show the actual rule change here.
    const text = reason.startsWith('Draft plan ·') ? reason.slice('Draft plan · '.length)
      : reason.replace(/; routes .+$/, '').replace(/rules changed: routes .+$/, 'rules changed').replaceAll(' -> ', ' → ')
    return <li className="st-meta" key={i}>{dateLabel(at)} · {text}</li>
  })}</ol>
}

function Evidence({ item, plan, actions, outdated }: { item: PlanItem; plan: DraftPlan; actions: DraftActions; outdated: boolean }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="st-quiet-link">Last venue check and decisions</summary>
    {outdated ? <p className="st-error">Previous check only. Recheck against the current records.</p> : null}
    <p className="st-meta">Revision {plan.checked.revision} · {dateLabel(plan.checked.at)} · Venue revision {plan.checked.venue_revision} · {plan.checked.passed ? 'Passed at that check' : 'Failed at that check'} · {limitLabel(plan.checked.shared_limit)}</p>
    <RuleList rules={plan.checked.rules} instructions={plan.checked.instructions} />
    {open ? <Decisions actions={actions} item={item} /> : null}
  </details>
}

type Change = (...args: Parameters<DraftActions['revise']>) => Promise<void>
interface RowProps {
  venue: PlanVenue; data: PlanData; actions: DraftActions; update: Change; busy: boolean
  editing?: string; edit(id?: string): void
}

function EditPlan({ item, venue, data, update, busy, edit, productId }: RowProps & { item: PlanItem; productId?: string }) {
  // The form and its expected revision must come from the same read.
  const [opened] = useState(item)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => { formRef.current?.scrollIntoView({ block: 'nearest' }) }, [])
  const plan = draftPlan(opened.options), product = data.products.find(product => product.id === (productId ?? opened.product_id))
  const original = opened.options as { thread_url?: string; flair?: string }
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!product) return
    const form = new FormData(event.currentTarget)
    const field = (key: string) => String(form.get(key) ?? '').trim()
    const time = planTime(field('date') + (field('clock') ? 'T' + field('clock') : ''))
    if (!time || !field('words')) { setError('Give a valid date and the draft text.'); return }
    await update(opened, field('words'), { ...preference({ time, note: field('note'), flair: field('flair'), thread_url: field('thread') }),
      product_revision: product.revision, venue_revision: venue.revision }, productId ? { product_id: productId, venue_id: venue.id } : undefined)
  }
  return <form ref={formRef} onSubmit={event => void save(event)} className="st-panel">
    <h3>Review {product?.name ?? 'draft'} at {venue.name}</h3>
    <RuleList rules={venue.rules} instructions={venue.how_to_post} />
    <label className="st-field">Draft text<textarea name="words" readOnly={!!productId} required maxLength={25000} defaultValue={String(opened.text ?? '')} /></label>
    <div className="st-form">
      <label className="st-field">Preferred date (UTC)<input name="date" type="date" required defaultValue={plan?.time.slice(0, 10)} /></label>
      <label className="st-field">Time (UTC, optional)<input name="clock" type="time" defaultValue={plan?.time.slice(11, 16)} /></label>
      <label className="st-field">Flair<input name="flair" maxLength={120} defaultValue={(plan ?? original).flair} /></label>
      <label className="st-field">Thread URL<input name="thread" type="url" maxLength={2048} defaultValue={(plan ?? original).thread_url} /></label>
    </div>
    <label className="st-field">Note for the next editor<input name="note" maxLength={1000} defaultValue={plan?.note} /></label>
    {plan?.chosen_for ? <p className="st-note">Saving clears the previous choice for {dateLabel(plan.chosen_for)}. Choose again after the check.</p> : null}
    {error ? <p role="alert" className="st-error">{error}</p> : null}
    <div className="st-actions" style={{ marginTop: 12 }}>
      <button className="st-button primary" type="submit" disabled={busy || !product}>Save and recheck</button>
      <button className="st-button" type="button" onClick={() => edit()} disabled={busy}>Cancel</button>
    </div>
  </form>
}

function AimDraft({ item, ...props }: Omit<RowProps, 'venue'> & { item: PlanItem }) {
  const { products, venues } = props.data
  const [product, setProduct] = useState(String(item.product_id ?? (products.length === 1 ? products[0]!.id : '')))
  const [target, setTarget] = useState(String(item.venue_id ?? ''))
  const venue = venues.find(v => v.id === target)
  return <section className="st-card">
    <h2 className="st-card-head">Plan an existing draft</h2>
    <p className="st-campaign-preview">{String(item.text)}</p>
    <div className="st-form">
      <SelectField label="Product" value={product} onChange={event => setProduct(event.target.value)}>
        <option value="">Choose product</option>{products.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </SelectField>
      <SelectField label="Venue" value={target} onChange={event => setTarget(event.target.value)}>
        <option value="">Choose venue</option>{venues.filter(v => !v.archived && v.status !== 'excluded').map(v => <option value={v.id} key={v.id}>{v.name}</option>)}
      </SelectField>
    </div>
    {venue && product ? <EditPlan {...props} item={item} venue={venue} productId={product} />
      : <button type="button" className="st-button" onClick={() => props.edit()}>Cancel</button>}
  </section>
}

function DraftRow(props: RowProps & { item: PlanItem; turn?: Turn; reason?: string; alternative?: string; first?: Turn }) {
  const { item, turn, reason, venue, alternative, first, data, actions, busy, editing, edit, update } = props
  const next = first && first === turn
  const product = data.products.find(product => product.id === item.product_id)
  const plan = draftPlan(item.options)
  const title = reason ? 'Review' : plan?.chosen_for ? 'Chosen' : next ? 'Next draft' : plan ? 'Suggested' : 'No date'
  const change = (date?: string) => {
    if (plan && product) void update(item, String(item.text), { ...preference(plan), venue_revision: venue.revision,
      product_revision: product.revision, ...(date ? { choose_for: date } : {}) })
  }
  return <li className="st-row">
    <div className="st-row-main">
      <div className="st-actions">
        <Chip tone={reason ? 'held' : next || plan?.chosen_for ? 'success' : 'neutral'}>{title}</Chip>
        <strong>{product?.name ?? 'Choose a product'}</strong>
        {turn ? <time dateTime={turn.date}>{dateLabel(turn.date)}</time> : null}
      </div>
      <p className="st-campaign-preview">{String(item.text)}</p>
      <Parts className="st-meta" parts={[networkName(String(item.network)), String(item.campaign ?? ''), `Revision ${item.revision}`,
        plan?.source?.ref, plan?.source ? `Sheet line ${plan.source.line}` : null, plan?.flair ? `Flair · ${plan.flair}` : null,
        plan?.thread_url ? <a href={plan.thread_url}>Target thread</a> : null]} />
      {plan?.note ? <p className="st-name"><strong>Editor’s note</strong> · {plan.note}</p> : null}
      {plan?.ahead_of && !reason ? <div className="st-meta">Chosen ahead of {plan.ahead_of}.</div> : null}
      {turn && turn.date !== turn.plan.time ? <div className="st-meta">Preferred {dateLabel(turn.plan.time)}{reason ? '' : ' · Later turn under the shared limit'}</div> : null}
      {reason ? <p className="st-error">{reason}{plan?.chosen_for ? ` The previous choice for ${dateLabel(plan.chosen_for)} no longer counts.` : ''} Edit the plan to recheck it.</p> : null}
      {reason && plan ? <Changes checked={plan.checked} venue={venue} /> : null}
      {item.flags.map((flag, i) => <PlanFlag key={i} flag={flag} rules={venue.rules} />)}
      {plan ? <Evidence actions={actions} item={item} plan={plan} outdated={plan.checked.revision !== item.revision ||
        plan.checked.venue_revision !== venue.revision || plan.checked.product_revision !== product?.revision} /> : null}
      {!next && first && alternative ? <p className="st-note">Choosing this draft for {dateLabel(alternative)} replaces the suggestion for {turnName(first)}.</p> : null}
      {data.team ? <SavedDraft draft={item} venue={venue} team={data.team} person={data.person} busy={busy || !!editing} /> : null}
      {editing === item.id ? <EditPlan {...props} /> :
        <div className="st-actions" style={{ marginTop: 12 }}>
          {alternative ? <button type="button" className={next ? 'st-button primary' : 'st-button'} disabled={busy || !!editing}
            onClick={() => change(alternative)}>{next ? 'Choose this turn' : `Choose instead · ${alternative.slice(0, 10)}`}</button> : null}
          {plan?.chosen_for && !reason ? <button type="button" className="st-button" disabled={busy || !!editing} onClick={() => change()}>Release turn</button> : null}
          {product ? <button type="button" className="st-button" disabled={busy || !!editing} onClick={() => edit(item.id)}>{plan ? 'Edit plan' : 'Add date'}</button> : null}
          <a className="st-quiet-link" href={`/app/compose?item=${encodeURIComponent(item.id)}`}>Open in Compose</a>
        </div>}
    </div>
  </li>
}

function VenuePlan(props: RowProps & { week: string; showAll(): void }) {
  const { venue, data } = props
  const items = data.drafts.filter(item => item.venue_id === venue.id)
  const { chosen, suggested, review, alternatives, previous, rotation, nextProduct } = draftTurns(venue, items, data.products)
  const unplanned = items.filter(item => item.product_id && !draftPlan(item.options)), limit = venue.shared_limit, next = suggested[0]
  const range = props.week ? periodOf(Date.parse(props.week), 'week') : null
  const inWeek = (date: string) => !range || (Date.parse(date) >= range.start && Date.parse(date) < range.end)
  const visible = (turn: Turn) => inWeek(turn.date)
  // A later suggestion can take this week's turn. Show the choice in the
  // week it would change, without counting that draft twice.
  const offer = (turn: Turn) => {
    const date = alternatives.get(turn.item.id)
    return date && inWeek(date) ? date : undefined
  }
  const options = suggested.filter(turn => visible(turn) || offer(turn))
  const extra = options.filter(turn => !visible(turn)).length
  const count = [...chosen, ...suggested, ...review].filter(visible).length
  return <section className="st-card" aria-label={`${venue.name} draft turns`}>
    <div className="st-panel-head">
      <h2 className="st-panel-title">{venue.name}</h2>
      <a className="st-quiet-link" href={`/app/venues/${encodeURIComponent(venue.id)}`}>Venue rules</a>
    </div>
    <p className="st-meta">{limitLabel(limit)}{limit ? ' shared across products' : ''} · {chosen.length} chosen · {suggested.length} suggested · {review.length} to review · {unplanned.length} without dates</p>
    {!limit && rotation.length > 1 ? <p className="st-note">For one shared turn a week, open Venue rules → Routes → Set a limit.</p> : null}
    <div className="st-status">
      <div>
        <strong>{next ? `Next draft · ${nextProduct} · ${dateLabel(next.date)}` : 'No draft waiting for a turn'}</strong>
        {next ? <div className="st-name">{String(next.item.text).slice(0, 160)}</div> : null}
        {rotation.length > 1 ? <p className="st-note">Rotation · {rotation.join(' → ')}</p> : null}
        {previous ? <p className="st-note">Previous choice · {turnName(previous)} · {dateLabel(previous.date)}</p>
          : next ? <p className="st-note">The earliest eligible draft starts the rotation. Ties follow the order of entry.</p> : null}
        {review.length ? <p className="st-note">Drafts awaiting review take no turns. Recheck them before choosing again.</p> : null}
        {options.some(turn => turn !== next && offer(turn)) ? <p className="st-note">Use “Choose instead” to give this turn to another draft.</p> : null}
      </div>
      {next && !visible(next) ? <button className="st-button" type="button" onClick={props.showAll}>Show all dates</button> : null}
    </div>
    {range ? <p className="st-meta">{count} {count === 1 ? 'draft' : 'drafts'} for the week of {dateLabel(new Date(range.start).toISOString().slice(0, 10))}
      {extra ? ` · ${extra} more can move here` : ''}</p> : null}
    <ul className="st-list">
      {chosen.filter(visible).map(turn => <DraftRow key={turn.item.id} {...props} item={turn.item} turn={turn} />)}
      {options.map(turn => <DraftRow key={turn.item.id} {...props} item={turn.item} turn={turn} alternative={offer(turn)} first={next} />)}
      {review.filter(visible).map(turn => <DraftRow key={turn.item.id} {...props} item={turn.item} turn={turn} reason={turn.reason} />)}
      {!range ? unplanned.map(item => <DraftRow key={item.id} {...props} item={item} />) : null}
    </ul>
  </section>
}

export function DraftPlanner({ initialVenue, initialItem, actions = draftActions }: { initialVenue: string; initialItem?: string; actions?: DraftActions }) {
  const { data, setData, error, refresh } = useLoaded(actions.load)
  const [filter, setFilter] = useState(initialVenue), [editingId, edit] = useState(initialItem)
  const editing = data?.drafts.find(item => item.id === editingId)?.id
  const [saving, setSaving] = useState(false), [sheetBusy, setSheetBusy] = useState(false)
  const [message, setMessage] = useState(''), [problem, setProblem] = useState('')
  const busy = saving || sheetBusy
  const [sheetOpen, setSheetOpen] = useState<boolean>()
  const [week, setWeek] = useState('')
  const update: Change = async (item, text, input, aim) => {
    setSaving(true)
    setMessage('')
    setProblem('')
    try {
      const result = await actions.revise(item, text, input, aim)
      setMessage(`Draft revision ${result.revision} saved. ${result.flags.some(flag => flag.blocking) ? 'Review its checks.' : 'Nothing scheduled.'}`)
      edit(undefined)
      setWeek('')
      if (aim) setFilter(aim.venue_id)
      await refresh()
    } catch (cause) { setProblem(planError(cause)) }
    finally { setSaving(false) }
  }
  const venues = data?.venues.filter(venue => data.drafts.some(item => item.venue_id === venue.id && item.product_id) || venue.id === initialVenue) ?? []
  const needsTarget = data?.drafts.filter(item => !item.venue_id || !item.product_id) ?? []
  const aiming = needsTarget.find(item => item.id === editing)
  return <section className="st-page st-drafting" aria-labelledby="plan-title" style={{ overflowWrap: 'anywhere' }}>
    <a className="st-back" href="/app/compose">← Compose</a>
    <h1 id="plan-title">Draft plan</h1>
    <p>Plan written posts without accounts. Dates are in UTC and weeks start on Monday. Choices count here only. Nothing is scheduled or sent.</p>
    {error ? <p role="alert" className="st-error">{error} <button className="st-button" type="button" onClick={() => void refresh()}>Try again</button></p>
      : !data ? <p role="status">Loading drafts…</p> : null}
    {data ? <>
      <details open={sheetOpen ?? (!venues.length && !editing && !saving && !initialItem)} onToggle={event => setSheetOpen(event.currentTarget.open)}>
        <summary className="st-quiet-link">Add drafts from CSV</summary>
        <DraftSheet actions={actions} onLoad={setData} current={data} locked={!!editing || saving} working={setSheetBusy}
          showPlan={() => { setFilter('all'); setWeek(''); setSheetOpen(false) }} />
      </details>
      {!data.products.length || !data.venues.length ? <p>Start with a product in <a href="/app/settings/brand">Brand</a> and a venue in <a href="/app/venues">Venues</a>.</p> : null}
      <div className="st-panel-head" style={{ marginTop: 16 }}>
        <div className="st-actions" style={{ alignItems: 'end' }}>
          <SelectField label="Show venue" value={filter} disabled={busy || !!editing} onChange={event => setFilter(event.target.value)}>
            <option value="all">All venues</option>{venues.map(venue => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
          </SelectField>
          {venues.length ? <label className="st-field">Week containing (UTC)<input type="date" value={week} disabled={busy || !!editing}
            onChange={event => setWeek(event.target.value)} /></label> : null}
          {week ? <button className="st-button" type="button" onClick={() => setWeek('')}>All dates</button> : null}
        </div>
        <button className="st-button" type="button" disabled={busy} onClick={() => { edit(undefined); setProblem(''); setMessage(''); void refresh() }}>Reload plan</button>
      </div>
      {message ? <p role="status" className="st-note">{message}</p> : null}
      {problem ? <p role="alert" className="st-error">{problem} {editing ? 'Copy any unfinished edits before reloading. ' : ''}Reload the plan to see current drafts.</p> : null}
      {aiming ? <AimDraft item={aiming} {...{ data, busy, actions, editing, edit, update }} /> : null}
      {venues.filter(venue => filter === 'all' || venue.id === filter).map(venue =>
        <VenuePlan key={venue.id} {...{ venue, data, busy, actions, editing, edit, update, week }} showAll={() => setWeek('')} />)}
      {!venues.length && !needsTarget.length ? <p>No drafts aimed yet. Add a sheet or choose a draft in Compose.</p> : null}
      {needsTarget.length && !aiming && filter === 'all' && !week ? <details>
        <summary className="st-quiet-link">Needs a product or venue · {needsTarget.length}</summary>
        <ul className="st-list">{needsTarget.map(item => <li className="st-row" key={item.id}>
          <span className="st-row-main st-name">{String(item.text)}</span>
          <button className="st-button" type="button" disabled={!!editing || busy} onClick={() => edit(item.id)}>Plan this draft</button>
        </li>)}</ul>
      </details> : null}
    </> : null}
  </section>
}
