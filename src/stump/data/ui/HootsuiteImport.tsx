import { useState, type FormEvent } from 'react'
import { FigureChanges } from './Figures.tsx'
import { FilePick, Outcome, PanelTitle, useLoaded, useRun } from '../../ui/kit.tsx'
import { applyPlan, cancelReview, ImportError, importStatus, planFile, reconcileImport, undoPlan, type Kept, type Plan } from '../../venues/ui/importer.ts'

const formats = {
  hootsuite: { label: 'Analytics · X Post performance', noun: 'post' },
  'hootsuite-inbox-contacts': { label: 'Inbox · Contacts', noun: 'contact' },
  'hootsuite-inbox-conversations': { label: 'Inbox · Open or resolved conversations', noun: 'conversation' },
  'hootsuite-inbox-messages': { label: 'Inbox · Messages', noun: 'message' },
  'hootsuite-inbox-users': { label: 'Inbox · Users (review only)', noun: 'user' },
} as const
type Source = keyof typeof formats
const count = (amount: number, noun: string, plural = `${noun}s`) => `${amount} ${amount === 1 ? noun : plural}`
const show = (value: unknown) => value == null ? 'Empty' : typeof value === 'object' ? JSON.stringify(value) : String(value)
const actionable = (state?: string) => state && ['queued', 'applying', 'running', 'pending'].includes(state)

export function HootsuiteImport() {
  const [source, setSource] = useState<Source>('hootsuite')
  return <section className="st-card" aria-labelledby="hootsuite-title">
    <PanelTitle icon="arrows" id="hootsuite-title">Switch from Hootsuite</PanelTitle>
    <label className="st-field">Hootsuite report
      <select value={source} onChange={event => setSource(event.target.value as Source)}>
        {Object.entries(formats).map(([id, format]) => <option key={id} value={id}>{format.label}</option>)}
      </select>
    </label>
    <HootsuiteReport key={source} source={source} />
  </section>
}

function HootsuiteReport({ source }: { source: Source }) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [filename, setFilename] = useState<string | null>(null)
  const [kept, setKept] = useState<Kept[]>([])
  const { busy, message, run } = useRun()
  const { data, error, refresh } = useLoaded(() => importStatus(source))
  const posts = source === 'hootsuite', users = source === 'hootsuite-inbox-users'
  const noun = formats[source].noun
  const destination = posts ? 'Ledger' : 'Hootsuite history'
  const head = data?.head
  const pending = data?.pending
  const resuming = pending?.planId && pending.fingerprint && actionable(pending.job?.state)
    ? { planId: pending.planId, fingerprint: pending.fingerprint } : null
  const undoable = pending?.job?.state === 'undoing' ? pending : head
  const shared = plan?.existing?.filter(row => row.shared) ?? []
  const applicable = plan && !plan.applied && plan.summary.created + plan.summary.updated + (plan.summary.shared ?? 0) > 0

  const explain = (cause: unknown): never => {
    if (cause instanceof ImportError && typeof cause.details.reason === 'string') throw new Error(cause.details.reason)
    throw cause
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('file')
    if (!(file instanceof File) || !file.size) return
    await run(async () => {
      setKept([])
      setPlan(await planFile(source, file).catch(explain))
      setFilename(null)
    })
  }

  async function apply(reviewed: Pick<Plan, 'planId' | 'fingerprint'>) {
    await run(async () => {
      try { await applyPlan(source, reviewed).catch(explain) }
      finally { await refresh() }
      setPlan(null)
      return `Import complete. Open ${destination} to see the records.`
    }, text => text)
  }

  async function reconcile(planId: string) {
    await run(async () => {
      const report = await reconcileImport(source, planId).catch(explain)
      if (!report.ok) throw new Error(`${destination} differs from this import. Review the imported records.`)
      const paired = report.counts.shared ?? 0
      const saved = paired ? ` Evidence saved for ${count(paired, 'shared X post')}.` : ''
      return `${destination} checked. ${count(report.counts.present, noun)} present.${saved} ${count(report.counts.explained - paired, 'row')} accounted for separately.`
    }, text => text)
  }

  async function undo(planId: string) {
    await run(async () => {
      for (let round = 0; round < 200; round++) {
        const answer = await undoPlan(source, planId)
        if (answer.job.state === 'undoing') continue
        if (answer.job.state !== 'undone') throw new Error('Undo did not complete.')
        setKept(answer.kept)
        await refresh()
        return answer.kept.length ? `Import undone. Kept ${count(answer.kept.length, 'entry', 'entries')} changed since import.` : 'Import undone.'
      }
      throw new Error('Undo is still in progress. Select Undo last import to resume.')
    }, text => text)
  }

  return <div className="st-spaced">
    <p className="st-meta">{posts ? 'Choose the Post performance ZIP or CSV exported for your X accounts.'
      : users ? 'Review each user in the CSV and why access cannot be transferred from this report.'
        : <>Choose the CSV downloaded from Inbox Exports. The owner can read it in <a href="/app/inbox?history=true">Hootsuite history</a>.</>}</p>
    {!plan ? <form onSubmit={review} className="st-spaced" aria-label="Hootsuite export">
      <div className="st-actions">
        {posts && pending?.planId && !pending.job ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void run(async () => { await cancelReview(source, pending.planId); await refresh() })}>Cancel pending Hootsuite review</button>
          : resuming ? <button type="button" className="st-button primary" disabled={busy} onClick={() => void apply(resuming)}>Resume import</button> : <>
          <FilePick name="file" label="Choose the Hootsuite export" accept={posts ? '.zip,.csv,application/zip,text/csv' : '.csv,text/csv'} named onChosen={setFilename} />
          <button className="st-button primary" type="submit" disabled={!filename || busy}>Review import</button>
        </>}
        {head?.planId && head.job?.state === 'completed' && !resuming ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void reconcile(head.planId!)}>Check against {destination}</button> : null}
        {undoable?.planId && ['completed', 'undoing'].includes(undoable.job?.state ?? '') && !resuming && !(posts && pending && !pending.job) ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void undo(undoable.planId!)}>Undo last import</button> : null}
      </div>
    </form> : <div className="st-spaced">
      <p className="st-name">{count(plan.summary.sourceRecords, 'source row')} · {applicable ? `${count(plan.summary.created, `new ${noun}`)} · ${count(plan.summary.updated, `updated ${noun}`)}` : 'No changes to apply.'}
        {plan.summary.shared ? ` · ${count(plan.summary.shared, 'shared X post')}` : null}</p>
      {plan.existing?.length ? <p className="st-meta">{count(plan.existing.length, 'post')} already in the ledger.</p> : null}
      {plan.summary.previouslySkippedX ? <p className="st-meta">Check the previously skipped X post IDs against the latest Hootsuite report before applying. {plan.summary.previouslySkippedX.join(', ')}</p> : null}
      {shared.length ? <p className="st-meta">Ledger keeps the first entry for {shared.slice(0, 10).map(row => row.name).join(', ')}{shared.length > 10 ? '…' : ''}.
        {' '}If Undo removes it, Ledger uses the details and results saved from Hootsuite.</p> : null}
      {plan.summary.omittedColumns?.length ? <p className="st-meta">Columns excluded from Ledger: {plan.summary.omittedColumns.join(', ')}.</p> : null}
      {plan.summary.skippedFiles?.length ? <p className="st-meta">CSV files excluded from this import: {plan.summary.skippedFiles.join(', ')}.</p> : null}
      {plan.summary.fieldOmissions?.length ? <><h3>Unavailable fields</h3><ul className="st-list">
        {plan.summary.fieldOmissions.map(note => <li className="st-row" key={note}>{note}</li>)}
      </ul></> : null}
      {plan.changes.length ? <><h3>Changes to prior imports</h3><ul className="st-list">{plan.changes.map(change => <li className="st-row" key={change.source_id}>
        <div className="st-row-main" style={{ overflowWrap: 'anywhere' }}>{change.name || change.source_id}
          {change.conflict ? <p className="st-meta">{change.reason ?? 'Stump will keep the current entry.'}</p> : <dl>
            {change.fields.map(field => <div key={field.field}><dt>{field.field.replaceAll('_', ' ')}</dt>
              <dd style={{ whiteSpace: 'pre-wrap' }}>{posts && field.field === 'results'
                ? <FigureChanges before={field.before as never} after={field.after as never} />
                : <>{show(field.before)} → {show(field.after)}</>}</dd></div>)}
          </dl>}
        </div>
      </li>)}</ul></> : null}
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">{plan.rejected.map(row => <li className="st-row" key={row.sourceId}>{row.reason}</li>)}</ul></> : null}
      <div className="st-actions">
        {applicable ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void apply(plan)}>Apply import</button> : null}
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => {
          if (!plan.applied) await (posts ? cancelReview(source, plan.planId) : undoPlan(source, plan.planId))
          setPlan(null)
        })}>{applicable ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {kept.length ? <ul className="st-list" aria-label="Entries kept after Undo">{kept.map(entry => <li key={entry.id}>{entry.name ?? entry.id}</li>)}</ul> : null}
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    <Outcome message={message} />
  </div>
}
