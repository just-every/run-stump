import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { HydrationUnit } from '../../../base/hydration/unit'
import { profile } from '../../profile.ts'
import { me, runAction } from '../../ui/api.ts'
import { downloadCsv } from '../../ui/download.ts'
import { Icon } from '../../ui/icons.tsx'
import { Empty, useLoaded, SelectField } from '../../ui/kit.tsx'
import type { FitSettings } from '../fit.ts'
import { venuesCsv } from '../csv.ts'
import { KIND_FIELDS, STATUS_LABELS } from '../kinds.ts'
import { FitWeightsForm } from './Fit.tsx'
import { ImportPanel } from './ImportPanel.tsx'
import { kindLabel, nextOpenWords, primaryRoute, statusLabel, statusTone } from './labels.ts'
import type { ProductOption, Venue, VenueList } from './types.ts'
import { VenueForm } from './VenueForm.tsx'

interface Filters { kind?: string; status?: string; priority?: string; product_id?: string; include_excluded?: boolean; include_archived?: boolean }
const FILTER_WORDS: Record<keyof Filters, (value: string, products: Map<string, string>) => string> = {
  kind: value => kindLabel(value), status: statusLabel, priority: value => `${value[0]!.toUpperCase()}${value.slice(1)} priority`,
  product_id: (value, products) => products.get(value) ?? 'Product', include_excluded: () => 'Excluded shown', include_archived: () => 'Archived shown',
}

function StatusChip({ status }: { status: string }) {
  const tone = statusTone(status)
  return <span className={`st-chip ${tone}`}><span className={`st-dot${tone === 'ok' ? '' : ' open'}`} aria-hidden="true" />{statusLabel(status)}</span>
}

/** The venue register: search, filters, the table, adding a venue and importing a list (STUMP-VENUE-001, -004). */
export function VenuesPage() {
  const navigate = useNavigate()
  const [query, setQuery] = useState(''), [search, setSearch] = useState('')
  const [filters, setFilters] = useState<Filters>({})
  const [panel, setPanel] = useState<'none' | 'filters' | 'add' | 'import' | 'weights'>('none')
  // Excluded venues stay out of the list until asked for; the count under the table says how many the same view leaves out.
  const { data, error, refresh } = useLoaded(async () => {
    const view = { ...filters, ...(search ? { q: search } : {}) }
    const counted = !filters.include_excluded && !filters.status
    const [who, list, excluded, productList, settings] = await Promise.all([
      me(), runAction<VenueList>('stump.venues.manage', { action: 'list', ...view }),
      counted ? runAction<VenueList>('stump.venues.manage', { action: 'list', ...view, status: 'excluded' }).then(found => found.total) : Promise.resolve(0),
      runAction<{ items: ProductOption[] }>('stump.brand.manage', { action: 'product_list' }),
      runAction<FitSettings>('stump.venues.fit', { action: 'weights' }),
    ])
    return { me: who, list, excluded, products: productList.items, settings }
  })
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 250); return () => clearTimeout(timer) }, [query])
  // ?import=1 (from first-run setup) opens the import panel; ?add=1 (from an empty Today) opens the add form.
  useEffect(() => { const asked = new URLSearchParams(window.location.search); if (asked.get('import')) setPanel('import'); else if (asked.get('add')) setPanel('add') }, [])
  useEffect(() => { void refresh() }, [filters, search, refresh])
  const editor = data ? ['owner', 'admin', 'editor'].includes(data.me.person.role) : false
  const owner = data?.me.person.role === 'owner'
  const products = useMemo(() => new Map(data?.products.map(product => [product.id, product.name])), [data?.products])
  const applied = Object.entries(filters).filter(([, value]) => value !== undefined && value !== false) as Array<[keyof Filters, string | boolean]>
  const empty = data && data.list.total === 0 && !data.excluded && !applied.length && !search
  const set = (name: keyof Filters, value: string | boolean | undefined) => setFilters(current => ({ ...current, [name]: value === '' ? undefined : value }))
  const changed = () => { void refresh() }

  return <HydrationUnit>
    <section className="st-page st-venues" aria-labelledby="venues-title" style={{ maxWidth: 1120 }}>
      <h1 id="venues-title">Venues</h1>
      {empty ? null : <p className="st-sub">{profile.venues.intro}</p>}
      {error ? <p className="st-error" role="alert">{error}</p> : null}
      {empty && panel === 'none' ? <div className="st-venues-empty">
        <Empty title="Add your first venue" actions={editor || owner ? <>
          {editor ? <button className="st-button primary pill" type="button" onClick={() => setPanel('add')}>Add your first venue</button> : null}
          {owner ? <button className="st-button pill outline" type="button" onClick={() => setPanel('import')}>Import a venue list</button> : null}
        </> : undefined}>{profile.venues.empty}</Empty>
      </div> : <>
        <div className="st-toolbar" role="search">
          <div className="st-grow st-search-field"><Icon name="search" /><input className="st-search" type="search" disabled={!data && !error} aria-label="Search venues" placeholder="Search venues…" value={query} onChange={event => setQuery(event.target.value)} /></div>
          <button className="st-button pill outline" type="button" aria-expanded={panel === 'filters'} onClick={() => setPanel(panel === 'filters' ? 'none' : 'filters')}>Filters{applied.length ? ` (${applied.length})` : ''}</button>
          {editor && products.size ? <button className="st-button pill outline" type="button" aria-expanded={panel === 'weights'} onClick={() => setPanel(panel === 'weights' ? 'none' : 'weights')}>Fit weights</button> : null}
          {editor ? <button className="st-button primary pill st-end" type="button" onClick={() => setPanel('add')}>+ Add venue</button> : null}
        </div>
        {applied.length ? <div className="st-chips st-applied" aria-label="Applied filters">{applied.map(([name, value]) =>
          <button key={name} className="st-chip" type="button" aria-label={`Remove filter ${FILTER_WORDS[name](String(value), products)}`} onClick={() => set(name, undefined)}>{FILTER_WORDS[name](String(value), products)} ×</button>)}</div> : null}
        {panel === 'filters' ? <div className="st-card" aria-label="Filters">
          <div className="st-form">
            <SelectField label="Kind" value={filters.kind ?? ''} onChange={event => set('kind', event.target.value)}><option value="">Any kind</option>{Object.entries(KIND_FIELDS).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</SelectField>
            <SelectField label="Status" value={filters.status ?? ''} onChange={event => set('status', event.target.value)}><option value="">Any status</option>{Object.entries(STATUS_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</SelectField>
            <SelectField label="Priority" value={filters.priority ?? ''} onChange={event => set('priority', event.target.value)}><option value="">Any priority</option>{['top', 'high', 'medium', 'low'].map(item => <option key={item} value={item}>{item[0]!.toUpperCase() + item.slice(1)}</option>)}</SelectField>
            <SelectField label="Product" value={filters.product_id ?? ''} onChange={event => set('product_id', event.target.value)}><option value="">Any product</option>{[...products].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</SelectField>
          </div>
          <div className="st-actions" style={{ marginTop: 12 }}>
            <label><input type="checkbox" checked={filters.include_excluded === true} onChange={event => set('include_excluded', event.target.checked || undefined)} /> Show excluded</label>
            <label><input type="checkbox" checked={filters.include_archived === true} onChange={event => set('include_archived', event.target.checked || undefined)} /> Show archived</label>
          </div>
        </div> : null}
      </>}
      {panel === 'add' && data ? <VenueForm products={data.products} onDone={venue => { setPanel('none'); void navigate({ to: '/app/venues/$venueId', params: { venueId: venue.id } }) }} onCancel={() => setPanel('none')} onImport={owner ? () => setPanel('import') : undefined} /> : null}
      {panel === 'import' ? <ImportPanel onChanged={changed} onClose={() => setPanel('none')} /> : null}
      {panel === 'weights' && data ? <FitWeightsForm settings={data.settings} onSaved={() => { setPanel('none'); changed() }} onCancel={() => setPanel('none')} /> : null}
      {data && !empty ? data.list.items.length ? <div className="st-table-panel"><table className="st-table st-linked">
        <thead><tr><th>Venue</th><th className="st-cell">Kind</th><th className="st-cell">Status</th><th className="st-cell">Route</th><th className="st-cell">Next open</th></tr></thead>
        <tbody>{data.list.items.map(venue => <Row key={venue.id} venue={venue} productId={filters.product_id} open={() => void navigate({ to: '/app/venues/$venueId', params: { venueId: venue.id } })} />)}</tbody>
      </table></div> : <p className="st-note">No venues match.</p> : null}
      {data && !empty ? <p className="st-note">{data.list.items.length < data.list.total ? `Showing ${data.list.items.length} of ` : ''}{data.list.total} {data.list.total === 1 ? 'venue' : 'venues'}
        {data.list.items.length ? <> · <button className="st-value" type="button" onClick={() => downloadCsv(venuesCsv(data.list.items), 'venues.csv')}>Export shown venues as CSV</button></> : null}
        {data.excluded ? <> · <button className="st-value" type="button" style={{ minHeight: 0, padding: 0, color: 'inherit' }} onClick={() => set('include_excluded', true)}>Show {data.excluded} excluded</button></> : null}
        {owner && panel !== 'import' ? <> · <button className="st-value" type="button" style={{ minHeight: 0, padding: 0, color: 'inherit' }} onClick={() => setPanel('import')}>Import a venue list</button></> : null}</p> : null}
      {data?.list.items.length ? <p className="st-note">
        This directory snapshot omits notes, drafts and fit reasons. Only exclusions use <code>reason</code>.
        Open <code>venue_path</code> in this installation to compare venue revisions.
        Check <strong>Rules</strong>, <strong>Why it fits</strong> and override reasons under <strong>Products</strong>.
        Reimport can’t restore this evidence.
      </p> : null}
    </section>
  </HydrationUnit>
}

function Row({ venue, productId, open }: { venue: Venue; productId?: string; open(): void }) {
  const route = primaryRoute(venue), kind = kindLabel(venue.kind, venue.platform, venue.name)
  const fit = productId ? venue.products.find(product => product.product_id === productId) :
    venue.products.reduce<Venue['products'][number] | undefined>((best, product) => (product.ranking?.score ?? -1) > (best?.ranking?.score ?? -1) ? product : best, undefined)
  return <tr onClick={open}>
    <td>
      <Link to="/app/venues/$venueId" params={{ venueId: venue.id }} onClick={event => event.stopPropagation()}>{venue.name}</Link>
      {venue.archived ? <span className="st-chip" style={{ marginLeft: 8 }}>Archived</span> : null}
      {venue.url ? <div className="st-meta" style={{ overflowWrap: 'anywhere' }}>{venue.url}</div> : null}
      {venue.category ? <div className="st-meta">{profile.venues.category?.label ?? 'Category'} · {venue.category}</div> : null}
      <div className="st-rowline">{[kind, statusLabel(venue.status), route].filter(Boolean).join(' · ')}</div>
      {venue.priority || fit?.ranking ? <div className="st-meta">
        {venue.priority ? `${venue.priority[0]!.toUpperCase()}${venue.priority.slice(1)} priority` : null}
        {venue.priority && fit?.ranking ? ' · ' : null}
        {fit?.ranking ? `Fit ${fit.ranking.score}/100${!productId && fit.name ? ` for ${fit.name}` : ''}${fit.ranking.override ? ' (override)' : ''}` : null}
      </div> : null}
    </td>
    <td className="st-cell">{kind}</td>
    <td className="st-cell"><StatusChip status={venue.status} /></td>
    <td className="st-cell">{route ? <span className="st-chip ok">{route}</span> : '–'}</td>
    <td className="st-cell">{nextOpenWords(venue)}</td>
  </tr>
}
