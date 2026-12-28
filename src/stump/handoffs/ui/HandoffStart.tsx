// Starting a hand-off from a venue whose rules keep posting for its members
// (STUMP-HANDOFF-001): pick the member who posts, the product, when it is due
// and what happens if it lapses, and optionally the thread and a draft. The
// brief opens next. stump.handoffs.prepare decides the route and every check.
import { Link, useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { runAction } from '../../ui/api.ts'
import { draftItems, toneLabel } from '../../drafting/drafts-list.ts'
import { draftPlan } from '../../drafting/plan.ts'
import type { itemView } from '../../drafting/items.ts'
import type { ItemRecord } from '../../drafting/records.ts'
import { canPrepare, SavedDraft, takesDraft } from './SavedDraft.tsx'
import { Outcome, useLoaded, useRun, SelectField } from '../../ui/kit.tsx'
import type { Team } from '../../ui/types.ts'
import type { Members, Venue } from '../../venues/ui/types.ts'
import { LAPSES, profile, type Lapse } from '../../profile.ts'

const key = () => crypto.randomUUID()
const LAPSE_WORDS: Record<Lapse, string> = { expire: 'Let it expire', reassign: 'Hand it to the next member', next_slot: 'Move it to the next opening' }
const inDays = (days: number) => { const at = new Date(Date.now() + days * 86_400_000); return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) }

interface Props {
  venue: Venue; routes: string[]; members: Members; team: Team; me: { id: string; role: string }
  products: Array<{ id: string; name: string }>
  selection?: { id: string; revision: number }
}

export function HandoffStart(props: Props) {
  const { venue, routes, me, selection } = props
  const [open, setOpen] = useState<'handoff' | 'show_hn' | null>(null)
  if (selection) return <div style={{ marginTop: 12, overflowWrap: 'anywhere' }}>
    {takesDraft(venue) && !['viewer', 'poster'].includes(me.role) && selection.id && selection.revision > 0
      ? <SavedForm {...props} selection={selection} />
      : <p className="st-error" role="alert">This selection cannot be handed off here. Review the draft and venue rules.</p>}
    <Link className="st-quiet-link" to="/app/venues/$venueId" params={{ venueId: venue.id }}>Back to venue</Link>
  </div>
  // A venue the company's account posts to takes a scheduled post instead; one with no route open takes nothing.
  if (routes.includes('publish') || (!routes.includes('handoff_draft') && !routes.includes('handoff_brief'))) return null
  if (['viewer', 'poster'].includes(me.role)) return null
  const hn = venue.url && new URL(venue.url).hostname === 'news.ycombinator.com'
  const close = () => setOpen(null)
  if (open === 'handoff' && takesDraft(venue)) return <DraftChoice {...props} onClose={close} />
  return open ? <NewForm {...props} showHn={open === 'show_hn'} onClose={close} />
    : <div className="st-actions" style={{ marginTop: 12 }}>
      {hn ? <button className="st-button pill primary" type="button" onClick={() => setOpen('show_hn')}>Prepare Show HN</button> : null}
      <button className={hn ? 'st-button pill' : 'st-button pill primary'} type="button" onClick={() => setOpen('handoff')}>Hand off</button>
    </div>
}

function Timing({ showHn }: { showHn?: boolean }) {
  return <>
    <label className="st-field">Due<input name="due" type="date" required defaultValue={inDays(2)} min={inDays(0)} /></label>
    {showHn ? null : <SelectField label="If it is not posted by then" name="lapse" defaultValue={profile.handoffLapse}>
      {LAPSES.map(lapse => <option key={lapse} value={lapse}>{LAPSE_WORDS[lapse]}</option>)}</SelectField>}
  </>
}

function candidate({ venue, me }: Props, item: ItemRecord) {
  return item.venue_id === venue.id && item.product_id && canPrepare(me, item.person_id)
    && item.format === 'post' && !item.master_id && !item.account_id && ['draft', 'ready', 'held'].includes(String(item.state))
}

function DraftChoice(props: Props & { onClose(): void }) {
  const { venue, team, products, onClose } = props
  const [newDraft, setNewDraft] = useState(false)
  const { data, error, refresh } = useLoaded(async () => {
    const lists = await Promise.all(['draft', 'ready', 'held'].map(state => draftItems(state, venue.id)))
    return lists.flat().filter(item => candidate(props, item) && (!item.handoff || item.handoff.prepared_revision))
  })
  if (newDraft || data?.length === 0) return <NewForm {...props} />
  return <div style={{ marginTop: 12 }}>
    {error ? <p className="st-error" role="alert">{error} <button type="button" onClick={() => void refresh()}>Reload drafts</button></p>
      : data ? <>
        <h3 className="st-venue-sub">Saved drafts</h3>
        <ul className="st-list" aria-label="Saved drafts" style={{ maxHeight: '24rem', overflowY: 'auto' }}>
          {data.map(item => <li key={item.id} className="st-row">
            <div className="st-row-main">
              <div className="st-name">{team.items.find(p => p.id === item.person_id)?.display_name ?? 'Former teammate'} · {products.find(p => p.id === item.product_id)?.name}</div>
              <div className="st-meta">{String(item.text).slice(0, 80)}</div>
              <div className="st-meta">Draft {item.id}</div>
              {item.tone_status ? <div className="st-meta">{toneLabel[item.tone_status]}</div> : null}
              <Link className="st-quiet-link" to="/app/venues/$venueId" params={{ venueId: venue.id }} search={{ item: item.id, revision: item.revision }}>
                Review revision {item.revision}
              </Link>
              {item.handoff ? <span className="st-meta"> · {item.handoff.item_revision === item.revision ? 'Handed off' : 'Hand-off withdrawn'}</span> : null}
            </div>
          </li>)}
        </ul>
      </> : <p role="status">Loading saved drafts…</p>}
    <div className="st-actions" style={{ marginTop: 12 }}>
      <button type="button" className="st-button pill" onClick={() => setNewDraft(true)}>New draft or brief</button>
      <button type="button" className="st-button pill" onClick={onClose}>Cancel</button>
    </div>
  </div>
}

function SavedForm(props: Props & { selection: { id: string; revision: number } }) {
  const { venue, team, members, me, products, selection } = props
  const navigate = useNavigate()
  const { busy, message, run } = useRun()
  const { data: item, error, refresh } = useLoaded(() => runAction<Awaited<ReturnType<typeof itemView>>>(
    'stump.drafts.revise', { action: 'get', item_id: selection.id }))
  if (error) return <p className="st-error" role="alert">{error} <button type="button" onClick={() => void refresh()}>Check saved draft</button></p>
  if (!item) return <p role="status">Checking saved draft…</p>
  if (item.id !== selection.id || !candidate(props, item)) return <p className="st-error" role="alert">This draft is unavailable for hand-off at {venue.name}.</p>
  const person = team.items.find(p => p.id === item.person_id)
  const member = members.items.find(m => m.person_id === item.person_id)
  const product = products.find(p => p.id === item.product_id)
  const plan = draftPlan(item.options)
  const thread = plan?.thread_url ?? item.options.thread_url ?? item.options.post_url
  const current = item.revision === selection.revision
  const held = item.tone_status && item.tone_status !== 'released' ? toneLabel[item.tone_status] : null
  const active = person?.status === 'active' && person.role !== 'viewer' && product
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!item || busy || !current || !active || item.handoff || held) return
    const form = new FormData(event.currentTarget)
    const result = await run(async () => {
      try {
        const made = await runAction<{ id: string }>('stump.handoffs.prepare', { action: 'prepare', idempotency_key: key(),
          item_id: selection.id, expected_revision: selection.revision, person_id: item.person_id, product_id: item.product_id,
          venue_id: venue.id, due_at: new Date(`${String(form.get('due'))}T17:00:00`).toISOString(), lapse: String(form.get('lapse')) })
        if (!made?.id) throw new Error('Missing hand-off confirmation')
        return made
      } catch (cause) {
        // The reply can be lost after commit. Read this ID again before offering another attempt.
        await refresh()
        throw cause
      }
    })
    if (result) await navigate({ to: '/app/handoffs/$handoffId', params: { handoffId: result.id } })
  }
  if (item.handoff) return <>
    <p role="status">This draft already has a hand-off.</p>
    {!current ? <p className="st-error" role="alert">You selected revision {selection.revision}. The current draft is revision {item.revision}.</p> : null}
    <SavedDraft draft={item} venue={venue} person={me} team={team} busy={busy} />
  </>
  return <>
    <h3>Hand off saved draft</h3>
    <div>{product?.name} · {person?.display_name} {member ? `(${member.handle})` : '· Joins first'}</div>
    <p className="st-meta">Draft {item.id} · Revision {item.revision}</p>
    <Link className="st-quiet-link" to="/app/compose" search={{ item: item.id }}>Review in Compose</Link>
    {!current ? <p className="st-error" role="alert">You selected revision {selection.revision}. Review revision {item.revision} in Compose before handing it off.</p>
      : held ? <p className="st-error" role="alert">{held}. Check the tone review in Compose before handing off.</p>
      : !active ? <p className="st-error" role="alert">Check the product and active team member before handing off.</p>
        : <form onSubmit={submit} aria-label={`Hand off saved draft at ${venue.name}`}>
          <blockquote style={{ whiteSpace: 'pre-wrap', marginInline: 0 }}>{String(item.text)}</blockquote>
          {typeof thread === 'string' ? <p className="st-meta">Thread · {thread}</p> : null}
          {plan ? <p className="st-meta">Preferred {plan.time} {plan.note}</p> : null}
          {item.media.map(file => <p key={file.id} className="st-meta">{file.name} · {file.alt || 'No alt text'}</p>)}
          <div className="st-form"><Timing /></div>
          <p className="st-note">{person.display_name} posts by hand. Preparing this draft sends no message and schedules no post.</p>
          <Outcome message={message} />
          <button className="st-button primary pill" type="submit" disabled={busy}>Hand off revision {item.revision}</button>
        </form>}
  </>
}

function NewForm({ venue, routes, members, team, me, products, showHn, onClose }: Props & { showHn?: boolean; onClose(): void }) {
  const navigate = useNavigate()
  const { busy, message, run } = useRun()
  const editor = ['owner', 'admin', 'editor'].includes(me.role)
  // Members first (a non-member gets the venue's join steps), then the rest of the team who post; a contributor hands off only to themselves.
  const memberIds = new Set(members.items.map(member => member.person_id))
  const people = team.items.filter(person => person.status !== 'removed' && person.role !== 'viewer' && (editor || person.id === me.id))
    .sort((a, b) => Number(memberIds.has(b.id)) - Number(memberIds.has(a.id)))
  const draftable = !showHn && routes.includes('handoff_draft')
  const listed = new Set(venue.products.map(product => product.product_id))
  const choices = [...products].sort((a, b) => Number(listed.has(b.id)) - Number(listed.has(a.id)))
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget), text = String(form.get('text') ?? '').trim(), thread = String(form.get('thread') ?? '').trim()
    const common = { idempotency_key: key(), venue_id: venue.id, person_id: String(form.get('person')),
      product_id: String(form.get('product')), due_at: new Date(`${String(form.get('due'))}T17:00:00`).toISOString() }
    const made = await run(() => showHn
      ? runAction<{ id: string }>('stump.launches.kit', { ...common, action: 'show_hn', title: String(form.get('title')), demo_url: String(form.get('demo')), destination: String(form.get('destination')) })
      : runAction<{ id: string }>('stump.handoffs.prepare', { ...common, action: 'prepare', lapse: String(form.get('lapse')),
        ...(thread ? { thread_url: thread } : {}), ...(draftable && text ? { text } : draftable && form.get('generate') ? { generate: true } : {}) }))
    if (made) await navigate({ to: '/app/handoffs/$handoffId', params: { handoffId: made.id } })
  }
  if (!choices.length) return <p className="st-meta" style={{ marginTop: 12 }}>Add your product first in <a href="/app/settings/brand">Brand</a>, then hand off.</p>
  return <form onSubmit={submit} aria-label={showHn ? "Prepare Show HN" : `Hand off at ${venue.name}`} style={{ marginTop: 12 }}>
    <div className="st-form">
      <SelectField label={showHn ? "Maker" : "Who posts"} name="person" required defaultValue={people.find(person => person.status === 'active')?.id}>
        {people.map(person => <option key={person.id} value={person.id} disabled={person.status !== 'active'}>
          {person.display_name}{person.status !== 'active' ? ' (has not signed in yet)' : memberIds.has(person.id) ? '' : ' (joins first)'}</option>)}</SelectField>
      <SelectField label="Product" name="product" required>{choices.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</SelectField>
      <Timing showHn={showHn} />
      {showHn ? <>
        <label className="st-field">Show HN title<input name="title" required maxLength={80} defaultValue="Show HN: " /></label>
        <label className="st-field">Demo link<input name="demo" type="url" required maxLength={2048} placeholder="https://" /></label>
        <SelectField label="What can visitors do?" name="destination" required defaultValue="">
          <option value="" disabled>Choose a destination type</option>
          <option value="try">Try the working demo or product</option>
          <option value="signup_only">See a landing page, sign up or join a waitlist</option>
        </SelectField>
      </> : <>
        <label className="st-field">Thread (optional)<input name="thread" type="url" maxLength={2048} placeholder="https://" autoComplete="off" /></label>
      </>}
    </div>
    {draftable ? <>
      <p className="st-note">Pasting words creates a separate draft at revision 1. To keep a draft’s history, choose the saved draft.</p>
      <label className="st-field" style={{ marginTop: 12 }}>Draft (optional)<textarea name="text" rows={3} maxLength={25_000} placeholder="Leave empty for a brief with talking points" /></label>
      <label className="st-field st-check"><input name="generate" type="checkbox" style={{ width: 18, height: 18, margin: 0 }} />Or draft it with your AI provider</label>
    </> : showHn ? <p className="st-note">The maker gets the demo link and facts, then writes and submits the post on Hacker News.</p>
      : <p className="st-note">{venue.name} bans AI-written text: the member gets talking points and facts, and writes their own words.</p>}
    <Outcome message={message} />
    <div className="st-actions" style={{ marginTop: 12 }}>
      <button className="st-button primary pill" type="submit" disabled={busy || !people.length}>{showHn ? 'Prepare brief' : 'Hand off'}</button>
      <button className="st-button pill" type="button" onClick={onClose}>Cancel</button>
    </div>
  </form>
}
