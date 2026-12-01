import { Link, createFileRoute } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import type { Campaign, candidates, workspace } from '../stump/campaigns/store.ts'
import { EDITORS, READERS, type Role } from '../stump/people/roles.ts'
import { me, runAction } from '../stump/ui/api.ts'
import { Chip, Outcome, PanelTitle, SelectField, useLoaded, useRun, when, words } from '../stump/ui/kit.tsx'

type Search = { campaign?: string }
export const Route = createFileRoute('/app/campaigns')({
  validateSearch: (search: Record<string, unknown>): Search => ({
    campaign: typeof search.campaign === 'string' && search.campaign.length <= 64 ? search.campaign : undefined,
  }),
  component: CampaignsPage,
})

type Workspace = Awaited<ReturnType<typeof workspace>>
type Candidates = Awaited<ReturnType<typeof candidates>>
type Member = Workspace['items'][number]
const action = <T,>(name: string, fields: Record<string, unknown> = {}) =>
  runAction<T>('stump.calendar.plan', { action: name, ...fields })
const kindLabel = (item: Pick<Member, 'format'>) => item.format === 'handoff' ? 'Hand-off' : words(item.format)

function CampaignsPage() {
  const { campaign } = Route.useSearch()
  const { data, error } = useLoaded(me)
  const role = data?.person.role as Role | undefined
  return <article className="st-page">
    <h1>Campaigns</h1>
    <HydrationUnit>
      {error ? <p className="st-error" role="alert">{error}</p> : null}
      {!role && !error ? <p role="status">Loading campaigns…</p> : null}
      {role && !READERS.includes(role) ? <p>Your role does not have access to company campaigns.</p> : null}
      {role && READERS.includes(role) ? campaign
        ? <CampaignWorkspace key={campaign} id={campaign} editor={EDITORS.includes(role)} />
        : <CampaignList editor={EDITORS.includes(role)} /> : null}
    </HydrationUnit>
  </article>
}

function CampaignList({ editor }: { editor: boolean }) {
  const navigate = Route.useNavigate()
  const { data, error } = useLoaded(() => action<{ items: Campaign[] }>('campaign_list'))
  const [creating, setCreating] = useState(false)
  return <>
    {editor && !creating ? <button type="button" className="st-button primary" onClick={() => setCreating(true)}>New campaign</button> : null}
    {creating ? <CreateCampaign onCancel={() => setCreating(false)} onCreate={id => void navigate({ search: { campaign: id } })} /> : null}
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {!data && !error ? <p role="status">Loading campaigns…</p> : null}
    {data?.items.length === 0 ? <p>No campaigns yet.</p> : null}
    {data?.items.length ? <ul className="st-list">{data.items.map(campaign =>
      <li className="st-row" key={campaign.id}>
        <div className="st-row-main">
          <Link className="st-name" to="/app/campaigns" search={{ campaign: campaign.id }}>{campaign.name}</Link>
          <div className="st-meta">{campaign.product_name} · {dateRange(campaign)}</div>
          <div>{campaign.goal}</div>
        </div>
        <Chip>{campaign.archived_at ? 'Archived' : 'Active'}</Chip>
      </li>
    )}</ul> : null}
  </>
}

function CreateCampaign({ onCancel, onCreate }: { onCancel(): void; onCreate(id: string): void }) {
  const { data, error } = useLoaded(() => runAction<{ items: { id: string; name: string }[] }>('stump.brand.manage', { action: 'product_list' }))
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const campaign = await run(() => action<Campaign>('campaign_create', fields))
    if (campaign) onCreate(campaign.id)
  }
  return <section className="st-panel" aria-labelledby="new-campaign">
    <PanelTitle id="new-campaign">New campaign</PanelTitle>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data?.items.length === 0 ? <p><Link to="/app/settings/brand">Add a product in Brand</Link> to start a campaign.</p> : null}
    <form className="st-form" onSubmit={submit}>
      <label className="st-field">Name<input name="name" maxLength={120} required /></label>
      <SelectField label="Product" name="product_id" defaultValue="" required>
        <option value="" disabled>Choose a product</option>
        {data?.items.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
      </SelectField>
      <label className="st-field">Goal<textarea name="goal" maxLength={1000} rows={2} required /></label>
      <label className="st-field">Start date<input name="starts_on" type="date" required /></label>
      <label className="st-field">End date<input name="ends_on" type="date" required /></label>
      <label className="st-field">UTM campaign name<input name="utm_campaign" placeholder="december-launch" maxLength={120} required /></label>
      <div className="st-actions">
        <button className="st-button primary" disabled={busy || !data?.items.length}>Create campaign</button>
        <button type="button" className="st-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
    <Outcome message={message} />
  </section>
}

const formatDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
const day = (value: string) => formatDay.format(new Date(`${value}T00:00:00Z`))
const dateRange = (campaign: Campaign) => campaign.starts_on === campaign.ends_on
  ? day(campaign.starts_on) : `${day(campaign.starts_on)} – ${day(campaign.ends_on)}`

function CampaignWorkspace({ id, editor }: { id: string; editor: boolean }) {
  const { data, error, refresh } = useLoaded(() => action<Workspace>('campaign_get', { campaign_id: id }))
  const { busy, message, run } = useRun()
  const campaign = data?.campaign
  async function archive() {
    const result = await run(() => action<Campaign>('campaign_archive', { campaign_id: id }), () => 'Campaign archived.')
    if (result) await refresh()
  }
  return <>
    <Link to="/app/campaigns" search={{}}>All campaigns</Link>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {!data && !error ? <p role="status">Loading campaign…</p> : null}
    {data && campaign ? <>
      <section className="st-panel" aria-labelledby="campaign-heading">
        <div className="st-panel-head">
          <PanelTitle id="campaign-heading">{campaign.name}</PanelTitle>
          <Chip>{campaign.archived_at ? 'Archived' : 'Active'}</Chip>
        </div>
        <p className="st-meta">{campaign.product_name} · {dateRange(campaign)}</p>
        <p>{campaign.goal}</p>
        <p className="st-meta">UTM campaign <code>{campaign.utm_campaign}</code></p>
        {editor && !campaign.archived_at ? <button type="button" className="st-button" disabled={busy} onClick={() => void archive()}>Archive campaign</button> : null}
        <Outcome message={message} />
      </section>
      <section className="st-panel" aria-labelledby="campaign-results">
        <PanelTitle id="campaign-results">Recorded results</PanelTitle>
        {data.results.entries ? <ul className="st-list">
          {Object.entries(data.results.states).map(([state, total]) => <li key={state}>{words(state)} <strong>{total.toLocaleString()}</strong></li>)}
          {data.results.metrics.map(metric => <li key={metric.key}>{words(metric.key)} <strong>{metric.total.toLocaleString()}</strong></li>)}
        </ul> : <p>No ledger entries for this campaign yet.</p>}
      </section>
      <section className="st-panel" aria-labelledby="campaign-work">
        <PanelTitle id="campaign-work">Campaign work</PanelTitle>
        {data.items.length ? <ul className="st-list">{data.items.map(item =>
          <li className="st-row" key={`${item.kind}:${item.id}`}>
            <div className="st-row-main">
              {item.kind === 'handoff' ? <Link className="st-name" to="/app/handoffs/$handoffId" params={{ handoffId: item.id }}>{item.label}</Link>
                : <Link className="st-name" to="/app/compose" search={{ item: item.id }}>{item.label}</Link>}
              <div className="st-meta">{kindLabel(item)}{item.planned_at ? ` · ${when(item.planned_at)}` : ''}</div>
              {item.preview.length ? <details>
                <summary>Preview with link tags</summary>
                {item.preview.map((text, index) => <p key={index} className="st-campaign-preview">{text}</p>)}
              </details> : null}
            </div>
            <Chip>{words(item.state)}</Chip>
          </li>
        )}</ul> : <p>No posts, pitches or hand-offs in this campaign yet.</p>}
        {editor && !campaign.archived_at ? <AddWork id={id} onAdd={refresh} /> : null}
      </section>
      <Launches campaign={campaign} launches={data.launches} canEdit={editor && !campaign.archived_at} refresh={refresh} />
    </> : null}
  </>
}

const launchStates = { planned: 'Planned', launched: 'Launched', cancelled: 'Cancelled' }

function Launches({ campaign, launches, canEdit, refresh }: {
  campaign: Campaign; launches: Workspace['launches']; canEdit: boolean; refresh(): Promise<void>
}) {
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>, verb: 'create' | 'state', launchId?: string) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = Object.fromEntries(new FormData(form))
    const result = await run(() => action(`campaign_launch_${verb}`, { campaign_id: campaign.id, launch_id: launchId, ...fields }),
      () => verb === 'create' ? 'Launch added.' : 'Launch status saved.')
    if (!result) return
    if (verb === 'create') form.reset()
    await refresh()
  }
  return <section className="st-panel" aria-labelledby="campaign-launches">
    <PanelTitle id="campaign-launches">Launches</PanelTitle>
    {launches.length ? <ul className="st-list">{launches.map(launch =>
      <li className="st-row" key={launch.id}>
        <div className="st-row-main">
          <strong>{launch.name}</strong>
          <div className="st-meta">{day(launch.planned_on)}</div>
        </div>
        {canEdit ? <form className="st-actions" onSubmit={event => void submit(event, 'state', launch.id)}>
          <SelectField label={`Status for ${launch.name}`} name="launch_state" key={launch.state} defaultValue={launch.state} disabled={busy}>
            {Object.entries(launchStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </SelectField>
          <button className="st-button" disabled={busy}>Save status</button>
        </form> : <Chip>{launchStates[launch.state]}</Chip>}
      </li>
    )}</ul> : <p>No launches in this campaign yet.</p>}
    {canEdit ? <form className="st-form" onSubmit={event => void submit(event, 'create')}>
      <label className="st-field">Launch name<input name="name" maxLength={120} required /></label>
      <label className="st-field">Launch date<input name="planned_on" type="date" min={campaign.starts_on} max={campaign.ends_on} required /></label>
      <div><button className="st-button primary" disabled={busy}>Add launch</button></div>
    </form> : null}
    <Outcome message={message} />
  </section>
}

function AddWork({ id, onAdd }: { id: string; onAdd(): Promise<void> }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const { data, error, refresh } = useLoaded(() => action<Candidates>('campaign_candidates', { campaign_id: id, q: query }))
  const { busy, message, run } = useRun()
  const match = data?.items.find(item => `${item.kind}:${item.id}` === selected)
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSelected('')
    void refresh()
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!match) return
    const result = await run(() => action('campaign_add', { campaign_id: id, member_kind: match.kind, member_id: match.id }), () => 'Added to campaign.')
    if (result) { setSelected(''); await Promise.all([refresh(), onAdd()]) }
  }
  return <>
    <h3>Add work</h3>
    <form className="st-actions" onSubmit={search}>
      <label className="st-field">Find work for this product<input value={query} maxLength={150} onChange={event => setQuery(event.target.value)} /></label>
      <button className="st-button" disabled={busy}>Search</button>
    </form>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data?.items.length === 0 ? <p>No available work matches.</p> : null}
    {data?.items.length ? <form className="st-form" onSubmit={add}>
      <SelectField label="Work to add" value={selected} onChange={event => setSelected(event.target.value)} required>
        <option value="" disabled>Choose a post, pitch or hand-off</option>
        {data.items.map(item => <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>{kindLabel(item)} · {item.label} · {words(item.state)}</option>)}
      </SelectField>
      <div><button className="st-button primary" disabled={busy || !match}>Add to campaign</button></div>
    </form> : null}
    <Outcome message={message} />
  </>
}
