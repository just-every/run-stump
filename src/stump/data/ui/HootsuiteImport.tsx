import { useState, type FormEvent } from 'react'
import { FilePick, Outcome, PanelTitle, useLoaded, useRun } from '../../ui/kit.tsx'
import { applyPlan, ImportError, importStatus, planFile, undoPlan, type Plan } from '../../venues/ui/importer.ts'

const SOURCE = 'hootsuite'
const count = (amount: number, noun: string, plural = `${noun}s`) => `${amount} ${amount === 1 ? noun : plural}`

export function HootsuiteImport() {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [filename, setFilename] = useState<string | null>(null)
  const { busy, message, run } = useRun()
  const { data, error, refresh } = useLoaded(() => importStatus(SOURCE))
  const head = data?.head
  const applicable = plan && !plan.applied && plan.summary.created + plan.summary.updated > 0

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('file')
    if (!(file instanceof File) || !file.size) return
    await run(async () => {
      try { setPlan(await planFile(SOURCE, file)); setFilename(null) }
      catch (cause) {
        if (cause instanceof ImportError && typeof cause.details.reason === 'string') throw new Error(cause.details.reason)
        throw cause
      }
    })
  }

  async function undo(planId: string) {
    await run(async () => {
      for (let round = 0; round < 200; round++) {
        const answer = await undoPlan(SOURCE, planId)
        if (answer.job.state === 'undoing') continue
        if (answer.job.state !== 'undone') throw new Error('Undo did not complete.')
        await refresh()
        return answer.kept.length ? `Import undone. Kept ${count(answer.kept.length, 'entry', 'entries')} changed since import.` : 'Import undone.'
      }
      throw new Error('Undo is still in progress. Select Undo last import to resume.')
    }, text => text)
  }

  return <section className="st-card" aria-labelledby="hootsuite-title">
    <PanelTitle icon="arrows" id="hootsuite-title">Switch from Hootsuite</PanelTitle>
    <p className="st-meta">Export Post performance as CSV for your X accounts in Hootsuite Analytics. Choose the ZIP download or its post CSV with Post ID, Date, Message and Reposts or Quotes.</p>
    {!plan ? <form onSubmit={review} className="st-spaced">
      <div className="st-actions">
        <FilePick name="file" label="Choose the Hootsuite export" accept=".zip,.csv,application/zip,text/csv" named onChosen={setFilename} />
        <button className="st-button primary" type="submit" disabled={!filename || busy}>Review import</button>
        {head?.planId && ['completed', 'undoing'].includes(head.job?.state ?? '') ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void undo(head.planId!)}>Undo last import</button> : null}
      </div>
    </form> : <div className="st-spaced">
      <p className="st-name">{applicable ? `${count(plan.summary.created, 'new post')} · ${count(plan.summary.updated, 'updated post')}` : 'No changes to apply.'}</p>
      {plan.existing?.length ? <p className="st-meta">{count(plan.existing.length, 'post')} already in the ledger.</p> : null}
      {plan.changes.length ? <><h3>Changes to prior imports</h3><ul className="st-list">{plan.changes.map(change => <li className="st-row" key={change.source_id}>
        <span className="st-row-main">{change.name || change.source_id}<span className="st-meta">{change.conflict ? 'Edited in Stump. Your edit stays.' : change.fields.map(field => field.field).join(', ')}</span></span>
      </li>)}</ul></> : null}
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">{plan.rejected.map(row => <li className="st-row" key={row.sourceId}>{row.reason}</li>)}</ul></> : null}
      <div className="st-actions">
        {applicable ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void run(async () => { await applyPlan(SOURCE, plan); setPlan(null); await refresh() }, () => 'Hootsuite posts imported into the ledger.')}>Apply import</button> : null}
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => {
          if (!plan.applied) await undoPlan(SOURCE, plan.planId)
          setPlan(null)
        })}>{applicable ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    <Outcome message={message} />
  </section>
}
