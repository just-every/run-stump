import { useState, type FormEvent } from 'react'
import { FilePick, PanelTitle, useLoaded } from '../../ui/kit.tsx'
import { applyPlan, importStatus, ImportError, planFile, undoPlan, type ImportSourceId, type Plan } from '../../venues/ui/importer.ts'

const SOURCE = 'brand24' as ImportSourceId
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const FIELD_LABELS: Record<string, string> = { url: 'Link', published_at: 'Published', title: 'Title', text: 'Text', author: 'Author' }
type Brand24Plan = Plan & { summary: { omittedColumns?: string[]; ignoredSheets?: number; shortenedFields?: number; linksOnly?: number } }

function explain(error: unknown): string {
  if (error instanceof ImportError) {
    if (typeof error.details.reason === 'string') return error.details.reason
    return `The import could not finish (${error.code.replaceAll('_', ' ')}).`
  }
  return error instanceof Error ? error.message : 'The import could not finish. Try again.'
}

export function Brand24Import() {
  const { data, error: statusError, refresh } = useLoaded(() => importStatus(SOURCE))
  const [file, setFile] = useState<string | null>(null)
  const [plan, setPlan] = useState<Brand24Plan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const lastImport = data?.head?.planId
  const changes = plan?.differences ?? { additions: [], replacements: [] }
  const adding = changes.additions.filter(key => JSON.parse(key)[0] === 'finding').length
  const updating = changes.replacements.filter(key => JSON.parse(key)[0] === 'finding').length
  const canApply = plan && !plan.applied && (adding > 0 || updating > 0)
  const summary = plan?.summary

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setMessage(null)
    try { await work() } catch (cause) { setError(explain(cause)) } finally { setBusy(false) }
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const chosen = new FormData(event.currentTarget).get('file')
    if (chosen instanceof File && chosen.size) await run(async () => {
      if (chosen.size > 8_388_608) throw new Error('Choose an Excel report up to 8 MiB. Export a shorter date range in Brand24.')
      setPlan(await planFile(SOURCE, chosen))
      setFile(null)
    })
  }

  async function reverse(planId: string) {
    for (let round = 0; round < 200; round++) {
      const answer = await undoPlan(SOURCE, planId)
      if (!answer.job || answer.job.state === 'undone' || answer.job.state === 'rolled_back') return answer.kept ?? []
    }
    throw new ImportError('undo_incomplete')
  }

  return <section className="st-card st-buffer" aria-labelledby="brand24-import-title">
    <PanelTitle icon="arrows" id="brand24-import-title">Switch from Brand24</PanelTitle>
    <p className="st-meta">Bring a Brand24 Mentions Excel report into Listening.</p>
    {!plan ? <form onSubmit={review} className="st-spaced">
      <div className="st-actions st-buffer-pick">
        <FilePick name="file" label="Choose the Brand24 Excel report" accept=".xlsx" named onChosen={setFile} />
        <button className="st-button primary" type="submit" disabled={busy || !file}>{busy ? 'Reading…' : 'Review import'}</button>
      </div>
      {lastImport ? <div className="st-actions st-spaced">
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => {
          const kept = await reverse(lastImport)
          setMessage(kept.length ? `Import undone. Kept ${count(kept.length, 'record')} edited or used since.` : 'Import undone.')
          await refresh()
        })}>Undo last import</button>
      </div> : null}
    </form> : <div className="st-spaced">
      <p className="st-name">{canApply ? `${count(adding, 'new mention')} and ${count(updating, 'updated mention')}` : 'No mentions to add or update.'}</p>
      {summary?.omittedColumns?.length ? <p className="st-meta">Columns left out of Listening include {summary.omittedColumns.join(', ')}.</p> : null}
      {summary?.ignoredSheets ? <p className="st-meta">Skipped {count(summary.ignoredSheets, 'worksheet')} without mention columns.</p> : null}
      {summary?.shortenedFields ? <p className="st-meta">Shortened {count(summary.shortenedFields, 'long text field')}.</p> : null}
      {summary?.linksOnly ? <p className="st-meta">Reddit mentions carry their link and date.</p> : null}
      {plan.changes.length ? <details className="st-spaced">
        <summary>Review mention changes</summary>
        <ul className="st-list">
          {plan.changes.map(change => <li className="st-row" key={change.source_id}>
            <div className="st-row-main">
              <strong className="st-name">{change.name}</strong>
              {change.conflict ? <p>{change.reason ?? 'Stump will keep the current record.'}</p> : null}
              {change.fields.map(({ field, before, after }) => <p className="st-meta" key={field}>
                {FIELD_LABELS[field]} · {before === null ? null : <>{String(before)} → </>}{after === null ? 'Empty' : String(after)}
              </p>)}
            </div>
          </li>)}
        </ul>
      </details> : null}
      {plan.existing?.length ? <p className="st-meta">Kept {count(plan.existing.length, 'mention')} already in Stump.</p> : null}
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">
        {plan.rejected.map(row => <li className="st-row" key={row.sourceId}>{row.reason}</li>)}
      </ul></> : null}
      <div className="st-actions st-spaced">
        {canApply ? <button className="st-button primary" type="button" disabled={busy} onClick={() => void run(async () => {
          await applyPlan(SOURCE, plan)
          setPlan(null)
          setMessage('Import complete. Open Listening to see your Brand24 history.')
          await refresh()
        })}>{busy ? 'Applying…' : 'Apply import'}</button> : null}
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(async () => {
          if (!plan.applied) await reverse(plan.planId)
          setPlan(null)
        })}>{canApply ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {message ? <p className="st-note" role="status">{message}</p> : null}
    {error || statusError ? <p className="st-error" role="alert">{error ?? statusError}</p> : null}
  </section>
}
