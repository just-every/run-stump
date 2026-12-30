import { useState, type FormEvent } from 'react'
import { FigureChanges } from './Figures.tsx'
import { FilePick, PanelTitle, useLoaded } from '../../ui/kit.tsx'
import { applyPlan, cancelReview, ImportError, importStatus, planFile, reconcilePlan, undoPlan, type Plan } from '../../venues/ui/importer.ts'

const SOURCE = 'sprout-social'
const label = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const display = (value: unknown) => value == null ? 'None' : typeof value === 'object' ? JSON.stringify(value) : String(value)

interface ReportPlan extends Plan {
  omittedColumns: string[]
  newPosts: Array<{ id: string; name: string; by: string; date: string; metrics: Record<string, number> }>
}

export function SproutImport() {
  const [plan, setPlan] = useState<ReportPlan | null>(null)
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
    await run(async () => { setPlan(await planFile<ReportPlan>(SOURCE, file)); setFileName(null) })
  }

  async function reconcile(planId: string) {
    const result = await reconcilePlan(SOURCE, planId)
    const mismatches = result.sourceIds.filter(row => row.status === 'mismatched').length
    const saved = result.counts.shared ? ` Evidence saved for ${label(result.counts.shared, 'shared X post')}.` : ''
    const checked = `Verified ${label(result.counts.nativeTargets, 'post')} in Ledger.${saved}`
    return result.ok ? checked : `${checked} ${label(mismatches, 'source row')} no longer matches the import.`
  }

  async function apply(reviewed: Pick<Plan, 'planId' | 'fingerprint'>) {
    await applyPlan(SOURCE, reviewed)
    setPlan(null)
    setNotice('Sprout Social import applied.')
    await refresh()
    setNotice(`Sprout Social import applied. ${await reconcile(reviewed.planId)}`)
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

  const canApply = plan && !plan.applied && plan.summary.created + plan.summary.updated + (plan.summary.shared ?? 0) > 0
  const head = data?.head?.planId
  const pending = data?.pending
  const canResume = pending?.job && ['queued', 'applying', 'running', 'pending'].includes(pending.job.state)

  return <section className="st-card st-buffer" aria-labelledby="sprout-import-title">
    <PanelTitle icon="arrows" id="sprout-import-title">Switch from Sprout Social</PanelTitle>
    <p className="st-meta">Import published posts and their metrics from the Post Performance CSV. Set your Sprout reporting time zone to UTC before exporting.</p>
    {!plan ? <form className="st-spaced" onSubmit={review} aria-label="Sprout Social export">
      <div className="st-actions st-buffer-pick">
        {pending?.planId && !pending.job ? <button type="button" className="st-button" disabled={busy}
          onClick={() => void run(async () => { await cancelReview(SOURCE, pending.planId); await refresh() })}>Cancel pending Sprout Social review</button> : <>
          <FilePick name="file" label="Choose the Sprout Social CSV" short="Choose the CSV" accept=".csv,text/csv" named onChosen={setFileName} />
          <button className="st-button primary" type="submit" disabled={busy || !fileName || !!canResume}>Review import</button>
        </>}
      </div>
      {pending && canResume ? <div className="st-actions st-spaced">
        <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void run(() => apply(pending))}>Resume approved Sprout Social import</button>
        <button className="st-button" type="button" disabled={busy}
          onClick={() => void run(() => undoLast(pending.planId))}>Undo unfinished import</button>
      </div> : null}
      {head && !canResume && (!pending || pending.job) ? <div className="st-actions st-spaced">
        <button className="st-button" type="button" disabled={busy}
          onClick={() => void run(async () => setNotice(await reconcile(head)))}>Check imported posts</button>
        <button className="st-button" type="button" disabled={busy}
          onClick={() => void run(() => undoLast(head))}>Undo last Sprout Social import</button>
      </div> : null}
    </form> : <div className="st-spaced">
      <p className="st-name">{canApply ? `${label(plan.summary.created, 'new post')} · ${label(plan.summary.updated, 'update')}` : 'No changes to apply.'}
        {plan.summary.shared ? ` · ${label(plan.summary.shared, 'shared X post')}` : null}</p>
      {plan.existing?.some(row => row.shared) ? <p className="st-meta">Ledger keeps the first entry for each shared X post.
        {' '}If Undo removes it, Ledger uses the details and results saved from Sprout.</p> : null}
      {plan.summary.previouslySkippedX ? <p className="st-meta">Check the previously skipped X post IDs against the latest Sprout report before applying. {plan.summary.previouslySkippedX.join(', ')}</p> : null}
      {plan.newPosts.length ? <><h3>New posts</h3><ul className="st-list">{plan.newPosts.map(post =>
        <li className="st-row" key={post.id}><div className="st-row-main">
          <div className="st-name">{post.name}</div>
          <div className="st-meta">{post.by} · {post.date}</div>
          {Object.keys(post.metrics).length ? <div className="st-meta">{Object.entries(post.metrics).map(([metric, value]) =>
            `${metric.replace(/_/g, ' ')} ${value}${metric === 'engagement_rate_per_impression' ? '%' : ''}`).join(' · ')}</div> : null}
        </div></li>)}</ul>
        {plan.summary.created > plan.newPosts.length ? <p className="st-meta">Showing the first {plan.newPosts.length} of {plan.summary.created} new posts.</p> : null}
      </> : null}
      {plan.omittedColumns.length ? <p className="st-meta">Columns not saved to Ledger: {plan.omittedColumns.join(', ')}.</p> : null}
      {plan.summary.gone ? <p className="st-meta">Earlier records absent from this report are kept.</p> : null}
      {plan.rejected.length ? <><h3>Skipped rows</h3><ul className="st-list">{plan.rejected.map(row =>
        <li className="st-row" key={row.sourceId}>{row.reason}</li>)}</ul></> : null}
      {plan.existing?.length ? <><h3>Already in Ledger</h3><ul className="st-list">{plan.existing.map(row =>
        <li className="st-row" key={row.source_id}>{row.name ?? row.id}</li>)}</ul></> : null}
      {plan.changes.length ? <><h3>Changes to existing posts</h3><ul className="st-list">{plan.changes.map(change =>
        <li className="st-row" key={change.source_id}><div className="st-row-main">
          <div className="st-name">{change.name ?? change.id}</div>
          {change.conflict ? <div className="st-meta">Edited in Stump. The edit stays.</div>
            : <ul>{change.fields.map(field => <li key={field.field}>{field.field}{field.field === 'Metrics'
              ? <FigureChanges before={{ values: field.before as Record<string, number> }}
                after={{ values: field.after as Record<string, number>, from_earlier_report: change.from_earlier_report }} />
              : <> from {display(field.before)} to {display(field.after)}</>}</li>)}</ul>}
        </div></li>)}</ul></> : null}
      <div className="st-actions st-spaced">
        {canApply ? <button className="st-button primary" type="button" disabled={busy}
          onClick={() => void run(() => apply(plan))}>Apply import</button> : null}
        <button className="st-button" type="button" disabled={busy}
          onClick={() => void run(async () => { if (!plan.applied) await cancelReview(SOURCE, plan.planId); setPlan(null) })}>{canApply ? 'Cancel' : 'Close'}</button>
      </div>
    </div>}
    {busy ? <p className="st-meta" role="status">Working on the import…</p> : null}
    {notice ? <p className="st-note" role="status">{notice} <a href="/app/ledger">View Ledger</a></p> : null}
    {error || statusError ? <p className="st-error" role="alert">{error ?? statusError}</p> : null}
  </section>
}
