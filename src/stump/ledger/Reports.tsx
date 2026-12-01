import { useEffect, useState } from 'react'
import { runAction } from '../ui/api.ts'
import { SelectField, useLoaded } from '../ui/kit.tsx'
import { downloadCsv } from '../ui/download.ts'
import type { LedgerReport, ReportCounts, ReportGroup, ReportPeriod } from './reports.ts'

const GROUP_LABELS: Record<ReportGroup, string> = {
  network: 'Network', venue: 'Venue', person: 'Person', product: 'Product', campaign: 'Campaign',
}

export function Reports() {
  const [period, setPeriod] = useState<ReportPeriod>('week')
  const [date, setDate] = useState('')
  const [group, setGroup] = useState<ReportGroup>('network')
  useEffect(() => { setDate(new Date().toISOString().slice(0, 10)) }, [])

  return <>
    <div className="st-form st-report-options">
      <SelectField label="Period" value={period} onChange={event => setPeriod(event.target.value as ReportPeriod)}>
        <option value="week">Weekly</option><option value="month">Monthly</option>
      </SelectField>
      <label className="st-field">Date in period (UTC)<input type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
      <SelectField label="Group by" value={group} onChange={event => setGroup(event.target.value as ReportGroup)}>
        {Object.entries(GROUP_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </SelectField>
    </div>
    {date ? <ReportSummary key={`${period}/${date}`} period={period} date={date} group={group} /> : <p className="st-meta">Choose a date to view a report.</p>}
  </>
}

function ReportSummary({ period, date, group }: { period: ReportPeriod; date: string; group: ReportGroup }) {
  const { data, error } = useLoaded(() => runAction<LedgerReport & { csv: string }>('stump.results.read', { action: 'report', period, date }))
  if (error) return <p className="st-error" role="alert">{error}</p>
  if (!data) return <p className="st-meta" role="status">Loading report…</p>
  const { from, through, totals, groups, csv } = data

  return <>
    <div className="st-bar st-report-heading">
      <h2 className="st-panel-title" id="ledger-report-period">{from} to {through} (UTC)</h2>
      <button className="st-button primary" type="button" onClick={() => downloadCsv(csv, `stump-ledger-${period}-${from}.csv`)}>Export report CSV</button>
    </div>
    <div className="st-table-panel"><table className="st-table st-report-table" aria-labelledby="ledger-report-period">
      <thead><tr><th scope="col">{GROUP_LABELS[group]}</th><th scope="col">Posts</th><th scope="col">Replies</th><th scope="col">Hand-offs</th></tr></thead>
      <tbody>
        <ReportLine name="Total" counts={totals} />
        {groups[group].map(row => <ReportLine key={row.id === null ? 'none' : `id:${row.id}`} name={row.name} counts={row} />)}
      </tbody>
    </table></div>
  </>
}

function ReportLine({ name, counts }: { name: string; counts: ReportCounts }) {
  return <tr><th scope="row">{name}</th><td>{counts.posts}</td><td>{counts.replies}</td><td>{counts.hand_offs}</td></tr>
}
