import { useMemo, useRef, useState } from 'react'
import { draftPlan, type PlanItem, type Preference } from '../drafting/plan.ts'
import type { Flag } from '../drafting/records.ts'
import { flagLine, networkName } from '../drafting/view.ts'
import type { Rule } from '../venues/model.ts'
import { Chip } from '../ui/kit.tsx'
import { planError, type DraftActions } from './draft-actions.ts'
import { planVersion, previewSheet, reconcileSheet, saveSheet, sheetHeader, type PlanData, type SheetRow } from './draft-sheet.ts'
import { draftTurns } from './turns.ts'

const labels = { new: 'New', existing: 'Kept', saved: 'Saved', repeat: 'Repeat', invalid: 'Needs edits', conflict: 'Conflict' }

export function PlanFlag({ flag, rules }: { flag: Flag; rules?: Record<string, Rule | null> }) {
  const rule = rules && typeof flag.rule === 'string' && Object.hasOwn(rules, flag.rule) ? rules[flag.rule] : null
  const venue = flag.code === 'venue_rule' && typeof flag.venue_id === 'string' ? flag.venue_id : null
  return <div className={flag.blocking ? 'st-error' : 'st-meta'}>
    {flag.code === 'over_limit' ? 'Shorten the text. ' : null}{flagLine(flag)}{' '}
    {typeof flag.source_url === 'string' ? <>
      <a href={flag.source_url}>Rule source</a>{rule?.read_at && rule.source_url === flag.source_url ? ` · Read ${rule.read_at}` : null}
    </> : venue ? <a href={`/app/venues/${encodeURIComponent(venue)}`}>Venue guidance</a> : null}
  </div>
}

function previewTurns(rows: SheetRow[], data: PlanData) {
  const proposals: PlanItem[] = []
  for (const { line, draft, flags, plan, status } of rows) {
    if (status !== 'new' || !draft || !plan) continue
    proposals.push({ ...draft, id: String(line), state: 'draft', revision: 1, created_at: null, options: { draft_plan: plan }, flags: flags ?? [], campaign: draft.campaign ?? null })
  }
  const dates = new Map<string, { date?: string; label?: string; reason?: string }>()
  const drafts = data.drafts.concat(proposals)
  for (const venue of data.venues) {
    const turns = draftTurns(venue, drafts, data.products)
    for (const { item, date } of turns.chosen) dates.set(item.id, { date, label: 'Chosen' })
    turns.suggested.forEach(({ item, date }, i) => dates.set(item.id, { date, label: i ? 'Suggested' : 'Next draft' }))
    for (const { item, reason } of turns.review) dates.set(item.id, { reason })
  }
  for (const { item } of rows) {
    if (item && !dates.has(item.id)) dates.set(item.id, { reason: 'This draft needs a current product and venue before it can take a turn.' })
  }
  return dates
}

function details(plan: Preference) {
  return [plan.time, plan.flair && `Flair · ${plan.flair}`, plan.note].filter(Boolean).join(' · ')
}

function SheetResults({ rows, data, selectLine }: { rows: SheetRow[]; data: PlanData; selectLine(line: number): void }) {
  const [problemsOnly, setProblemsOnly] = useState(false)
  const dates = useMemo(() => previewTurns(rows, data), [rows, data])
  const problems = rows.filter(row => row.status === 'invalid' || row.status === 'conflict' || row.item && dates.get(row.item.id)?.reason)
  const counts = Object.entries(labels).flatMap(([key, label]) => {
    const count = rows.filter(row => row.status === key).length
    return count ? [`${label} ${count}`] : []
  })
  return <>
    <p role="status"><strong>{rows.length} {rows.length === 1 ? 'row' : 'rows'}</strong> · {counts.join(' · ')}</p>
    {rows.some(row => row.status === 'new') ? <p className="st-meta">Turn dates show how new drafts would fit. Saving them leaves the choice to you.</p> : null}
    {problems.length ? <label className="st-meta"><input type="checkbox" checked={problemsOnly}
      onChange={event => setProblemsOnly(event.target.checked)} /> Only rows needing attention ({problems.length})</label> : null}
    <ol className="st-list" aria-label="Sheet results" style={{ maxHeight: '55vh', overflow: 'auto' }}>
      {(problemsOnly && problems.length ? problems : rows).map(row => {
        const { item, draft } = row
        const saved = draftPlan(item?.options), compare = item && row.status !== 'saved'
        const turn = dates.get(item?.id ?? String(row.line)), time = saved?.time ?? draft?.draft_plan.time
        const venue = item && data.venues.find(v => v.id === item.venue_id)
        const product = item && data.products.find(p => p.id === item.product_id)
        return <li className="st-row" key={row.line}>
          <div className="st-row-main">
            <div className="st-name">Line {row.line} · {row.label}</div>
            {draft ? <>
              <div className="st-meta">{compare ? 'Sheet · ' : ''}{networkName(draft.network)} · {details(draft.draft_plan)}{row.count ? ` · ${row.count.count} / ${row.count.limit}` : ''}</div>
              <div className="st-campaign-preview">{draft.text}</div>
            </> : null}
            {compare && saved ? <>
              <div className="st-meta">Saved revision {item.revision} · {saved.source?.ref ?? 'No ref'} · {product?.name ?? 'No product'} · {venue?.name ?? 'No venue'} · Preferred {details(saved)}</div>
              <div className="st-campaign-preview">{String(item.text)}</div>
            </> : null}
            {turn?.reason ? <>
              <p className="st-error">{turn.reason}{saved?.chosen_for ? ` The previous choice for ${saved.chosen_for} no longer counts.` : ''}</p>
              {item?.flags.filter(flag => flag.blocking).map((flag, i) => <div key={i} className="st-error">{flagLine(flag)}</div>)}
            </> : turn ? <p className="st-note">{turn.label} · {turn.date}{time !== turn.date ? ' · Later under the shared limit' : ''}</p> : null}
            {row.reason ? <div className="st-meta">{row.reason}</div> : null}
            {row.flags?.map((flag, index) => <PlanFlag key={index} flag={flag} rules={row.plan?.checked.rules} />)}
            {item ? turn?.reason
              ? <a className="st-quiet-link" href={`/app/compose?plan=${encodeURIComponent(venue?.id ?? 'all')}&item=${encodeURIComponent(item.id)}`}>Review in draft plan</a>
              : <a className="st-quiet-link" href={`/app/compose?item=${encodeURIComponent(item.id)}`}>Open saved draft</a> : null}
          </div>
          <div className="st-actions">
            {row.status === 'invalid' || row.status === 'conflict' ? <button className="st-button small" type="button" onClick={() => selectLine(row.line)}>Edit line {row.line}</button> : null}
            <Chip tone={turn?.reason || row.status === 'invalid' || row.status === 'conflict' ? 'held' : row.status === 'saved' ? 'success' : 'neutral'}>
              {labels[row.status]}{turn?.reason ? ' · Needs review' : ''}
            </Chip>
          </div>
        </li>
      })}
    </ol>
  </>
}

interface SheetProps {
  actions: DraftActions; current: PlanData; locked: boolean
  onLoad(data: PlanData): void; working(busy: boolean): void; showPlan(): void
}

export function DraftSheet({ actions, onLoad, current, locked, working, showPlan }: SheetProps) {
  const editor = useRef<HTMLTextAreaElement>(null)
  const [fileName, setFileName] = useState('')
  const [csv, setCsv] = useState('')
  const [review, setReview] = useState<{ data: PlanData; rows: SheetRow[] } | null>(null)
  const [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('')
  const stale = !!review && current !== review.data && planVersion(current) !== planVersion(review.data)
  const accepted = stale ? 0 : review?.rows.filter(row => row.status === 'new').length ?? 0
  function selectLine(line: number) {
    const field = editor.current
    if (!field) return
    const lines = field.value.split('\n')
    const start = lines.slice(0, line - 1).reduce((n, row) => n + row.length + 1, 0)
    const next = review?.rows.find(row => row.line > line)?.line
    field.focus()
    field.setSelectionRange(start, start + lines.slice(line - 1, next ? next - 1 : undefined).join('\n').length)
  }
  function edit(text: string) {
    setCsv(text)
    setMessage(review ? 'Sheet changed. Preview again before saving.' : '')
    setReview(null)
    setError('')
  }
  async function readFile(file: File) {
    edit('')
    setFileName('')
    setBusy('Reading file…')
    try {
      if (file.size > 1024 * 1024) throw new Error('Choose a CSV up to 1 MB.')
      edit(await file.text())
      setFileName(file.name)
    } catch (cause) { setError(planError(cause)) }
    finally { setBusy('') }
  }
  async function run(apply: boolean) {
    working(true)
    setBusy(apply ? 'Checking for changes…' : 'Checking drafts…')
    setError('')
    setMessage('')
    try {
      const data = await actions.load()
      onLoad(data)
      if (!apply || !review || planVersion(data) !== planVersion(review.data)) {
        setReview(null)
        let checked = 0
        const rows = await previewSheet(csv, data, async draft => {
          const result = await actions.check(draft)
          if (++checked % 5 === 0) setBusy(`Checking drafts… ${checked} checked`)
          return result
        })
        setReview({ rows, data })
        setMessage(apply ? 'Drafts, products or venues changed. Nothing saved. Check the updated preview.' : 'Preview only. Nothing saved.')
        return
      }
      setBusy('Saving drafts…')
      let completed = 0
      const rows = await saveSheet(review.rows, async draft => {
        setBusy(`Saving draft ${++completed} of ${accepted}…`)
        return actions.create(draft)
      }, planError)
      setReview(null)
      const saved = rows.filter(row => row.status === 'saved').length
      const receipt = `${saved} of ${accepted} saves confirmed. Nothing scheduled.`
      setMessage(`${receipt} Preview the sheet again to check what was saved.`)
      setBusy('Checking the saved plan…')
      const fresh = await actions.load()
      onLoad(fresh)
      const result = await reconcileSheet(csv, data, rows, fresh, actions.check)
      setReview(result)
      setMessage(receipt + (result.changed ? ' The plan changed during saving. This refreshed preview shows what is saved now. Only new rows still need saving.'
        : saved < accepted ? ' Review the conflicts and preview again.' : ''))
    } catch (cause) { setError(planError(cause)) }
    finally { setBusy(''); working(false) }
  }
  return <section className="st-card" aria-labelledby="draft-sheet-title">
    <h2 className="st-card-head" id="draft-sheet-title">Draft sheet</h2>
    <p>Use a CSV with <strong>product, venue, network, time, text</strong>. Match the names in Brand and Venues. The network sets the text limit without connecting an account. Use YYYY-MM-DD and an optional HH:mm in UTC.</p>
    <p className="st-note">Returning after a break? Preview the original sheet again. Keep the same ref for each contribution. Saved edits and choices stay in the plan.</p>
    <details>
      <summary className="st-quiet-link">Column names and example</summary>
      <p className="st-meta">Use one unique ref per contribution to catch changes on a repeat visit. A link goes in the text. The thread address, flair and note stay with the plan. Leave out accounts and media.</p>
      <p className="st-meta">Choose bluesky, x, linkedin, mastodon, facebook or instagram. Put double quotes around text with commas or line breaks.</p>
      <code style={{ overflowWrap: 'anywhere' }}>{sheetHeader}<br />chart,Atlas Cards,Aster Hall,bluesky,2030-06-04 10:00,"Ink the harbor, then trace the footpath.",,,,Matinee,Coastal set</code>
    </details>
    <label className="st-file" style={{ margin: '16px 0' }}>
      <input className="st-sr" type="file" accept=".csv,text/csv" disabled={!!busy} onChange={event => {
        const file = event.target.files?.[0]
        if (file) void readFile(file)
        event.target.value = ''
      }} />
      <span className="st-button outline">Choose CSV file</span>
      <span className="st-file-name">{fileName || 'Up to 100 rows · 1 MB'}</span>
    </label>
    <label className="st-field">Paste or edit CSV
      <textarea ref={editor} value={csv} disabled={!!busy} rows={4} maxLength={1048576} spellCheck={false} placeholder={sheetHeader} onChange={event => edit(event.target.value)} />
    </label>
    <div className="st-actions" style={{ marginTop: 12 }}>
      <button className="st-button" type="button" disabled={locked || !!busy || !csv.trim()} onClick={() => void run(false)}>Preview rows</button>
      {accepted > 0 ? <button className="st-button primary" type="button" disabled={locked || !!busy} onClick={() => void run(true)}>
        Save {accepted} new {accepted === 1 ? 'draft' : 'drafts'}</button> : null}
      {review && !stale && review.rows.some(row => row.item) ? <button className="st-button" type="button" disabled={locked || !!busy} onClick={showPlan}>View saved plan</button> : null}
    </div>
    {locked ? <p className="st-note">Finish the open draft before checking the sheet.</p> : null}
    <div role="status" className="st-note">{busy || (stale ? 'Drafts changed. Preview again to compare with the saved plan.' : message)}</div>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {review && !stale ? <SheetResults {...review} selectLine={selectLine} /> : null}
  </section>
}
