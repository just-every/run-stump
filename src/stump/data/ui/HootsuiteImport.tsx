import { useState, type FormEvent } from 'react'
import { FilePick, Outcome, PanelTitle, useLoaded, useRun } from '../../ui/kit.tsx'
import { applyPlan, ImportError, importStatus, planFile, reconcileImport, undoPlan, type Kept, type Plan } from '../../venues/ui/importer.ts'

const SOURCE = 'hootsuite'
const count = (amount: number, noun: string, plural = `${noun}s`) => `${amount} ${amount === 1 ? noun : plural}`
const show = (value: unknown) => value == null ? 'Empty' : typeof value === 'object' ? JSON.stringify(value) : String(value)
const actionable = (state?: string) => state && ['queued', 'applying', 'running', 'pending'].includes(state)

export function HootsuiteImport() {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [filename, setFilename] = useState<string | null>(null)
  const [kept, setKept] = useState<Kept[]>([])
  const { busy, message, run } = useRun()
  const { data, error, refresh } = useLoaded(() => importStatus(SOURCE))
  const head = data?.head
  const pending = data?.pending
  const resuming = pending?.planId && pending.fingerprint && actionable(pending.job?.state)
    ? { planId: pending.planId, fingerprint: pending.fingerprint } : null
  const undoable = pending?.job?.state === 'undoing' ? pending : head
  const applicable = plan && !plan.applied && plan.summary.created + plan.summary.updated > 0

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
      setPlan(await planFile(SOURCE, file).catch(explain))
      setFilename(null)
    })
  }

  async function apply(reviewed: Pick<Plan, 'planId' | 'fingerprint'>) {
    await run(async () => {
      try { await applyPlan(SOURCE, reviewed).catch(explain) }
      finally { await refresh() }
      setPlan(null)
      return 'Hootsuite posts imported into the ledger.'
    }, text => text)
  }

  async function reconcile(planId: string) {
    await run(async () => {
      const report = await reconcileImport(SOURCE, planId).catch(explain)
      if (!report.ok) throw new Error('The ledger differs from this import. Review the imported entries in Ledger.')
      return `Ledger checked. ${count(report.counts.present, 'post')} present. ${count(report.counts.explained, 'row')} previously accounted for.`
    }, text => text)
  }

  async function undo(planId: string) {
    await run(async () => {
      for (let round = 0; round < 200; round++) {
        const answer = await undoPlan(SOURCE, planId)
        if (answer.job.state === 'undoing') continue
        if (answer.job.state !== 'undone') throw new Error('Undo did not complete.')
        setKept(answer.kept)
        await refresh()
        return answer.kept.length ? `Import undone. Kept ${count(answer.kept.length, 'entry', 'entries')} changed since import.` : 'Import undone.'
      }
      throw new Error('Undo is still in progress. Select Undo last import to resume.')
    }, text => text)
  }

  return <section className="st-card" aria-labelledby="hootsuite-title">
    <PanelTitle icon="arrows" id="hootsuite-title">Switch from Hootsuite</PanelTitle>
    <p className="st-meta">Export Post performance as CSV for your X accounts in Hootsuite Analytics. Choose the ZIP download or its post CSV.</p>
    {!plan ? <form onSubmit={review} className="st-spaced" aria-label="Hootsuite export">
      <div className="st-actions">
        {resuming ? <button type="button" className="st-button primary" disabled={busy} onClick={() => void apply(resuming)}>Resume import</button> : <>
          <FilePick name="file" label="Choose the Hootsuite export" accept=".zip,.csv,application/zip,text/csv" named onChosen={setFilename} />
          <button className="st-button primary" type="submit" disabled={!filename || busy}>Review import</button>
        </>}
        {head?.planId && head.job?.state === 'completed' && !resuming ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void reconcile(head.planId!)}>Check against Ledger</button> : null}
        {undoable?.planId && ['completed', 'undoing'].includes(undoable.job?.state ?? '') && !resuming ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void undo(undoable.planId!)}>Undo last import</button> : null}
      </div>
    </form> : <div className="st-spaced">
      <p className="st-name">{applicable ? `${count(plan.summary.created, 'new post')} · ${count(plan.summary.updated, 'updated post')}` : 'No changes to apply.'}</p>
      {plan.existing?.length ? <p className="st-meta">{count(plan.existing.length, 'post')} already in the ledger.</p> : null}
      {plan.summary.omittedColumns?.length ? <p className="st-meta">Columns excluded from Ledger: {plan.summary.omittedColumns.join(', ')}.</p> : null}
      {plan.summary.skippedFiles?.length ? <p className="st-meta">CSV files excluded from this import: {plan.summary.skippedFiles.join(', ')}.</p> : null}
      {plan.changes.length ? <><h3>Changes to prior imports</h3><ul className="st-list">{plan.changes.map(change => <li className="st-row" key={change.source_id}>
        <div className="st-row-main" style={{ overflowWrap: 'anywhere' }}>{change.name || change.source_id}
          {change.conflict ? <p className="st-meta">{change.reason ?? 'Stump will keep the current entry.'}</p> : <dl>
            {change.fields.map(field => <div key={field.field}><dt>{field.field.replaceAll('_', ' ')}</dt>
              <dd style={{ whiteSpace: 'pre-wrap' }}>{show(field.before)} → {show(field.after)}</dd></div>)}
          </dl>}
        </div>
      </li>)}</ul></> : null}
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">{plan.rejected.map(row => <li className="st-row" key={row.sourceId}>{row.reason}</li>)}</ul></> : null}
      <div className="st-actions">
        {applicable ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void apply(plan)}>Apply import</button> : null}
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => {
          if (!plan.applied) await undoPlan(SOURCE, plan.planId)
          setPlan(null)
        })}>{applicable ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {kept.length ? <ul className="st-list" aria-label="Entries kept after Undo">{kept.map(entry => <li key={entry.id}>{entry.name ?? entry.id}</li>)}</ul> : null}
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    <Outcome message={message} />
  </section>
}
