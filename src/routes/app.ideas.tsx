import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { IMAGE_MAX_BYTES, IMAGE_TYPES } from '../stump/drafting/image-limits.ts'
import { IDEA_COLUMNS, IDEA_STATES, type Idea, type IdeaState } from '../stump/ideas/model.ts'
import { CONTRIBUTORS, EDITORS, type Role } from '../stump/people/roles.ts'
import { ActionError, explain, me, runAction } from '../stump/ui/api.ts'
import { Chip, Outcome, PanelTitle, Parts, SelectField, accountWord, useLoaded, useRun } from '../stump/ui/kit.tsx'

export const Route = createFileRoute('/app/ideas')({
  validateSearch: (search: Record<string, unknown>): { idea?: string } => typeof search.idea === 'string' ? { idea: search.idea } : {},
  component: IdeasPage,
})

const TOOL = 'stump.ideas.manage'
const PAGE_SIZE = 24
const STATE: Record<IdeaState, string> = { new: 'New', shaping: 'Shaping', ready: 'Ready to draft', drafted: 'Drafted', dropped: 'Dropped' }
const action = <T,>(name: string, args: Record<string, unknown> = {}) => runAction<T>(TOOL, { action: name, ...args })
const write = (name: string, args: Record<string, unknown>) => action<Idea>(name, { ...args, idempotency_key: crypto.randomUUID() })
const lines = (value: FormDataEntryValue | null, separator: RegExp) => String(value ?? '').split(separator).map(piece => piece.trim()).filter(Boolean)
const words = (items: string[]) => items.map(value => ({ id: value, name: value }))
const composeSearch = (draft: NonNullable<Idea['draft']>) => draft.kind === 'master' ? { master: draft.id } : { item: draft.id }

type Choice = { id: string; name: string }
type Options = { products: Choice[]; owners: Array<Choice & { role: Role; status: string }>; tags: string[]; campaigns: string[] }
type Account = { id: string; network: string; handle: string; display_name: string | null; state: string }
type Filters = { tag?: string; product_id?: string; campaign?: string; owner_id?: string; state?: IdeaState }
type Query = Filters & { active_only?: boolean; limit: number; offset: number }
type Page = { items: Idea[]; total: number }

// Keep the same page, or a complete collection that still fits every added filter.
// Widening the search could bring in more ideas even if all the old cards match.
function canKeepPage(previous: Query, next: Query, page: Page) {
  if (previous === next) return true
  if (previous.offset !== next.offset || previous.active_only !== next.active_only) return false
  return (['tag', 'product_id', 'campaign', 'owner_id', 'state'] as const).every(key => {
    const value = next[key]
    if (previous[key] === value) return true
    return !previous[key] && !!value && page.items.length === page.total &&
      page.items.every(idea => key === 'tag' ? idea.tags.includes(value) : idea[key] === value)
  })
}

function IdeasPage() {
  const { idea: selected } = Route.useSearch()
  const navigate = useNavigate({ from: '/app/ideas' })
  const go = useNavigate()
  const [view, setView] = useState<'board' | 'list'>('board')
  const [filters, setFilters] = useState<Filters>({})
  const [offset, setOffset] = useState(0)
  const [creating, setCreating] = useState(false)
  const settings = useLoaded(async () => {
    const who = await me()
    if (!who.actions.includes(TOOL)) return { who, options: null, accounts: [] as Account[] }
    const [options, targets] = await Promise.all([action<Options>('options'), runAction<{ items: Account[] }>('stump.drafts.preview', { action: 'targets' })])
    return { who, options, accounts: targets.items.filter(account => account.state === 'connected') }
  })
  const query = useMemo<Query>(() => {
    const { state, ...common } = filters
    return { ...common, ...(view === 'board' ? { active_only: true } : state ? { state } : {}), limit: PAGE_SIZE, offset }
  }, [filters, view, offset])
  const board = useLoaded(async () => {
    if (!settings.data?.options) return null
    // useLoaded keeps its last result during a refresh. Scope both outcomes to the request.
    try { return { query, page: await action<Page>('list', query) } }
    catch (cause) { return { query, error: explain(cause) } }
  })
  const detail = useLoaded(async () => selected ? action<Idea>('get', { idea_id: selected }) : null)
  const reloadBoard = board.refresh, reloadDetail = detail.refresh
  const available = !!settings.data?.options
  useEffect(() => { void reloadBoard() }, [available, query, reloadBoard])
  useEffect(() => { void reloadDetail() }, [selected, reloadDetail])

  function chooseFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters(current => ({ ...current, [key]: value || undefined }))
    setOffset(0)
  }
  async function refresh() {
    await Promise.all([settings.refresh(), board.refresh(), detail.refresh()])
  }
  const close = () => { setCreating(false); void navigate({ search: {} }) }
  const open = (idea: Idea) => { setCreating(false); void navigate({ search: { idea: idea.id } }) }
  const openDraft = (draft: NonNullable<Idea['draft']>) => go({ to: '/app/compose', search: composeSearch(draft) })
  const options = settings.data?.options
  const person = settings.data?.who.person
  const editor = !!person && EDITORS.includes(person.role as Role)
  const mayWrite = (idea: Idea) => editor || idea.owner_id === person?.id
  const shown = detail.data?.id === selected ? detail.data : null
  const result = board.data?.query === query ? board.data : null
  const page = result?.page
  const total = page?.total ?? 0
  const pastEnd = !!page && offset > 0 && total <= offset
  useEffect(() => {
    if (pastEnd) setOffset(Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE)
  }, [pastEnd, total])
  const items = board.data?.page && canKeepPage(board.data.query, query, board.data.page) ? board.data.page.items : []
  const target = offset ? `page ${offset / PAGE_SIZE + 1}` : 'ideas'
  const range = !pastEnd && total > items.length ? `${offset + 1}–${offset + items.length} of ${total}` : null
  const status = !page || pastEnd ? items.length ? 'Checking matches… More ideas may appear.' : `Loading ${target}…`
    : range ? `Showing ideas ${range}.`
    : !total ? 'No ideas match these filters.'
    : total === 1 ? '1 matching idea.' : `Showing all ${total} matching ideas.`

  const card = (idea: Idea) => <IdeaCard key={idea.id} idea={idea} list={view === 'list'} mayWrite={mayWrite(idea)} editing={shown?.id === idea.id}
    onEdit={() => open(idea)} onChange={refresh} onDraft={openDraft} />
  return <HydrationUnit>
    <section className="st-page st-ideas" aria-labelledby="ideas-title">
      <div className="st-panel-head">
        <h1 id="ideas-title">Ideas</h1>
        {options ? <button className="st-button primary" type="button" onClick={() => { close(); setCreating(true) }}>New idea</button> : null}
      </div>
      {settings.error ? <p role="alert" className="st-error">{settings.error}</p> : null}
      {!settings.data && !settings.error ? <p role="status" className="st-meta">Loading ideas…</p> : null}
      {settings.data && !options ? <p>Your role cannot open the Ideas backlog.</p> : null}
      {selected && detail.error ? <p role="alert" className="st-error">{detail.error} <button type="button" onClick={close}>Close</button></p> : null}
      {options && person && (creating || shown) ? <IdeaEditor key={shown?.id ?? 'new'} idea={creating ? null : shown} personId={person.id}
        options={options} accounts={settings.data?.accounts ?? []} canAssign={editor} canEdit={!shown || mayWrite(shown)}
        onClose={close} onSaved={async idea => { open(idea); await refresh() }} onChange={refresh} onDraft={openDraft} /> : null}
      {options ? <>
        <div className="st-panel st-ideas-filters">
          <div className="st-actions" aria-label="Ideas view" role="group">
            {(['board', 'list'] as const).map(mode => <button key={mode} className={view === mode ? 'st-button primary' : 'st-button outline'} type="button"
              aria-pressed={view === mode} onClick={() => { setView(mode); setOffset(0) }}>{mode === 'board' ? 'Board' : 'List'}</button>)}
          </div>
          <div className="st-form">
            <ChoiceField label="Tag" empty="All tags" options={words(options.tags)} value={filters.tag} onChange={value => chooseFilter('tag', value)} />
            <ChoiceField label="Product" empty="All products" options={options.products} value={filters.product_id} onChange={value => chooseFilter('product_id', value)} />
            <ChoiceField label="Campaign" empty="All campaigns" options={words(options.campaigns)} value={filters.campaign} onChange={value => chooseFilter('campaign', value)} />
            <ChoiceField label="Owner" empty="All owners" options={options.owners} value={filters.owner_id} onChange={value => chooseFilter('owner_id', value)} />
            {view === 'list' ? <ChoiceField label="State" empty="All states" options={IDEA_STATES.map(id => ({ id, name: STATE[id] }))} value={filters.state}
              onChange={value => chooseFilter('state', value as IdeaState | undefined)} /> : null}
          </div>
        </div>
        {result?.error ? <div role="alert" className="st-actions st-error">
          <span>Couldn’t load {target}. {result.error}</span>
          <button type="button" className="st-button outline" onClick={() => { board.setData(null); void reloadBoard() }}>Retry</button>
        </div> : <p role="status" className="st-meta">{status}</p>}
        {items.length ? view === 'board' ? <div className="st-ideas-board" aria-label="Ideas board" aria-busy={!page}>
          {IDEA_COLUMNS.map(state => <section className="st-ideas-column" key={state} aria-label={STATE[state]}>
            <h2>{STATE[state]}</h2>
            {items.some(idea => idea.state === state) ? items.filter(idea => idea.state === state).map(card)
              : page ? <p className="st-meta">{range ? 'None in this column on this page.' : 'No ideas in this column.'}</p> : null}
          </section>)}
        </div> : <section className="st-ideas-list" aria-label="Ideas list" aria-busy={!page}>{items.map(card)}</section> : null}
        {range && total > PAGE_SIZE ? <nav className="st-actions st-ideas-pages" aria-label="Ideas pages">
          <button className="st-button outline" type="button" disabled={offset === 0} onClick={() => setOffset(offset - PAGE_SIZE)}>Previous</button>
          <span className="st-meta">{range}</span>
          <button className="st-button outline" type="button" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </nav> : null}
      </> : null}
    </section>
  </HydrationUnit>
}

function ChoiceField({ label, empty, options, value, onChange }: { label: string; empty: string; options: Choice[]; value?: string; onChange(value: string | undefined): void }) {
  return <SelectField label={label} value={value ?? ''} onChange={event => onChange(event.target.value || undefined)}>
    <option value="">{empty}</option>
    {options.map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
  </SelectField>
}

function IdeaReferences({ idea }: { idea: Idea }) {
  return <div className="st-ideas-reference">
    {idea.finding ? <div className="st-actions">
      <Link to="/app/listening" search={{ watch: idea.finding.watch_id, finding: idea.finding.id }}>Listening finding</Link>
      <a href={idea.finding.url} target="_blank" rel="noopener noreferrer">Source ↗</a>
    </div> : null}
    {idea.links.length ? <ul className="st-list">{idea.links.map(link => <li key={link}><a href={link} target="_blank" rel="noopener noreferrer">{link}</a></li>)}</ul> : null}
    {idea.media.length ? <ul className="st-list" aria-label="Images">{idea.media.map(file => <li key={file.id}>{file.name}{file.alt ? ` · ${file.alt}` : ''}</li>)}</ul> : null}
  </div>
}

function IdeaCard({ idea, list, mayWrite, editing, onEdit, onChange, onDraft }: {
  idea: Idea; list: boolean; mayWrite: boolean; editing: boolean; onEdit(): void; onChange(): Promise<void>; onDraft(draft: NonNullable<Idea['draft']>): Promise<void>
}) {
  const { run, busy, message } = useRun()
  const [drop, setDrop] = useState(false)
  const heading = useId()
  const product = idea.product_name?.trim()
  const details = [idea.owner_name, idea.campaign]
  async function move(state: IdeaState, reason?: string) {
    const updated = await run(() => write('move', { idea_id: idea.id, expected_revision: idea.revision, state, ...(reason ? { reason } : {}) }))
    if (updated) { setDrop(false); await onChange() }
  }
  async function draft() {
    const updated = await run(() => write('convert', { idea_id: idea.id }))
    if (updated?.draft) await onDraft(updated.draft)
  }
  return <article className="st-idea-card st-panel" aria-labelledby={heading}>
    <div className="st-idea-card-head">
      <h3 id={heading}>
        {idea.title}{product && product !== idea.title.trim() ? <span className="st-meta"> · {product}</span> : null}
      </h3>
      {list ? <Chip>{STATE[idea.state]}</Chip> : null}
    </div>
    {details.some(Boolean) ? <p className="st-meta"><Parts parts={details} /></p> : null}
    {idea.tags.length ? <ul className="st-list st-actions" aria-label="Tags">{idea.tags.map(tag => <li key={tag}><Chip>{tag}</Chip></li>)}</ul> : null}
    {idea.notes ? <p className="st-idea-notes">{idea.notes}</p> : null}
    <IdeaReferences idea={idea} />
    {idea.drop_reason ? <p className="st-meta"><strong>Drop reason</strong> {idea.drop_reason}</p> : null}
    <div className="st-actions">
      {idea.draft ? <Link className="st-button outline" to="/app/compose" search={composeSearch(idea.draft)}>Open draft</Link> : null}
      {!idea.draft && mayWrite ? <>
        <button className="st-button outline" type="button" onClick={onEdit}>Edit idea</button>
        {idea.state !== 'dropped' && !editing ? <button className="st-button outline" type="button" disabled={busy} onClick={() => void draft()}>Create draft</button> : null}
      </> : null}
    </div>
    {!idea.draft && mayWrite ? <>
      <SelectField label="Move idea" value={drop ? 'dropped' : idea.state} disabled={busy} onChange={event => {
        const state = event.target.value as IdeaState
        if (state === 'dropped') setDrop(true)
        else { setDrop(false); void move(state) }
      }}>
        {IDEA_STATES.filter(state => state !== 'drafted').map(state => <option key={state} value={state}>{STATE[state]}</option>)}
      </SelectField>
      {drop ? <form className="st-idea-fields" onSubmit={event => {
        event.preventDefault()
        void move('dropped', String(new FormData(event.currentTarget).get('reason')).trim())
      }}>
        <label className="st-field">Drop reason<input name="reason" required maxLength={1000} /></label>
        <div className="st-actions">
          <button className="st-button primary" disabled={busy}>Drop idea</button>
          <button className="st-button outline" type="button" disabled={busy} onClick={() => setDrop(false)}>Cancel</button>
        </div>
      </form> : null}
    </> : null}
    {message ? <Outcome message={message} /> : null}
  </article>
}

function IdeaEditor({ idea, options, accounts, personId, canAssign, canEdit, onClose, onSaved, onChange, onDraft }: {
  idea: Idea | null; options: Options; accounts: Account[]; personId: string; canAssign: boolean; canEdit: boolean
  onClose(): void; onSaved(idea: Idea): Promise<void>; onChange(): Promise<void>; onDraft(draft: NonNullable<Idea['draft']>): Promise<void>
}) {
  const { run, busy, message } = useRun()
  const [formRevision, setFormRevision] = useState(idea?.revision)
  const [dirty, setDirty] = useState(false)
  const heading = useId()
  const owners = options.owners.filter(owner => owner.id === idea?.owner_id || owner.status === 'active' && CONTRIBUTORS.includes(owner.role))
  const editable = canEdit && !idea?.draft
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const fields = {
      title: String(form.get('title')).trim(), notes: String(form.get('notes')),
      links: lines(form.get('links'), /\r?\n/), tags: lines(form.get('tags'), /,/),
      product_id: form.get('product') || null, campaign: String(form.get('campaign')).trim() || null,
      ...(canAssign ? { owner_id: form.get('owner') } : {}),
    }
    const updated = await run(() => idea ? write('edit', { idea_id: idea.id, expected_revision: formRevision, ...fields }) : write('create', fields), () => 'Idea saved.')
    if (updated) {
      setFormRevision(updated.revision)
      setDirty(false)
      await onSaved(updated)
    }
  }
  async function attach(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!idea) return
    const target = event.currentTarget, form = new FormData(target)
    const file = form.get('image')
    if (!(file instanceof File) || !file.size) return
    const uploaded = await run(async () => {
      if (file.size > IMAGE_MAX_BYTES) throw new ActionError('media_too_large', { reason: 'Choose an image under 1.9 MB.' }, 400)
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      return write('attach', { idea_id: idea.id, expected_revision: formRevision, file: { name: file.name, type: file.type, base64: dataUrl.split(',')[1] }, alt: form.get('alt') })
    }, () => 'Image attached.')
    if (uploaded) { setFormRevision(uploaded.revision); target.reset(); await onChange() }
  }
  async function convert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!idea) return
    const accountIds = new FormData(event.currentTarget).getAll('account')
    const drafted = await run(() => write('convert', { idea_id: idea.id, ...(accountIds.length ? { account_ids: accountIds } : {}) }))
    if (drafted?.draft) await onDraft(drafted.draft)
  }
  return <section className="st-panel" aria-labelledby={heading}>
    <div className="st-panel-head">
      <PanelTitle id={heading} icon="list">{idea ? editable ? 'Edit idea' : idea.title : 'New idea'}</PanelTitle>
      <button className="st-button outline" type="button" onClick={onClose}>Close</button>
    </div>
    {idea ? <IdeaReferences idea={idea} /> : null}
    {editable ? <form className="st-idea-fields" onSubmit={save} onChange={() => setDirty(true)}>
      <label className="st-field">Title<input name="title" required maxLength={200} defaultValue={idea?.title} /></label>
      <label className="st-field">Notes<textarea name="notes" rows={4} maxLength={20_000} defaultValue={idea?.notes} /></label>
      <label className="st-field">Links (one per line)<textarea name="links" rows={3} defaultValue={idea?.links.join('\n')} /></label>
      <div className="st-form">
        <label className="st-field">Tags (comma separated)<input name="tags" defaultValue={idea?.tags.join(', ')} /></label>
        <SelectField label="Product" name="product" defaultValue={idea?.product_id ?? ''}>
          <option value="">No product</option>{options.products.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
        </SelectField>
        <label className="st-field">Campaign<input name="campaign" maxLength={120} defaultValue={idea?.campaign ?? ''} /></label>
        {canAssign ? <SelectField label="Owner" name="owner" defaultValue={idea?.owner_id ?? personId}>
          {owners.map(owner => <option key={owner.id} value={owner.id}>{owner.name}</option>)}
        </SelectField> : null}
      </div>
      <div className="st-actions"><button className="st-button primary" disabled={busy}>Save idea</button></div>
    </form> : null}
    {idea && editable ? <form className="st-idea-fields st-idea-secondary" onSubmit={attach}>
      <div className="st-form">
        <label className="st-field">Image<input name="image" type="file" accept={IMAGE_TYPES.join(',')} required /></label>
        <label className="st-field">Alt text<input name="alt" maxLength={2000} /></label>
      </div>
      <div className="st-actions"><button className="st-button outline" disabled={busy}>Attach image</button></div>
    </form> : null}
    {idea && editable && idea.state !== 'dropped' ? <form className="st-idea-fields st-idea-secondary" onSubmit={convert}>
      {accounts.length ? <fieldset>
        <legend>Accounts for variants (optional)</legend>
        <div className="st-actions">{accounts.map(account => <label key={account.id}><input name="account" type="checkbox" value={account.id} /> {accountWord(account)}</label>)}</div>
      </fieldset> : null}
      {dirty ? <p className="st-meta">Save your edits before creating a draft.</p> : null}
      <div className="st-actions"><button className="st-button outline" disabled={busy || dirty}>Create draft</button></div>
    </form> : null}
    {idea?.draft ? <Link className="st-button outline" to="/app/compose" search={composeSearch(idea.draft)}>Open draft</Link> : null}
    {message ? <Outcome message={message} /> : null}
  </section>
}
