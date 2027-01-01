import { useState, type FormEvent } from 'react'
import branding from '../../../branding.json'
import { RELEASE_AT_ONCE } from '../../imports/release.ts'
import { runAction } from '../../ui/api.ts'
import { FilePick, Outcome, PanelTitle, useLoaded, useRun, when } from '../../ui/kit.tsx'
import { FieldChanges } from './FieldChanges.tsx'
import { applyPlan, ImportError, planFile, settlePlan, undoPlan, type Kept, type Plan, type Settling } from '../../venues/ui/importer.ts'

// Switching from Buffer (STUMP-IMPORT-001): the answers of Buffer's API, their
// dry run, apply and Undo through the import door, and the queued posts and
// drafts that wait until the person confirms Buffer no longer holds them.
const SOURCE = 'buffer'
const NETWORKS: Record<string, string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon', linkedin: 'LinkedIn' }
const key = () => crypto.randomUUID()
const WORDS: Record<string, string> = {
  source_raw_reader_failed: 'This is not a Buffer file Stump can read. Save the answers of Buffer\'s API, as the guide to switching from Buffer shows.',
  undo_incomplete: 'Undo is still in progress. Select Undo last import to continue.',
  owner_required: 'Only the owner can import.',
}
const explain = (error: unknown) => error instanceof ImportError ? (typeof error.details.reason === 'string' ? error.details.reason : null) ?? WORDS[error.code] ?? `The import was refused: ${error.code.replace(/_/g, ' ')}.` : error instanceof Error ? error.message : 'Something went wrong. Try again.'
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

interface Item { id: string; state: string; network: string | null; account_id: string | null; text: string | null; parts: string[] | null; flags: Array<{ code: string; blocking?: boolean; reason?: string; text?: string }>; scheduled_at: string | null; hold: { kind?: string; clearance?: { at: number } } | null; options: { source_post?: { from?: string } } }
interface Account { id: string; network: string; handle: string }
interface Summary { channels?: number; sent?: number; queued?: number; drafts?: number; history_only?: number; warnings?: string[] }
interface Status { head: { planId?: string; job?: { state: string } } | null }

/** A large import is undone in several batches; only the last answers what stayed. */
async function undoAll(planId: string): Promise<Kept[]> {
  for (let batch = 0; batch < 200; batch++) {
    const { job, kept } = await undoPlan(SOURCE, planId)
    if (job.state === 'undone') return kept
    if (job.state !== 'undoing') break
  }
  throw new ImportError('undo_incomplete')
}
/** Every item in a state: the list answers up to 200 at a time. */
async function everyItem(state: string): Promise<Item[]> {
  const items: Item[] = []
  for (;;) {
    const page = await runAction<{ items: Item[]; total: number }>('stump.drafts.revise', { action: 'list', state, offset: items.length })
    items.push(...page.items)
    if (!page.items.length || items.length >= page.total) return items
  }
}
/** Pictures and draft checks follow the records, a few per call. */
async function settle(planId: string): Promise<Settling> {
  let last: Settling = {}
  for (let round = 0; round < 200; round++) {
    last = await settlePlan(SOURCE, planId)
    if (!last.pictures?.waiting && !last.checks_waiting) break
  }
  return last
}
const settled = ({ pictures }: Settling) => pictures && (pictures.attached || pictures.waiting || pictures.failed.length)
  ? `Imported. ${plural(pictures.attached, 'picture')} on their posts.${pictures.waiting ? ` ${pictures.waiting} still to fetch.` : ''}${pictures.failed.length ? ` ${pictures.failed.length} could not come across; each post below says why.` : ''}` : 'Imported.'

export function BufferImport() {
  const [plan, setPlan] = useState<Plan & { summary: Summary } | null>(null)
  const [kept, setKept] = useState<Kept[] | null>(null)
  const [released, setReleased] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [from, setOffset] = useState(0)
  const [file, setFile] = useState<string | null>(null)
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(null); try { await work() } catch (cause) { setError(explain(cause)) } finally { setBusy(false) } }
  const { data, refresh } = useLoaded(async () => {
    const [lists, accounts, status] = await Promise.all([
      Promise.all(['paused', 'draft', 'ready'].map(everyItem)),
      runAction<{ items: Account[] }>('stump.accounts.connect', { action: 'list', include_unconnected: true }),
      fetch(`/api/operator/import/status?source=${SOURCE}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' })
        .then(response => response.ok ? response.json() as Promise<Status> : { head: null }),
    ])
    const applied = status.head?.job?.state === 'completed' ? status.head.planId ?? null : null
    // Those whose removal nobody recorded yet come first, so each press reaches the next ones.
    const waiting = lists.flat().filter(item => item.hold?.kind === 'import').sort((a, b) => Number(!!a.hold?.clearance) - Number(!!b.hold?.clearance))
    return { waiting, accounts: new Map(accounts.items.map(account => [account.id, account])), applied }
  })
  // One confirmation takes at most this many posts.
  const total = data?.waiting.length ?? 0, offset = from < total ? from : 0, shown = data?.waiting.slice(offset, offset + RELEASE_AT_ONCE) ?? []

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('file') as File | null
    if (!file || !file.size) { setError('Choose the Buffer export first.'); return }
    await run(async () => { setPlan(await planFile(SOURCE, file) as Plan & { summary: Summary }); setKept(null); setFile(null) })
  }
  const nothing = plan && (plan.applied || (plan.summary.created === 0 && plan.summary.updated === 0 && !plan.changes.some(change => change.conflict)))

  return <section className="st-card st-buffer" aria-labelledby="buffer-title">
    <PanelTitle icon="arrows" id="buffer-title">Switch from Buffer</PanelTitle>
    <p className="st-meta">Your channels, sent posts with their results, posting schedules and queued posts. Nothing is written until you apply, and Undo takes it back.</p>
    {!plan ? <form onSubmit={review} className="st-spaced" aria-label="Buffer export">
      <div className="st-actions st-buffer-pick">
        <FilePick name="file" label="Choose the Buffer export" short="Choose the export" accept=".json,application/json" named onChosen={setFile} />
        <button className="st-button primary" type="submit" disabled={busy || !file}>{busy ? 'Reading…' : 'Review import'}</button>
      </div>
      {data?.applied ? <div className="st-actions st-spaced"><button className="st-button" type="button" disabled={busy}
          onClick={() => void run(async () => { setReleased(null); setKept(await undoAll(data.applied!)); await refresh() })}>Undo last import</button></div> : null}
    </form> : <div className="st-spaced">
      <p className="st-name">{nothing ? 'Nothing new in this file. It matches what Stump already holds.'
        : `${plural(plan.summary.channels ?? 0, 'channel')} · ${plural(plan.summary.sent ?? 0, 'sent post')} · ${plural(plan.summary.queued ?? 0, 'queued post')}${plan.summary.drafts ? ` · ${plural(plan.summary.drafts, 'draft')}` : ''}`}</p>
      {plan.summary.history_only ? <p className="st-meta">{plural(plan.summary.history_only, 'sent post')} from accounts the import does not set up come as history only.</p> : null}
      {!nothing ? <p className="st-meta">Channels arrive as accounts that wait for their owners to connect. Queued posts arrive paused, and drafts stay drafts. None of them can go out here until you confirm Buffer no longer holds them.</p> : null}
      {!nothing && plan.summary.warnings?.length ? <><h3>Worth knowing</h3><ul className="st-list">{plan.summary.warnings.map(note => <li className="st-row" key={note}>
        <span className="st-row-main" style={{ overflowWrap: 'anywhere' }}><span className="st-meta">{note}</span></span></li>)}</ul></> : null}
      {plan.existing?.length ? <><h3>Already in {branding.name}</h3><ul className="st-list">{plan.existing.map(row => <li className="st-row" key={row.source_id}>
        <span className="st-row-main">{row.name ?? row.id}<div className="st-meta">{row.reason}</div></span></li>)}</ul></> : null}
      {plan.changes.length ? <><h3>Changed since the last import</h3><ul className="st-list">{plan.changes.map(change => <li className="st-row" key={change.source_id}>
        <span className="st-row-main" style={{ overflowWrap: 'anywhere' }}>{change.name ?? change.id}<div className="st-meta">{change.conflict ? 'Edited in Stump; your edit stays' : <FieldChanges fields={change.fields} />}</div></span></li>)}</ul></> : null}
      {plan.rejected.length ? <><h3>Not imported</h3><ul className="st-list">{plan.rejected.map(row => <li className="st-row" key={row.sourceId}>
        <span className="st-row-main"><span className="st-meta">{row.reason}</span></span></li>)}</ul></> : null}
      <div className="st-actions st-spaced">
        {!nothing ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void run(async () => { await applyPlan(SOURCE, plan); setReleased(settled(await settle(plan.planId))); setPlan(null); await refresh() })}>{busy ? 'Applying…' : 'Apply import'}</button> : null}
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => { if (!plan.applied) await undoPlan(SOURCE, plan.planId); setPlan(null) })}>{nothing ? 'Close' : 'Cancel'}</button>
      </div>
    </div>}
    {kept ? <p className="st-note" role="status">{kept.length ? `Undone. Kept ${plural(kept.length, 'record')} edited or used since: ${kept.map(item => item.name ?? item.id).join(', ')}.` : 'Undone. Everything the import created is gone.'}</p> : null}
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {released ? <p className="st-note" role="status">{released}</p> : null}
    {total > RELEASE_AT_ONCE ? <>
      <p className="st-note">{total} posts and drafts wait. The buttons below are for the {shown.length} shown here, {offset + 1} to {offset + shown.length}.</p>
      <div className="st-actions st-spaced">
        <button className="st-button" type="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - RELEASE_AT_ONCE))}>Previous posts</button>
        <button className="st-button" type="button" disabled={offset + RELEASE_AT_ONCE >= total} onClick={() => setOffset(offset + RELEASE_AT_ONCE)}>Next posts</button>
      </div>
    </> : null}
    {data && shown.length ? <Waiting key={offset} items={shown} accounts={data.accounts} onReleased={async text => { setOffset(0); await refresh(); setReleased(text) }} /> : null}
  </section>
}

/** Queued posts and drafts from Buffer, or the tool a posts file names, that wait until the person confirms it no longer holds them. */
function Waiting({ items, accounts, onReleased }: { items: Item[]; accounts: Map<string, Account>; onReleased(text: string): Promise<void> }) {
  const tools = [...new Set(items.map(item => item.options.source_post?.from ?? 'Buffer'))].join(' and ')
  // Only a queued post goes back on the schedule; a draft stays one.
  const queued = items.filter(item => item.state === 'paused')
  // A post whose time has passed stays here for a new time, so the button does not count it.
  const past = queued.filter(item => item.scheduled_at && Date.parse(item.scheduled_at) <= Date.now()).length, posts = queued.length - past, drafts = items.length - queued.length
  const { busy, message, run } = useRun()
  const [cleared, setCleared] = useState(false)
  async function record(confirmed: boolean) {
    const result = await run(() => runAction<{ recorded: string[] }>('stump.calendar.plan',
      { action: 'record_clearance', item_ids: items.map(item => item.id), confirm_source_cleared: confirmed }))
    if (result) {
      setCleared(false)
      await onReleased(confirmed ? `Recorded that ${plural(result.recorded.length, 'post')} ${result.recorded.length === 1 ? 'is' : 'are'} gone from ${tools}. Nothing goes out yet: they wait below until they are released.`
        : `Withdrawn for ${plural(result.recorded.length, 'post')}. They stay on hold.`)
    }
  }
  async function release() {
    const done = await run(() => runAction<{ released: string[]; drafts: string[]; held_overdue: string[]; still_paused: string[]; skipped: unknown[] }>('stump.calendar.plan',
      { action: 'release_import', item_ids: items.map(item => item.id), confirm_source_cleared: cleared, idempotency_key: key() }))
    if (done) {
      setCleared(false)
      await onReleased(`${plural(done.released.length, 'post')} back on the schedule${done.drafts.length ? `; ${plural(done.drafts.length, 'draft')} ready to edit and schedule in Compose` : ''}${done.held_overdue.length ? `; ${done.held_overdue.length} past their time wait for you to reschedule` : ''}${done.still_paused.length ? `; ${done.still_paused.length} stay paused while publishing is paused` : ''}${done.skipped.length ? `; ${done.skipped.length} not released` : ''}.`)
    }
  }
  return <div className="st-spaced">
    <h3>{items.every(item => item.hold?.clearance) ? `Removed from ${tools}, waiting to be released here` : `Waiting until ${tools} no longer ${tools.includes(' and ') ? 'hold' : 'holds'} them`}</h3>
    <ul className="st-list st-box">{items.map(item => {
      const account = item.account_id ? accounts.get(item.account_id) : undefined
      return <li className="st-row" key={item.id}><span className="st-row-main">
        <div className="st-name" style={{ overflowWrap: 'anywhere' }}>{item.text ?? item.parts?.[0]}</div>
        <div className="st-meta">{account ? `${NETWORKS[account.network] ?? account.network} · ${account.handle}` : ''}{item.scheduled_at ? ` · ${when(item.scheduled_at)}` : ''}{item.state === 'paused' ? '' : ' · Draft'}{item.hold?.clearance ? ' · Removal recorded' : ''}</div>
        {item.flags.filter(flag => flag.blocking).map((flag, index) => <div className="st-meta" style={{ overflowWrap: 'anywhere' }} key={index}>{flag.code === 'media_missing' ? flag.reason : `Fix in Compose before it goes out: ${flag.code.replace(/_/g, ' ')}${flag.text ? ` (${flag.text})` : ''}.`}</div>)}
      </span></li>
    })}</ul>
    <label className="st-field st-check st-spaced"><input type="checkbox" checked={cleared} onChange={event => setCleared(event.target.checked)} />I removed these posts from {tools}, drafts and posts waiting for approval included</label>
    <p className="st-meta">Release puts each post back at its time. {past ? `${plural(past, 'post')} whose time has passed ${past === 1 ? 'does' : 'do'} not go out: ${past === 1 ? 'it waits' : 'they wait'} for a new time. ` : ''}Drafts stay drafts, and you can schedule them after. Record removal only notes that they are gone from {tools}: nothing goes out, and your agent can ask you to release them.{items.some(item => item.hold?.clearance) ? ' Withdraw clearance takes that note back.' : ''}</p>
    <Outcome message={message} />
    <div className="st-actions st-spaced"><button className="st-button primary" type="button" disabled={busy || !cleared} onClick={() => void release()}>{busy ? 'Working…' : posts ? `Release ${plural(posts, 'post')}${drafts ? `, keep ${plural(drafts, 'draft')} as drafts` : ''}` : past ? `Free ${plural(items.length, 'post')} for new times` : `Free ${plural(items.length, 'draft')} for editing`}</button>
      <button className="st-button" type="button" disabled={busy || !cleared} onClick={() => void record(true)}>Record removal only</button>
      {items.some(item => item.hold?.clearance) ? <button className="st-button" type="button" disabled={busy} onClick={() => void record(false)}>Withdraw clearance</button> : null}
    </div>
  </div>
}
