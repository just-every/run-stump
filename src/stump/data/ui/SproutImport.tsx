import { useState, type FormEvent } from 'react'
import { FilePick, PanelTitle, useLoaded } from '../../ui/kit.tsx'
import { applyPlan, ImportError, importStatus, planFile, undoPlan, type Plan } from '../../venues/ui/importer.ts'

const SOURCE = 'sprout-social'
const label = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const display = (value: unknown) => value == null ? 'None' : typeof value === 'object' ? JSON.stringify(value) : String(value)

export function SproutImport() {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const { data, error: statusError, refresh } = useLoaded(() => importStatus(SOURCE))

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try { await work() }
    catch (cause) {
      setError(cause instanceof ImportError
        ? typeof cause.details.reason === 'string' ? cause.details.reason : `Import refused (${cause.code.replace(/_/g, ' ')}).`
        : cause instanceof Error ? cause.message : 'The import could not finish.')
    } finally { setBusy(false) }
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('file')
    if (!(file instanceof File) || !file.size) { setError('Choose the Post Performance CSV.'); return }
    await run(async () => { setPlan(await planFile(SOURCE, file)); setFileName(null) })
  }

  async function undoLast(planId: string) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await undoPlan(SOURCE, planId)
      if (result.job?.state === 'undoing') continue
      if (result.job?.state !== 'undone') throw new Error('Undo could not finish.')
      setNotice(result.kept.length ? `Import undone. Kept in Ledger after edits in Stump: ${result.kept.map(item => item.name ?? item.id).join(', ')}.` : 'Import undone.')
      await refresh()
      return
    }
    throw new Error('Undo is still in progress. Use Undo last import again to continue.')
  }

  const canApply = plan && !plan.applied && (plan.summary.created > 0 || plan.summary.updated > 0)
  const head = data?.head?.planId

  return <section className="st-card st-buffer" aria-labelledby="sprout-import-title">
    <PanelTitle icon="arrows" id="sprout-import-title">Switch from Sprout Social</PanelTitle>
    <p className="st-meta">Import published posts and their metrics from the Post Performance CSV. Set your Sprout reporting time zone to UTC before exporting.</p>
    {!plan ? <form className="st-spaced" onSubmit={review} aria-label="Sprout Social export">
      <div className="st-actions st-buffer-pick">
        <FilePick name="file" label="Choose the Sprout Social CSV" short="Choose the CSV" accept=".csv,text/csv" named onChosen={setFileName} />
        <button className="st-button primary" type="submit" disabled={busy || !fileName}>Review import</button>
      </div>
      {head ? <div className="st-actions st-spaced"><button className="st-button" type="button" disabled={busy}
        onClick={() => void run(() => undoLast(head))}>Undo last Sprout Social import</button></div> : null}
    </form> : <div className="st-spaced">
      <p className="st-name">{canApply ? `${label(plan.summary.created, 'new post')} · ${label(plan.summary.updated, 'update')}` : 'No changes to apply.'}</p>
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">{plan.rejected.map(row =>
        <li className="st-row" key={row.sourceId}>{row.reason}</li>)}</ul></> : null}
      {plan.existing?.length ? <><h3>Already in Ledger</h3><ul className="st-list">{plan.existing.map(row =>
        <li className="st-row" key={row.source_id}>{row.name ?? row.id}</li>)}</ul></> : null}
      {plan.changes.length ? <><h3>Changes to existing posts</h3><ul className="st-list">{plan.changes.map(change =>
        <li className="st-row" key={change.source_id}><div className="st-row-main">
          <div className="st-name">{change.name ?? change.id}</div>
          {change.conflict ? <div className="st-meta">Edited in Stump. The edit stays.</div>
            : <ul>{change.fields.map(field => <li key={field.field}>{field.field} from {display(field.before)} to {display(field.after)}</li>)}</ul>}
        </div></li>)}</ul></> : null}
      <div className="st-actions st-spaced">
        {canApply ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void run(async () => { await applyPlan(SOURCE, plan); setPlan(null); setNotice('Sprout Social import applied.'); await refresh() })}>Apply import</button> : null}
        <button className="st-button" type="button" disabled={busy}
          onClick={() => void run(async () => { if (!plan.applied) await undoPlan(SOURCE, plan.planId); setPlan(null) })}>{canApply ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {busy ? <p className="st-meta" role="status">Working on the import…</p> : null}
    {notice ? <p className="st-note" role="status">{notice} <a href="/app/ledger">View Ledger</a></p> : null}
    {error || statusError ? <p className="st-error" role="alert">{error ?? statusError}</p> : null}
  </section>
}
