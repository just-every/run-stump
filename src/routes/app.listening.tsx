import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { profile } from '../stump/profile.ts'
import { ActionError, explain, me, runAction } from '../stump/ui/api.ts'
import { Icon } from '../stump/ui/icons.tsx'
import { Empty, MoreMenu, Outcome, Parts, accountWord, useLoaded, useRun, SelectField } from '../stump/ui/kit.tsx'
import type { Idea } from '../stump/ideas/model.ts'
import { flagLine, type Flag } from '../stump/drafting/view.ts'
import { CONTRIBUTORS, type Role } from '../stump/people/roles.ts'
import { downloadCsv } from '../stump/ui/download.ts'
import { DEFAULT_WATCH_INTERVAL } from '../stump/watches/cadence.ts'
import { CATEGORY_MAX_LENGTH, matchingWatches, WATCH_QUERY_MAX_LENGTH } from '../stump/watches/category.ts'
import { DeliveryHistory, destinationNote } from '../stump/watches/DeliveryHistory.tsx'
import { listeningStyles } from '../stump/watches/styles.ts'
import type { BlockedAuthor, FindingList, FindingView, PollView, WatchList, WatchView } from '../stump/watches/ui-types.ts'
import { JOB_WORDS, chipsFor, jobOf, pollWords } from '../stump/watches/finding-view.ts'
import { schemas } from '../stump/watches/model.ts'
import { MentionTrends, SOURCE_NAMES } from '../stump/watches/MentionTrends.tsx'

export const Route = createFileRoute('/app/listening')({
  // `act` opens the focal finding's job at once (Today's "Draft a reply" lands here).
  validateSearch: (search: Record<string, unknown>): { watch?: string; finding?: string; act?: true; history?: boolean; offset?: number } => ({
    ...(typeof search.watch === 'string' ? { watch: search.watch } : {}),
    ...(typeof search.finding === 'string' && search.finding.length >= schemas.finding_id.minLength && search.finding.length <= schemas.finding_id.maxLength ? { finding: search.finding } : {}),
    ...(search.act === true || search.act === 'true' ? { act: true as const } : {}),
    ...(typeof search.history === 'boolean' ? { history: search.history } : {}),
    ...(typeof search.offset === 'number' && Number.isSafeInteger(search.offset) && search.offset >= 0 ? { offset: search.offset } : {}),
  }),
  component: Listening,
})

const key = () => crypto.randomUUID()
const KINDS: Record<string, string> = SOURCE_NAMES
const NEW_WATCH = '+new'
const HISTORY_PAGE_SIZE = 50, RANKED_PAGE_SIZE = 100
const alertNotice = (watch: WatchView) => {
  const affected = (['slack', 'webhook'] as const).filter(channel =>
    watch.alerts?.[channel]?.requires_confirmation || watch.alerts?.[channel]?.blocked_by)
  return affected.length ? `Check ${affected.map(channel => channel === 'slack' ? 'Slack' : 'webhook').join(' and ')}` : null
}
const kindsOf = (watch: WatchView) => [...new Set(watch.sources.map(source => KINDS[source.kind]))].join(', ') || 'No sources yet'
const intervalOptions = [5, 15, 30, 60, 240]
const intervalLabel = (minutes: number) => minutes % 60 ? `${minutes} minutes` : minutes === 60 ? '1 hour' : `${minutes / 60} hours`

/** A refusal in its own words where the door gave them, else the app's plain words. */
const plain = (error: unknown) => error instanceof ActionError && typeof error.fields.reason === 'string' ? error.fields.reason : explain(error)

function ago(iso: string | null): string {
  if (!iso) return ''
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`
  if (minutes < 60 * 48) return 'yesterday'
  return `${Math.round(minutes / 1440)}d ago`
}
function until(iso: string | null): string {
  if (!iso) return 'soon'
  const minutes = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60_000))
  return minutes < 1 ? 'now' : minutes < 60 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`
}

function Listening() {
  const search = Route.useSearch(), navigate = useNavigate({ from: '/app/listening' })
  const watches = useLoaded(async () => {
    const who = await me()
    const [list, products, targets] = await Promise.all([runAction<WatchList>('stump.watches.manage', { action: 'list' }),
      runAction<{ items: Array<{ id: string; name: string }> }>('stump.brand.manage', { action: 'product_list' }).catch(() => ({ items: [] })),
      who.actions.includes('stump.drafts.preview') ? runAction<{ items: Account[] }>('stump.drafts.preview', { action: 'targets' }).catch(() => ({ items: [] as Account[] })) : Promise.resolve({ items: [] as Account[] })])
    return { me: who, list, products: products.items, accounts: targets.items }
  })
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null)
  const [mentionsRevision, setMentionsRevision] = useState(0)
  const [query, setQuery] = useState('')
  const allWatches = watches.data?.list.items ?? []
  const items = matchingWatches(allWatches, query)
  const selected = items.find(watch => watch.id === search.watch) ?? items[0] ?? null
  const canBrowseHistory = selected?.history_source === 'brand24'
  const history = canBrowseHistory && (search.history ?? selected.sources.length === 0)
  const selectedId = selected?.id
  const focused = !search.watch || selectedId === search.watch ? search.finding : undefined
  const offset = selectedId === search.watch ? search.offset ?? 0 : 0
  const findings = useLoaded(async () => {
    if (!selectedId) return null
    const page = await runAction<FindingList>('stump.findings.work', {
      action: 'list', watch_id: selectedId, ...(focused ? { finding_id: focused } : {}),
      ...(history ? { history_offset: offset, limit: HISTORY_PAGE_SIZE } : { offset, limit: RANKED_PAGE_SIZE }),
    })
    return { ...page, history, offset, focused }
  }, JSON.stringify([selectedId, focused, history, offset]))
  const current = findings.data
  const page = !findings.error && current && current.watch.id === selectedId && current.history === history && current.offset === offset && current.focused === focused ? current : null
  const focusedFinding = page?.items.find(item => item.id === focused)
  useEffect(() => { if (focusedFinding && !editing) document.getElementById(`finding-${focusedFinding.id}`)?.scrollIntoView({ block: 'center' }) }, [editing, focusedFinding])
  const choose = (id: string) => { setEditing(null); void navigate({ search: { watch: id } }) }
  const reload = async () => { await watches.refresh(); await findings.refresh(); setMentionsRevision(value => value + 1) }
  const role = watches.data?.me.person.role ?? 'viewer'
  const mayEdit = ['owner', 'admin', 'editor'].includes(role)
  // With no watches yet the screen is the new-watch form itself (U5); Cancel leaves the empty state with its one action.
  const none = !!watches.data && !allWatches.length
  const [setAside, setSetAside] = useState(false)
  const { busy: exporting, message: exportMessage, run: runExport } = useRun()
  async function exportCsv() {
    const result = await runExport(() => runAction<{ csv: string; rows: number }>('stump.watches.manage', { action: 'export_csv', q: query }),
      data => `Exported ${data.rows} ${data.rows === 1 ? 'watch' : 'watches'}.`)
    if (!result) return
    downloadCsv(result.csv, 'stump-watches.csv')
  }
  return <HydrationUnit>
    <style>{listeningStyles}</style>
    <section className="st-page st-listen" aria-labelledby="listening-title">
      <h1 id="listening-title">Listening</h1>
      <p className="st-lead">{profile.listeningDescription}</p>
      {watches.data?.me.actions.includes('stump.mentions.report') ? <MentionTrends revision={mentionsRevision} onOpenFinding={() => { setEditing(null); setQuery('') }} /> : null}
      {watches.error ? <p className="st-error">{watches.error}</p> : null}
      {none ? mayEdit && !setAside
        ? <div className="st-card st-listen-first"><Editor role={role} onDone={async id => { await reload(); choose(id) }} onCancel={() => setSetAside(true)} /></div>
        : <Empty title="No watches yet" actions={mayEdit ? <button className="st-button primary" type="button" onClick={() => setSetAside(false)}>+ New watch</button> : undefined}>
          A watch follows Hacker News, feeds, Bluesky, Mastodon and public Discourse forums for threads you could answer.</Empty> : null}
      {watches.data && !none ? <div className="st-listen-grid">
        <div className="st-card" aria-label="Your watches">
          <h2>Your watches</h2>
          <label className="st-field">Search watches<input type="search" value={query} maxLength={WATCH_QUERY_MAX_LENGTH}
            disabled={editing !== null} onChange={event => setQuery(event.target.value)} /></label>
          <button className="st-button" type="button" disabled={exporting || !items.length} onClick={() => void exportCsv()}>Export CSV</button>
          <Outcome message={exportMessage} />
          {!items.length ? <p className="st-meta" role="status">No watches match.</p> : null}
          {/* At phone width the watches are one picker; New watch is its last choice, below the focal finding in weight. */}
          {items.length ? <select className="st-pick" aria-label="Watch" value={editing === 'new' ? NEW_WATCH : selected?.id ?? ''} onChange={event => event.target.value === NEW_WATCH ? setEditing('new') : choose(event.target.value)}>
            {items.map(watch => <option key={watch.id} value={watch.id}>{watch.category ? `${watch.name} · ${watch.category}` : watch.name}</option>)}
            {mayEdit ? <option value={NEW_WATCH}>+ New watch</option> : null}
          </select> : null}
          <ul className="st-watches st-watches-list">
            {items.map(watch => <li key={watch.id}>
              <button type="button" className="st-watch" aria-current={watch.id === selected?.id} onClick={() => choose(watch.id)}>
                <span className="st-watch-mark" aria-hidden="true">{watch.id === selected?.id ? <Icon name="check" /> : null}</span>
                <span className="st-watch-main"><span className="st-watch-name">{watch.name}</span><span className="st-meta"><Parts parts={[watch.category, kindsOf(watch), `${watch.findings.total} ${watch.findings.total === 1 ? 'finding' : 'findings'}`, watch.muted ? 'muted' : null, alertNotice(watch)]} /></span></span>
              </button>
            </li>)}
          </ul>
          {mayEdit ? <button className={items.length ? 'st-button primary st-new-watch' : 'st-button primary'} type="button" onClick={() => setEditing('new')}>+ New watch</button> : null}
        </div>
        {editing || selected ? <div className="st-card" aria-label={editing ? 'Watch' : 'Top findings'}>
          {editing === 'new' ? <Editor role={role} onDone={async id => { setQuery(''); await reload(); choose(id) }} onCancel={() => setEditing(null)} /> : null}
          {editing === 'edit' && selected ? <Editor key={selected.id} role={role} watch={selected} blocked={watches.data?.list.blocked_authors ?? []} onDone={async () => { setEditing(null); await reload() }} onCancel={() => setEditing(null)} /> : null}
          {!editing ? <Findings key={selected?.id} watch={selected} data={page} error={findings.error} focus={focused} act={search.act === true} may={mayEdit}
            history={history} offset={offset}
            context={{ me: watches.data?.me.person.id ?? '', role, maySaveIdeas: watches.data?.me.actions.includes('stump.ideas.manage') === true, products: watches.data?.products ?? [], accounts: watches.data?.accounts ?? [] }}
            onFocus={id => void navigate({ search: { ...search, watch: selected?.id, finding: id, act: undefined } })}
            onPage={offset => void navigate({ search: { watch: selected?.id, history, offset } })}
            onHistory={canBrowseHistory && selected.sources.length ? () => void navigate({ search: { watch: selected.id, history: !history } }) : undefined}
            onEdit={() => setEditing('edit')} onChange={reload} /> : null}
        </div> : null}
      </div> : null}
    </section>
  </HydrationUnit>
}

interface Account { id: string; network: string; handle: string; display_name: string | null; state: string }
/** What a finding's action needs: who is acting, the products and the accounts that can reply. */
interface Context { me: string; role: string; maySaveIdeas: boolean; products: Array<{ id: string; name: string }>; accounts: Account[] }

function Findings({ watch, data, error, focus, act, may, history, offset, context, onFocus, onPage, onHistory, onEdit, onChange }: { watch: WatchView | null; data: FindingList | null; error: string | null; focus?: string; act: boolean; may: boolean; history: boolean; offset: number; context: Context; onFocus(id: string): void; onPage(offset: number): void; onHistory?(): void; onEdit(): void; onChange(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const [expanded, setExpanded] = useState(false)
  if (!watch) return <><h2>Top findings</h2><p className="st-listen-none">Create a watch to see the threads worth answering.</p></>
  async function checkNow() {
    await run(() => runAction<PollView>('stump.watches.manage', { action: 'poll', watch_id: watch!.id, idempotency_key: key() }),
      result => pollWords(result, watch!))
    await onChange()
  }
  const discourseIssues = watch.sources.filter(source => source.kind === 'discourse' && (source.last_error || source.forum_retry_at))
  const failing = discourseIssues.some(source => source.key === watch.last_error?.source) ? null : watch.last_error
  const showHn = watch.sources.some(source => source.hn_story_id)
  // Each thread is listed once, at its best finding's rank, saying how many more findings it holds; a finding opened by its
  // own link (an alert's) is always listed.
  const threads: Array<{ finding: FindingView; more: number }> = []
  const listed = new Map<string, { finding: FindingView; more: number }>()
  for (const finding of data?.items ?? []) {
    const thread = showHn || finding.source === 'discourse' ? finding.url : finding.thread_url ?? finding.url, first = listed.get(thread)
    if (first && finding.id !== focus) { first.more += 1; continue }
    const row = { finding, more: 0 }
    if (!first) listed.set(thread, row)
    threads.push(row)
  }
  const next = data?.next_offset
  const canExpand = !history && data && threads.length < data.items.length
  const displayed = expanded && canExpand ? data.items.map(finding => ({ finding, more: 0 })) : threads
  // A linked finding can be appended outside this page. Give it no page
  // number and keep each thread's original position when grouping replies.
  const pageSize = history ? HISTORY_PAGE_SIZE : RANKED_PAGE_SIZE
  const ranks = new Map(data?.items.map((item, index) => [item.id, index < pageSize && offset + index < data.total ? offset + index + 1 : null]))
  const focalId = threads.find(row => row.finding.id === focus)?.finding.id ?? threads[0]?.finding.id
  return <>
    <div className="st-card-head">
      <h2>{history ? 'Brand24 mentions' : 'Top findings'}</h2>
      {/* Checking now and editing the watch are the header's one ⋯ menu, below the focal finding in weight. */}
      {may ? <MoreMenu items={[{ label: busy ? 'Checking…' : 'Check now', run: () => checkNow() }, ...(showHn ? [] : [{ label: 'Edit watch', run: onEdit }])]} /> : null}
    </div>
    {onHistory ? <button className="st-button" type="button" onClick={onHistory}>{history ? 'Top findings' : 'Browse Brand24 history'}</button> : null}
    {!history ? <p className="st-meta st-listen-next">{watch.muted ? 'Muted, alerts are off' : `Next check ${until(watch.next_poll_at)}`}</p> : null}
    <Outcome message={message} />
    {!history ? <DeliveryHistory watch={watch} onRefresh={onChange} /> : null}
    {discourseIssues.map(source => <div key={source.key} className="st-banner error" role="status">
      <strong>{source.url}{source.category ? ` · ${source.category}` : ''}</strong>
      {source.last_error ? <p>{source.last_error.message}.</p> : null}
      {source.forum_retry_at && source.last_error?.retry_at !== source.forum_retry_at
        ? <p>The forum has asked Stump to wait.</p> : null}
      {source.next_poll_at ? <span>Next check <time dateTime={source.next_poll_at}>{until(source.next_poll_at)}</time>.</span> : null}
    </div>)}
    {failing ? <div className="st-banner error" role="status">The last check failed {ago(failing.at)}: {failing.message}. Earlier findings are kept.</div> : null}
    {error ? <p className="st-error">{error}</p> : null}
    {focus && data && !data.items.some(finding => finding.id === focus) ? <p className="st-meta" role="status">This finding is no longer available in this watch.</p> : null}
    {data && !data.items.length ? <p className="st-listen-none">{history ? 'No Brand24 mentions on this page.' : offset ? 'No findings on this page.' : showHn ? 'No Show HN comments yet.' : 'No findings yet. Matches from the last 30 days and anything new will show here.'}</p> : null}
    {!data && !error ? <p className="st-listen-none">Loading findings.</p> : null}
    {!history && data && data.total > offset ? <p className="st-meta" role="status">
      Findings {offset + 1}–{Math.min(offset + pageSize, data.total)} of {data.total}
      {data.items.length > Math.min(pageSize, data.total - offset) ? ' plus the linked finding' : ''}
    </p> : null}
    {canExpand ? <button className="st-button" type="button" onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Group by thread' : 'Show every finding on this page'}
    </button> : null}
    <ol className="st-findings">
      {displayed.map(({ finding, more }) => <Finding key={finding.id} finding={finding} rank={ranks.get(finding.id) ?? null} more={more} watch={watch} focal={finding.id === focalId} act={act && finding.id === focus} may={may} context={context}
        onFocus={() => onFocus(finding.id)} onChange={onChange} />)}
    </ol>
    {!history && data && (offset > 0 || next != null) ? <nav className="st-actions st-spaced" aria-label="Ranked finding pages">
      {offset > 0 ? <button className="st-button" type="button" onClick={() => onPage(0)}>Start over</button> : null}
      {offset > RANKED_PAGE_SIZE ? <button className="st-button" type="button" onClick={() => onPage(offset - RANKED_PAGE_SIZE)}>Previous findings</button> : null}
      {next != null ? <button className="st-button" type="button" onClick={() => onPage(next)}>Next findings</button> : null}
      <span className="st-meta">Rankings can change between pages. Start over after changes.</span>
    </nav> : null}
    {history && data && (offset > 0 || data.total > HISTORY_PAGE_SIZE) ? <nav className="st-actions st-spaced" aria-label="Brand24 history pages">
      {offset > 0 ? <button className="st-button" type="button" onClick={() => onPage(Math.max(0, offset - HISTORY_PAGE_SIZE))}>Newer mentions</button> : null}
      {offset + HISTORY_PAGE_SIZE < data.total ? <button className="st-button" type="button" onClick={() => onPage(offset + HISTORY_PAGE_SIZE)}>Older mentions</button> : null}
    </nav> : null}
  </>
}

/** "2 more in this thread", for the findings a listed thread holds beyond the one shown. */
const threadMore = (more: number) => more ? `${more} more in this thread` : null

/** A title cut at a word, never inside one. */
function wordClip(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const cut = clean.endsWith('…') ? clean.slice(0, -1).trimEnd() : clean
  if (cut.length <= max && !clean.endsWith('…')) return clean
  const head = cut.slice(0, max), space = head.lastIndexOf(' ')
  return `${(space > max * 0.5 ? head.slice(0, space) : head).replace(/[\s,.;:–—-]+$/, '')}…`
}

/** The site a finding is on, as a person names it: news.ycombinator.com. */
const siteOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'its site' } }

function Finding({ finding, rank, more: inThread, watch, focal, act, may, context, onFocus, onChange }: { finding: FindingView; rank: number | null; more: number; watch: WatchView; focal: boolean; act: boolean; may: boolean; context: Context; onFocus(): void; onChange(): Promise<void> }) {
  const { run } = useRun()
  const capture = useRun()
  const navigate = useNavigate()
  async function saveIdea() {
    const idea = await capture.run(() => runAction<Idea>('stump.ideas.manage', { action: 'create', finding_id: finding.id, idempotency_key: key() }))
    if (idea) await navigate({ to: '/app/ideas', search: { idea: idea.id } })
  }
  const feedback = useRun()
  const job = context.role === 'viewer' ? null : jobOf(finding)
  const [working, setWorking] = useState(focal && act && !!job)
  const chips = chipsFor(finding, watch, context.products)
  const adjustment = finding.reason_details.find(reason => reason.factor === 'marks')
  const showHn = watch.sources.some(source => source.hn_story_id)
  const title = wordClip(showHn ? finding.text : finding.title || finding.text) || siteOf(finding.url)
  const source = KINDS[finding.source] ?? finding.source
  const date = finding.source === 'brand24' ? finding.published_at?.slice(0, 10) : ago(finding.published_at)
  const isDiscoursePost = finding.source === 'discourse' && finding.kind === 'post'
  const openLabel = showHn && !finding.refusal ? 'Reply on Hacker News ↗' : isDiscoursePost ? 'Open post ↗' : 'Open thread ↗'
  // A row past the first reads as a title, one meta line and its first chip (H16); the thread opens from its ⋯ menu.
  const shown = focal ? chips : adjustment
    ? [{ label: adjustment.points > 0 ? 'raised by team feedback' : 'lowered by team feedback', title: adjustment.label }]
    : chips.slice(0, 1)
  const hidden = focal ? [] : chips.slice(adjustment ? 0 : 1)
  async function mark(useful: boolean) {
    await feedback.run(async () => {
      await runAction('stump.findings.work', { action: 'mark', finding_id: finding.id, useful, idempotency_key: key() })
      // Keep the marked finding open if the revised ranking moves it away from the top.
      onFocus()
      await onChange()
    })
  }
  return <li className={focal ? 'st-finding focal' : 'st-finding'} id={`finding-${finding.id}`}>
    <span className="st-numeral" aria-hidden="true">{rank}</span>
    <div className="st-finding-body">
      <h3>{focal ? title : <button type="button" className="st-finding-title" onClick={onFocus}>{title}</button>}</h3>
      <div className="st-meta">{focal ? <Parts parts={[source, finding.category?.name, date, finding.author, finding.points !== null && finding.source === 'hn' ? `${finding.points}\u00a0points` : null, threadMore(inThread)]} />
        : [source, finding.category?.name, finding.source === 'discourse' ? finding.author : null, date, threadMore(inThread)].filter(Boolean).join(' · ')}</div>
      {shown.length ? <ul className="st-chips" aria-label="Why it ranks here">
        {shown.map(chip => <li className="st-chip" key={chip.label} title={chip.title}>{chip.label}</li>)}
        {hidden.length ? <li className="st-meta st-chip-more" title={hidden.map(chip => chip.label).join(', ')}>+{hidden.length} more {hidden.length === 1 ? 'reason' : 'reasons'}</li> : null}
      </ul> : null}
      {focal && adjustment ? <p className="st-meta st-finding-feedback-reason">{adjustment.label}</p> : null}
      {focal && finding.reason_details.length ? <details className="st-meta">
        <summary>Ranking details</summary>
        <ul>{finding.reason_details.filter(reason => reason.factor !== 'marks').map(reason => <li key={reason.factor}>{reason.label}</li>)}</ul>
      </details> : null}
      {/* Opened, a finding shows what it says where it matched, so it can be judged here before leaving for the thread. */}
      {focal && finding.excerpts.length ? <div className="st-finding-quote" aria-label="Where it matched">{finding.excerpts.map((passage, index) => <p key={index}>{passage}</p>)}</div> : null}
      {focal && finding.refusal ? <p className="st-meta">{finding.refusal.reason}{finding.refusal.source_url
        ? <> <a href={finding.refusal.source_url} target="_blank" rel="noopener noreferrer">Read the rule</a></> : null}</p> : null}
      {focal ? <div className="st-finding-actions">
        {job && !working ? <button type="button" className="st-button primary" onClick={() => setWorking(true)}>{JOB_WORDS[job]} <Icon name="arrowRight" /></button> : null}
        {/* A hand-off goes to a member of a venue: with no venue recorded for this thread's site, the way there is to add it. */}
        {!job && context.role !== 'viewer' && !finding.venue && finding.routes.some(route => route.startsWith('handoff')) ? <a className="st-quiet-link" href="/app/venues?add=1">Add {siteOf(finding.url)} as a venue to hand this off</a> : null}
        {context.maySaveIdeas ? <button className="st-button outline" type="button" disabled={capture.busy} onClick={() => void saveIdea()}>Save as idea</button> : null}
        <a className="st-open-link" href={finding.url} target="_blank" rel="noopener noreferrer">{openLabel}</a>
        {isDiscoursePost && finding.thread_url ? <a className="st-open-link" href={finding.thread_url} target="_blank" rel="noopener noreferrer">Open topic ↗</a> : null}
      </div> : null}
      {capture.message ? <Outcome message={capture.message} /> : null}
      {focal && CONTRIBUTORS.includes(context.role as Role) ? <>
        <div className="st-finding-feedback" role="group" aria-label="Finding relevance feedback">
          <button type="button" className="st-button" aria-pressed={finding.useful === true} disabled={feedback.busy} onClick={() => void mark(true)}>Useful</button>
          <button type="button" className="st-button" aria-pressed={finding.useful === false} disabled={feedback.busy} onClick={() => void mark(false)}>Not useful</button>
        </div>
        {feedback.message ? <Outcome message={feedback.message} /> : null}
      </> : null}
      {focal && working && job === 'reply' ? <ReplyForm finding={finding} context={context} onClose={() => setWorking(false)} /> : null}
      {focal && working && job && job !== 'reply' ? <HandOffForm finding={finding} watch={watch} context={context} onClose={() => setWorking(false)} /> : null}
    </div>
    {may || !focal ? <MoreMenu items={[
      ...(focal ? [] : [{ label: openLabel, run: () => { window.open(finding.url, '_blank', 'noopener,noreferrer') } }]),
      ...(may ? [{ label: watch.muted ? 'Unmute watch' : 'Mute watch', run: async () => { await run(() => runAction('stump.watches.manage', { action: 'mute', watch_id: watch.id, muted: !watch.muted, idempotency_key: key() })); await onChange() } }] : []),
      ...(may && finding.author && finding.source !== 'brand24' ? [{ label: 'Block author', run: async () => { await run(() => runAction('stump.watches.manage', { action: 'block_author', watch_id: watch.id, handle: finding.author, source: finding.source, idempotency_key: key() })); await onChange() } }] : []),
      ...(may && (finding.routes.includes('dismiss') || finding.source === 'brand24') ? [{ label: 'Dismiss', run: async () => { await run(() => runAction('stump.findings.work', { action: 'dismiss', finding_id: finding.id, idempotency_key: key() })); await onChange() } }] : []),
    ]} /> : <span />}
  </li>
}

/** A reply from one of the company's accounts on the thread's network: drafted, checked, then posted (STUMP-DRAFT-001, the draft check, the publisher). */
function ReplyForm({ finding, context, onClose }: { finding: FindingView; context: Context; onClose(): void }) {
  const accounts = context.accounts.filter(account => account.network === finding.source && account.state === 'connected')
  const [account, setAccount] = useState(accounts[0]?.id ?? '')
  const [text, setText] = useState('')
  const [flags, setFlags] = useState<Flag[]>([])
  const [posted, setPosted] = useState<string | null>(null)
  const { busy, message, run } = useRun()
  if (!accounts.length) return <div className="st-finding-work"><p className="st-meta">Connect a {KINDS[finding.source]} account to reply from it. <a href={`/app/settings/accounts?connect=${finding.source}`}>Connect an account</a></p></div>
  async function send(event: FormEvent) {
    event.preventDefault()
    const chosen = accounts.find(item => item.id === account)!
    const draft = await run(() => runAction<{ id: string; flags: Flag[] }>('stump.drafts.write', { action: 'create', format: 'reply', person_id: context.me, account_id: chosen.id, network: chosen.network,
      reply_to: { url: finding.url }, text: text.trim(), ...(context.products[0] ? { product_id: context.products[0].id } : {}), idempotency_key: key() }))
    if (!draft) return
    const holding = draft.flags.filter(flag => flag.blocking)
    setFlags(holding)
    if (holding.length) return
    const out = await run(() => runAction<{ url?: string | null }>('stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: chosen.id, idempotency_key: key() }), () => 'Replied. It is on the ledger.')
    if (out) setPosted(out.url ?? finding.url)
  }
  if (posted) return <div className="st-finding-work"><p className="st-note" role="status">Replied. It is on the <a href="/app/ledger">ledger</a>.</p></div>
  return <form className="st-finding-work" onSubmit={send} aria-label="Draft a reply">
    {accounts.length > 1 ? <SelectField label="From" value={account} onChange={event => setAccount(event.target.value)}>{accounts.map(item => <option key={item.id} value={item.id}>{accountWord(item)}</option>)}</SelectField>
      : <p className="st-meta">From {accountWord(accounts[0]!)}</p>}
    <label className="st-field"><span className="st-sr">Your reply</span><textarea value={text} required maxLength={4000} rows={4} placeholder="Write a reply…" onChange={event => setText(event.target.value)} /></label>
    {flags.length ? <ul className="st-finding-flags">{flags.map((flag, index) => <li key={`${flag.code}-${index}`}>{flagLine(flag)}</li>)}</ul> : null}
    <Outcome message={message} />
    <div className="st-actions">
      <button className="st-button primary" type="submit" disabled={busy || !text.trim()}>Post reply</button>
      <button className="st-button quiet" type="button" onClick={onClose}>Cancel</button>
    </div>
  </form>
}

/** A hand-off to the venue's member who posts there by hand, with the thread and a due day; the brief opens next (STUMP-HANDOFF-001). */
function HandOffForm({ finding, watch, context, onClose }: { finding: FindingView; watch: WatchView; context: Context; onClose(): void }) {
  const venue = finding.venue!
  const navigate = useNavigate()
  const members = useLoaded(() => runAction<{ items: Array<{ person_id: string; display_name: string | null; eligible: boolean }> }>('stump.venues.members', { action: 'list', venue_id: venue.id }))
  const product = context.products.find(item => watch.product_ids.includes(item.id)) ?? context.products[0] ?? null
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const due = new Date(`${String(form.get('due'))}T17:00:00`)
    const made = await run(() => runAction<{ id: string }>('stump.handoffs.prepare', { action: 'prepare', venue_id: venue.id, person_id: String(form.get('person')), product_id: product!.id,
      thread_url: finding.url, ...(finding.source === 'bluesky' ? { format: 'reply' } : {}), due_at: due.toISOString(), lapse: profile.handoffLapse, idempotency_key: key() }))
    if (made) await navigate({ to: '/app/handoffs/$handoffId', params: { handoffId: made.id } })
  }
  if (!product) return <div className="st-finding-work"><p className="st-meta">Add your product first. <a href="/app/settings/brand">Brand</a></p></div>
  const people = members.data?.items ?? []
  if (members.data && !people.length) return <div className="st-finding-work"><p className="st-meta">No one on the team is a member of {venue.name} yet. <a href={`/app/venues/${venue.id}`}>Record a member</a></p></div>
  return <form className="st-finding-work" onSubmit={submit} aria-label="Hand off">
    <div className="st-form">
      <SelectField label={<>Who posts in {venue.name}</>} name="person" required defaultValue={people.find(person => person.eligible)?.person_id ?? people[0]?.person_id}>
        {people.map(person => <option key={person.person_id} value={person.person_id}>{person.display_name ?? 'Teammate'}{person.eligible ? '' : ' (not yet eligible)'}</option>)}</SelectField>
      <label className="st-field">Due<input name="due" type="date" required defaultValue={tomorrow} min={new Date().toISOString().slice(0, 10)} /></label>
    </div>
    <Outcome message={message} />
    <div className="st-actions">
      <button className="st-button primary" type="submit" disabled={busy || !members.data}>Hand off <Icon name="arrowRight" /></button>
      <button className="st-button quiet" type="button" onClick={onClose}>Cancel</button>
    </div>
  </form>
}

type HnTypes = 'both' | 'ask_show' | 'stories' | 'keep'
interface Draft {
  name: string; category: string; all: string; any: string; none: string
  hn: boolean; hnTypes: HnTypes; feeds: string; bluesky: boolean; mastodon: Array<{ instance: string; hashtags: string }>
  discourse: Array<{ url: string; category: string; tag: string }>
  interval: number; minRelevance: number; slack: string; webhookUrl: string; webhookSecret: string
}
const list = (text: string) => text.split(/[,\n]/).map(item => item.trim()).filter(Boolean)
const same = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && b.every(item => a.includes(item))
function draftOf(watch?: WatchView): Draft {
  const hn = watch?.sources.find(source => source.kind === 'hn'), types = hn?.story_types
  return {
    name: watch?.name ?? '', category: watch?.category ?? '', all: (watch?.terms.all ?? []).join(', '), any: (watch?.terms.any ?? []).join(', '), none: (watch?.terms.none ?? []).join(', '),
    hn: watch ? !!hn : true, hnTypes: !types ? 'both' : same(types, ['ask_hn', 'show_hn']) ? 'ask_show' : same(types, ['story']) ? 'stories' : same(types, ['story', 'comment']) ? 'both' : 'keep',
    feeds: (watch?.sources.filter(source => source.kind === 'rss').map(source => source.url) ?? []).join('\n'), bluesky: watch ? watch.sources.some(source => source.kind === 'bluesky') : false,
    mastodon: watch?.sources.filter(source => source.kind === 'mastodon').map(source => ({ instance: source.instance ?? '', hashtags: (source.hashtags ?? []).join(', ') })) ?? [],
    discourse: watch?.sources.filter(source => source.kind === 'discourse').map(source => ({ url: source.url ?? '', category: source.category ?? '', tag: source.tag ?? '' })) ?? [],
    interval: watch?.interval_minutes ?? DEFAULT_WATCH_INTERVAL, minRelevance: watch?.alerts?.immediate_min_relevance ?? 60, slack: '', webhookUrl: '', webhookSecret: '',
  }
}

function Editor({ watch, role, blocked = [], onDone, onCancel }: { watch?: WatchView; role: string; blocked?: BlockedAuthor[]; onDone(id: string): Promise<void>; onCancel(): void }) {
  const [draft, setDraft] = useState(() => draftOf(watch))
  const intervals = [...new Set([...intervalOptions, watch?.interval_minutes ?? DEFAULT_WATCH_INTERVAL])].sort((a, b) => a - b)
  const { busy, message, run } = useRun()
  const admin = role === 'owner' || role === 'admin'
  // Alerts are optional (H15): folded until opened, and open when this watch already sends them.
  const [alertsOpen, setAlertsOpen] = useState(() => !!(watch?.alerts?.slack || watch?.alerts?.webhook))
  const alertsId = `alerts-${watch?.id ?? 'new'}`
  const set = <K extends keyof Draft>(field: K, value: Draft[K]) => setDraft(current => ({ ...current, [field]: value }))
  function setForum(index: number, field: keyof Draft['discourse'][number], value: string) {
    set('discourse', draft.discourse.map((row, at) => at === index ? { ...row, [field]: value } : row))
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    const original = watch?.sources.find(source => source.kind === 'hn')
    const sources = [
      ...(draft.hn ? [{ kind: 'hn', ...(draft.hnTypes === 'ask_show' ? { story_types: ['ask_hn', 'show_hn'] } : draft.hnTypes === 'stories' ? { story_types: ['story'] } : draft.hnTypes === 'keep' && original?.story_types ? { story_types: original.story_types } : {}) }] : []),
      ...list(draft.feeds).map(url => ({ kind: 'rss', url })),
      ...(draft.bluesky ? [{ kind: 'bluesky', ...(watch?.sources.find(source => source.kind === 'bluesky')?.lang ? { lang: watch.sources.find(source => source.kind === 'bluesky')!.lang } : {}) }] : []),
      ...draft.mastodon.filter(row => row.instance.trim()).map(row => ({ kind: 'mastodon', instance: row.instance.trim(), hashtags: list(row.hashtags) })),
      ...draft.discourse.map(row => ({
        kind: 'discourse', url: row.url.trim(), ...(row.category.trim() ? { category: row.category.trim() } : {}), ...(row.tag.trim() ? { tag: row.tag.trim() } : {}),
      })),
    ]
    const terms = { all: list(draft.all), any: list(draft.any), none: list(draft.none) }
    const alerts = { immediate_min_relevance: draft.minRelevance,
      ...(admin && draft.slack.trim() ? { slack: { webhook_url: draft.slack.trim() } } : {}),
      ...(admin && (draft.webhookUrl.trim() || draft.webhookSecret) ? { webhook: { ...(draft.webhookUrl.trim() ? { url: draft.webhookUrl.trim() } : {}), ...(draft.webhookSecret ? { secret: draft.webhookSecret } : {}) } } : {}) }
    const saved = await run(() => runAction<WatchView>('stump.watches.manage', { action: watch ? 'update' : 'create', ...(watch ? { watch_id: watch.id, expected_revision: watch.revision } : {}),
      idempotency_key: key(), name: draft.name, terms, sources, alerts,
      ...(draft.category !== (watch?.category ?? '') ? { category: draft.category } : {}),
      ...(!watch || draft.interval !== watch.interval_minutes ? { interval_minutes: draft.interval } : {}) }))
    if (saved) await onDone(saved.id)
  }
  async function remove(channel: 'slack' | 'webhook') {
    if (!watch) return
    const done = await run(() => runAction('stump.watches.manage', { action: 'update', watch_id: watch.id, idempotency_key: key(), alerts: { [channel]: {} } }), () => 'Removed.')
    if (done !== undefined) await onDone(watch.id)
  }
  async function unblock(author: BlockedAuthor) {
    if (!watch) return
    const done = await run(() => runAction('stump.watches.manage', { action: 'unblock_author', handle: author.handle, ...(author.source ? { source: author.source } : {}), idempotency_key: key() }), () => 'Unblocked. Their posts count from the next check.')
    if (done !== undefined) await onDone(watch.id)
  }
  return <form className="st-editor" onSubmit={submit} aria-label={watch ? 'Edit watch' : 'New watch'}>
    <div className="st-card-head"><h2>{watch ? 'Edit watch' : 'New watch'}</h2></div>
    <label className="st-field">Name<input value={draft.name} onChange={event => set('name', event.target.value)} required maxLength={120} autoComplete="off" /></label>
    <label className="st-field">{profile.watchCategoryLabel}<input value={draft.category} onChange={event => set('category', event.target.value)} maxLength={CATEGORY_MAX_LENGTH} autoComplete="off" /></label>
    <fieldset>
      <legend>What to look for</legend>
      <label className="st-field">Must include all of<input value={draft.all} onChange={event => set('all', event.target.value)} placeholder="clinic, scheduling" autoComplete="off" /></label>
      <label className="st-field">Include any of<input value={draft.any} onChange={event => set('any', event.target.value)} autoComplete="off" /></label>
      <label className="st-field">Never include<input value={draft.none} onChange={event => set('none', event.target.value)} placeholder="hiring" autoComplete="off" /></label>
      <span className="st-note">Separate terms with commas. A term with spaces is an exact phrase.</span>
    </fieldset>
    <fieldset>
      <legend>Where to look</legend>
      <div className="st-source-box">
        <label className="st-check"><input type="checkbox" checked={draft.hn} onChange={event => set('hn', event.target.checked)} />Hacker News</label>
        {draft.hn ? <SelectField label="Which items" value={draft.hnTypes} onChange={event => set('hnTypes', event.target.value as HnTypes)}>
          <option value="both">Stories and comments</option><option value="ask_show">Ask HN and Show HN stories only</option><option value="stories">Stories only</option>{draft.hnTypes === 'keep' ? <option value="keep">As set before</option> : null}
        </SelectField> : null}
      </div>
      <div className="st-source-box">
        <label className="st-field">Feeds, one address per line<textarea value={draft.feeds} onChange={event => set('feeds', event.target.value)} rows={3} autoComplete="off" spellCheck={false}
          style={{ font: 'inherit', border: '1px solid var(--stump-field)', borderRadius: 8, padding: '8px 10px', boxSizing: 'border-box', width: '100%' }} /></label>
        <span className="st-note">Blogs, newsletters, podcasts, GitHub releases and Google Alerts feeds. Reddit is not a source.</span>
      </div>
      <div className="st-source-box"><label className="st-check"><input type="checkbox" checked={draft.bluesky} onChange={event => set('bluesky', event.target.checked)} />Bluesky search</label></div>
      <div className="st-source-box">
        <strong>Mastodon hashtags</strong>
        {draft.mastodon.map((row, index) => <div className="st-form" key={index}>
          <label className="st-field">Instance<input value={row.instance} placeholder="mastodon.social" onChange={event => set('mastodon', draft.mastodon.map((item, at) => at === index ? { ...item, instance: event.target.value } : item))} autoComplete="off" /></label>
          <label className="st-field">Hashtags<input value={row.hashtags} placeholder="healthtech, clinics" onChange={event => set('mastodon', draft.mastodon.map((item, at) => at === index ? { ...item, hashtags: event.target.value } : item))} autoComplete="off" /></label>
          <button className="st-button" type="button" onClick={() => set('mastodon', draft.mastodon.filter((_, at) => at !== index))}>Remove instance</button>
        </div>)}
        <div><button className="st-button" type="button" onClick={() => set('mastodon', [...draft.mastodon, { instance: '', hashtags: '' }])}>Add an instance</button></div>
      </div>
      <div className="st-source-box">
        <strong>Public Discourse forums</strong>
        {draft.discourse.map((row, index) => <div className="st-form" key={index}>
          <label className="st-field">Forum URL<input type="url" required value={row.url} placeholder="https://forum.example.com" onChange={event => setForum(index, 'url', event.target.value)} /></label>
          <label className="st-field">Category slug or ID (optional)<input value={row.category} maxLength={100} onChange={event => setForum(index, 'category', event.target.value)} /></label>
          <label className="st-field">Tag (optional)<input value={row.tag} maxLength={100} onChange={event => setForum(index, 'tag', event.target.value)} /></label>
          <button className="st-button" type="button" onClick={() => set('discourse', draft.discourse.filter((_, at) => at !== index))}>Remove forum</button>
        </div>)}
        <div><button className="st-button" type="button" onClick={() => set('discourse', [...draft.discourse, { url: '', category: '', tag: '' }])}>Add a Discourse forum</button></div>
      </div>
    </fieldset>
    <button className="st-editor-more" type="button" aria-expanded={alertsOpen} aria-controls={alertsId} onClick={() => setAlertsOpen(!alertsOpen)}>
      <Icon name="chevronDown" />Alerts (optional)</button>
    {alertsOpen ? <fieldset id={alertsId}>
      <legend className="st-sr">Alerts</legend>
      <div className="st-form">
        <label className="st-field">Alert right away from relevance<input type="number" min={0} max={100} value={draft.minRelevance} onChange={event => set('minRelevance', Number(event.target.value))} /></label>
        <SelectField label="Check every" value={draft.interval} onChange={event => set('interval', Number(event.target.value))}>{intervals.map(minutes => <option key={minutes} value={minutes}>{intervalLabel(minutes)}</option>)}</SelectField>
      </div>
      {admin ? <>
        {watch?.alerts?.slack ? <div className="st-actions"><span>{destinationNote('slack', watch.alerts.slack)}</span><button className="st-button" type="button" disabled={busy} onClick={() => void remove('slack')}>Remove Slack alerts</button></div> : null}
        <label className="st-field">{watch?.alerts?.slack ? 'Replace the Slack incoming webhook' : 'Slack incoming webhook'}<input value={draft.slack} onChange={event => set('slack', event.target.value)} type="password" autoComplete="off" placeholder="https://hooks.slack.com/services/…" /></label>
        {watch?.alerts?.webhook ? <div className="st-actions"><span>{destinationNote('webhook', watch.alerts.webhook)}</span><button className="st-button" type="button" disabled={busy} onClick={() => void remove('webhook')}>Remove webhook</button></div> : null}
        <div className="st-form">
          <label className="st-field">{watch?.alerts?.webhook ? 'Replace the webhook address' : 'Signed webhook address'}<input type="password" value={draft.webhookUrl} onChange={event => set('webhookUrl', event.target.value)} autoComplete="off" /></label>
          <label className="st-field">{watch?.alerts?.webhook ? 'Replace the signing secret' : 'Signing secret'}<input value={draft.webhookSecret} onChange={event => set('webhookSecret', event.target.value)} type="password" autoComplete="new-password" /></label>
        </div>
        <span className="st-note">Addresses and secrets are stored sealed and never shown again. Changing only the signing secret does not confirm a webhook address.</span>
      </> : <span className="st-note">Owners and admins set Slack and webhook alerts.</span>}
    </fieldset> : null}
    {watch && blocked.length ? <fieldset>
      <legend>Blocked authors</legend>
      <span className="st-note">Blocked on every watch.</span>
      <div className="st-blocked">{blocked.map(author => <button className="st-button" type="button" key={`${author.source ?? ''}:${author.handle}`} disabled={busy} onClick={() => void unblock(author)}>{author.handle}{author.source ? ` on ${KINDS[author.source]}` : ''} · Unblock</button>)}</div>
    </fieldset> : null}
    <Outcome message={message} />
    <div className="st-actions">
      <button className="st-button primary" type="submit" disabled={busy}>{watch ? 'Save watch' : 'Create watch'}</button>
      <button className="st-button" type="button" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}
