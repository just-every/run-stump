import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent, type ReactNode } from 'react'
import { KIT_LIMITS, PRODUCT_HUNT_FIELDS, PRODUCT_HUNT_GUIDE, type ProductHuntKit } from '../../launches/product-hunt.ts'
import { CONTRIBUTORS, EDITORS, type Role } from '../../people/roles.ts'
import { runAction } from '../../ui/api.ts'
import { Outcome, useLoaded } from '../../ui/kit.tsx'
import type { Handoff } from './words.ts'
import { say } from './words.ts'

const TOOL = 'stump.launches.kit'
type Person = { id: string; display_name: string; status: string; role: Role }
type Account = { id: string; handle: string; network: string; state: string; owner: { kind: string } }

function useLaunchAction() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  async function run<T>(tool: string, args: Record<string, unknown>): Promise<T | undefined> {
    setBusy(true)
    setMessage(null)
    try { return await runAction<T>(tool, { ...args, idempotency_key: crypto.randomUUID() }) }
    catch (error) { setMessage({ text: say(error), error: true }); return undefined }
    finally { setBusy(false) }
  }
  return { busy, message, run }
}

function KitFields({ kit }: { kit?: ProductHuntKit }) {
  const [gallery, setGallery] = useState(() => (kit?.gallery ?? [null]).map((image, index) => ({ key: String(index), image })))
  return <>
    <label className="st-field">Product URL<input name="product_url" type="url" required maxLength={2048} defaultValue={kit?.product_url} /></label>
    <label className="st-field">Logo URL<input name="logo_url" type="url" required maxLength={2048} defaultValue={kit?.logo_url} /></label>
    <label className="st-field">Product name<input name="name" required maxLength={KIT_LIMITS.name} defaultValue={kit?.name} /></label>
    <label className="st-field">Tagline<input name="tagline" required maxLength={KIT_LIMITS.tagline} defaultValue={kit?.tagline} /></label>
    <label className="st-field">Description<textarea name="description" rows={4} required maxLength={KIT_LIMITS.description} defaultValue={kit?.description} /></label>
    <fieldset className="st-ho-gallery">
      <legend>Gallery</legend>
      {gallery.map(({ key, image }, index) => <div className="st-ho-gallery-row" key={key}>
        <label className="st-field">Image {index + 1} URL<input name="image_url" type="url" required maxLength={2048} defaultValue={image?.url} /></label>
        <label className="st-field">Image {index + 1} alt text<input name="alt_text" required maxLength={KIT_LIMITS.alt_text} defaultValue={image?.alt_text} /></label>
        {gallery.length > 1 ? <button className="st-button quiet small" type="button" onClick={() => setGallery(gallery.filter(item => item.key !== key))}>Remove image {index + 1}</button> : null}
      </div>)}
      <button className="st-button small" type="button" disabled={gallery.length >= KIT_LIMITS.gallery} onClick={() => setGallery([...gallery, { key: crypto.randomUUID(), image: null }])}>Add image</button>
    </fieldset>
    <label className="st-field">Topics<textarea name="topics" rows={3} required maxLength={KIT_LIMITS.topics * (KIT_LIMITS.topic + 2)} defaultValue={kit?.topics.join('\n')} placeholder="Up to 3, one per line" /></label>
    <label className="st-field">Maker comment<textarea name="maker_comment" rows={5} required maxLength={KIT_LIMITS.maker_comment} defaultValue={kit?.maker_comment} /></label>
  </>
}

function formKit(form: FormData): ProductHuntKit {
  const alts = form.getAll('alt_text')
  return {
    product_url: String(form.get('product_url')), logo_url: String(form.get('logo_url')),
    name: String(form.get('name')), tagline: String(form.get('tagline')), description: String(form.get('description')),
    gallery: form.getAll('image_url').map((url, index) => ({ url: String(url), alt_text: String(alts[index]) })),
    topics: String(form.get('topics')).split(/\r?\n/).map(topic => topic.trim()).filter(Boolean),
    maker_comment: String(form.get('maker_comment')),
  }
}

function KitForm({ kit, children, label, onCancel, onSave }: {
  kit?: ProductHuntKit; children?: ReactNode; label: string; onCancel(): void
  onSave(kit: ProductHuntKit, form: FormData, run: ReturnType<typeof useLaunchAction>['run']): Promise<void>
}) {
  const { busy, message, run } = useLaunchAction()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    await onSave(formKit(form), form, run)
  }
  return <form className="st-ho-launch-form" onSubmit={submit}>
    <KitFields kit={kit} />
    {children}
    <div className="st-actions">
      <button className="st-button primary" type="submit" disabled={busy}>{label}</button>
      <button className="st-button quiet" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
    <Outcome message={message} />
  </form>
}

export function ProductHuntStart({ person }: { person: { id: string; role: string } }) {
  const [open, setOpen] = useState(false)
  if (!CONTRIBUTORS.includes(person.role as Role)) return null
  return open ? <StartForm person={person} onCancel={() => setOpen(false)} />
    : <button className="st-button primary" type="button" onClick={() => setOpen(true)}>Prepare Product Hunt launch</button>
}

function StartForm({ person, onCancel }: { person: { id: string; role: string }; onCancel(): void }) {
  const navigate = useNavigate()
  const { data, error } = useLoaded(() => runAction<{ items: Person[] }>('stump.team.manage', { action: 'list' }))
  const makers = data?.items.filter(member => member.status === 'active' && member.role !== 'viewer'
    && (EDITORS.includes(person.role as Role) || member.id === person.id))
  return <section className="st-ho-card" aria-labelledby="ph-prepare">
    <h2 className="st-panel-title" id="ph-prepare">Product Hunt launch kit</h2>
    <p>The maker schedules the launch from their own account. <a href={PRODUCT_HUNT_FIELDS} target="_blank" rel="noreferrer">Product Hunt submission requirements</a></p>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {makers ? <KitForm label="Hand off to maker" onCancel={onCancel} onSave={async (kit, form, run) => {
      const due = String(form.get('due_at'))
      const result = await run<{ id: string }>(TOOL, { action: 'prepare', kit, person_id: form.get('person_id'), ...(due ? { due_at: new Date(due).toISOString() } : {}) })
      if (result) await navigate({ to: '/app/handoffs/$handoffId', params: { handoffId: result.id } })
    }}>
      <label className="st-field">Maker<select name="person_id" required defaultValue="">
        <option value="" disabled>Choose a person</option>
        {makers.map(maker => <option value={maker.id} key={maker.id}>{maker.display_name}</option>)}
      </select></label>
      <label className="st-field">Scheduling reminder (optional)<input name="due_at" type="datetime-local" /></label>
    </KitForm> : <button className="st-button quiet" type="button" onClick={onCancel}>Cancel</button>}
  </section>
}

export function ProductHuntBrief({ handoff, role, mine, onChanged }: {
  handoff: Handoff; role: string; mine: boolean; onChanged(): void
}) {
  const [editing, setEditing] = useState(false)
  const kit = handoff.launch_kit!
  const canEdit = (mine && role !== 'viewer' || EDITORS.includes(role as Role)) && ['open', 'held'].includes(handoff.state)
  return <div className="st-ho-launch-form">
    <section className="st-ho-card" aria-labelledby="ph-kit">
      <h2 className="st-panel-title" id="ph-kit">Launch kit</h2>
      {editing ? <KitForm kit={kit} label="Save launch kit" onCancel={() => setEditing(false)} onSave={async (updated, _form, run) => {
        if (await run(TOOL, { action: 'edit', handoff_id: handoff.id, expected_revision: handoff.revision, kit: updated })) {
          setEditing(false)
          onChanged()
        }
      }} /> : <>
        <dl className="st-ho-launch-details">
          {kit.product_url ? <><dt>Product URL</dt><dd><a href={kit.product_url} target="_blank" rel="noreferrer">{kit.product_url}</a></dd></> : null}
          {kit.logo_url ? <><dt>Logo</dt><dd><a href={kit.logo_url} target="_blank" rel="noreferrer">Open logo</a></dd></> : null}
          <dt>Product name</dt><dd>{kit.name}</dd>
          <dt>Tagline</dt><dd>{kit.tagline}</dd>
          <dt>Description</dt><dd>{kit.description}</dd>
          <dt>Gallery</dt><dd><ol>{kit.gallery.map(({ url, alt_text }, index) =>
            <li key={index}><a href={url} target="_blank" rel="noreferrer">Image {index + 1}</a> · {alt_text}</li>)}</ol></dd>
          <dt>Topics</dt><dd>{kit.topics.join(', ')}</dd>
          <dt>Maker comment</dt><dd>{kit.maker_comment}</dd>
        </dl>
        {canEdit ? <button className="st-button" type="button" onClick={() => setEditing(true)}>Edit launch kit</button> : null}
      </>}
    </section>
    {handoff.state === 'open' ? <LaunchLink handoff={handoff} mine={mine && role !== 'viewer'} onChanged={onChanged} /> : null}
    {handoff.state === 'posted' && CONTRIBUTORS.includes(role as Role) ? <Announcement handoff={handoff} /> : null}
  </div>
}

function LaunchLink({ handoff, mine, onChanged }: { handoff: Handoff; mine: boolean; onChanged(): void }) {
  const { busy, message, run } = useLaunchAction()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const url = new FormData(event.currentTarget).get('url')
    if (await run('stump.handoffs.check_link', { action: 'record', handoff_id: handoff.id, expected_revision: handoff.revision, url })) onChanged()
  }
  return <section className="st-ho-card" aria-labelledby="ph-schedule">
    <h2 className="st-panel-title" id="ph-schedule">Schedule on Product Hunt</h2>
    <p>{mine ? 'Use your personal Product Hunt account to submit and schedule the kit. Once the launch is public, paste its link here.'
      : `${handoff.person_name ?? 'The assigned maker'} schedules the launch from their own Product Hunt account and records the public link here.`}</p>
    <a className="st-button outline" href={PRODUCT_HUNT_GUIDE} target="_blank" rel="noreferrer">Open Product Hunt launch guide ↗</a>
    {mine ? <form className="st-ho-link" onSubmit={submit}>
      <label className="st-field">Public launch URL<input name="url" type="url" required maxLength={2048} placeholder="https://www.producthunt.com/posts/…" /></label>
      <button className="st-button primary" type="submit" disabled={busy}>Record public launch</button>
    </form> : null}
    <Outcome message={message} />
  </section>
}

function Announcement({ handoff }: { handoff: Handoff }) {
  const { data, error } = useLoaded(() => runAction<{ items: Account[] }>('stump.accounts.connect', { action: 'list' }))
  const { busy, message, run } = useLaunchAction()
  const navigate = useNavigate()
  const accounts = data?.items.filter(account => account.owner.kind === 'company' && account.state === 'connected')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget), account = form.get('account_id')
    const result = await run<{ id: string }>(TOOL, { action: 'announcement', handoff_id: handoff.id, text: form.get('text'), ...(account ? { account_id: account } : {}) })
    if (result) await navigate({ to: '/app/compose', search: { item: result.id } })
  }
  return <section className="st-ho-card" aria-labelledby="ph-announcement">
    <h2 className="st-panel-title" id="ph-announcement">Draft an announcement</h2>
    <p>Stump adds the recorded launch link.</p>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    <form className="st-ho-launch-form" onSubmit={submit}>
      <label className="st-field">Company account<select name="account_id" defaultValue="">
        <option value="">Choose in Compose</option>
        {accounts?.map(account => <option value={account.id} key={account.id}>{account.handle} · {account.network}</option>)}
      </select></label>
      <label className="st-field">Announcement text<textarea name="text" rows={4} required maxLength={4000} defaultValue={`${handoff.launch_kit!.name} is live on Product Hunt. Take a look and tell us what you think.`} /></label>
      <div className="st-actions"><button className="st-button primary" type="submit" disabled={busy}>Create announcement draft</button></div>
    </form>
    <Outcome message={message} />
  </section>
}
