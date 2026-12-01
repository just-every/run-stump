import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { runAction } from '../ui/api.ts'
import { SelectField, useLoaded } from '../ui/kit.tsx'
import type { MentionFilters, MentionFindingPage, MentionReport } from './ui-types.ts'

const TOOL = 'stump.mentions.report'
export const SOURCE_NAMES = { hn: 'Hacker News', rss: 'RSS', bluesky: 'Bluesky', mastodon: 'Mastodon', brand24: 'Brand24', discourse: 'Discourse' }
const labelDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const labelWeek = (week: string) => labelDate.format(new Date(week))
const countMentions = (count: number) => `${count} ${count === 1 ? 'mention' : 'mentions'}`

interface TrendsProps { revision: number; onOpenFinding: () => void }

export function MentionTrends({ revision, onOpenFinding }: TrendsProps) {
  const [opened, setOpened] = useState(false)
  return <details className="st-card st-mention-trends" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary><h2>Mention trends</h2></summary>
    {opened ? <WeeklyMentions revision={revision} onOpenFinding={onOpenFinding} /> : null}
  </details>
}

function WeeklyMentions({ revision, onOpenFinding }: TrendsProps) {
  const [filters, setFilters] = useState<MentionFilters>({})
  const [week, setWeek] = useState<string | null>(null)
  const report = useLoaded(async () => ({ filters, result: await runAction<MentionReport>(TOOL, { action: 'report', ...filters }) }), JSON.stringify([filters, revision]))
  const options = report.data?.result.options
  const data = report.data?.filters === filters ? report.data.result : null
  function choose(next: MentionFilters) {
    setFilters({ ...filters, ...next })
    setWeek(null)
  }
  return <>
    <p className="st-note">Share of voice counts each finding once per tracked name. Weeks start on Monday in UTC.</p>
    {options ? <div className="st-mention-filters">
      <SelectField label="Source" value={filters.source ?? ''} onChange={event => choose({ source: (event.target.value || undefined) as MentionFilters['source'] })}>
        <option value="">All sources</option>
        {Object.entries(SOURCE_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </SelectField>
      <SelectField label="Venue" value={filters.venue_id ?? ''} onChange={event => choose({ venue_id: event.target.value || undefined })}>
        <option value="">All venues</option>
        {options.venues.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </SelectField>
      <SelectField label="Product" value={filters.product_id ?? ''} onChange={event => choose({ product_id: event.target.value || undefined })}>
        <option value="">All products</option>
        {options.products.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </SelectField>
    </div> : null}
    {report.error ? <p className="st-error" role="status">{report.error}</p> : null}
    {!data && !report.error ? <p className="st-note" role="status">Loading mention trends.</p> : null}
    {data && !data.configured ? <p className="st-note">Add company or product names and competitors in Brand to start tracking mentions.</p> : null}
    {data?.configured && !data.peak_week ? <p className="st-note">No matching mentions in the past eight weeks.</p> : null}
    {data?.peak_week ? <ol className="st-mention-weeks">
      {data.weeks.map(row => {
        const expanded = week === row.week_start
        return <li key={row.week_start}>
          <div className="st-card-head st-mention-week-head">
            <h3>Week of <time dateTime={row.week_start}>{labelWeek(row.week_start)}</time></h3>
            {row.total ? <button type="button" className="st-button" aria-expanded={expanded} onClick={() => setWeek(expanded ? null : row.week_start)}>
              {row.week_start === data.peak_week ? 'Peak · ' : ''}{countMentions(row.total)}
            </button> : <span className="st-note">0 mentions</span>}
          </div>
          {row.total ? <dl className="st-mention-names">
            {row.names.map(name => <div key={name.name}><dt>{name.name}</dt><dd>{countMentions(name.count)} · {name.share}%</dd></div>)}
          </dl> : null}
          {expanded ? <WeekFindings week={row.week_start} filters={filters} revision={revision} onOpenFinding={onOpenFinding} /> : null}
        </li>
      })}
    </ol> : null}
  </>
}

function WeekFindings({ week, filters, revision, onOpenFinding }: TrendsProps & { week: string; filters: MentionFilters }) {
  const [offset, setOffset] = useState(0)
  const findings = useLoaded(() => runAction<MentionFindingPage>(TOOL, { action: 'findings', ...filters, week_start: week, offset }), `${offset}:${revision}`)
  const data = findings.data?.offset === offset ? findings.data : null
  return <div className="st-mention-findings">
    <h4>Findings behind this week</h4>
    {findings.error ? <p className="st-error" role="status">{findings.error}</p> : null}
    {!data && !findings.error ? <p className="st-note" role="status">Loading findings.</p> : null}
    {data ? <>
      {data.items.length ? <ul>{data.items.map(item => <li key={item.id}>
        <Link className="st-open-link" to="/app/listening" search={{ watch: item.watch_id, finding: item.id }} onClick={onOpenFinding}>{item.title}</Link>
        {' '}<span className="st-note">· {SOURCE_NAMES[item.source]}</span>
      </li>)}</ul> : <p className="st-note">No findings on this page.</p>}
      {offset || data.total > data.limit ? <div className="st-actions">
        <button type="button" className="st-button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.limit))}>Previous findings</button>
        <button type="button" className="st-button" disabled={offset + data.limit >= data.total} onClick={() => setOffset(offset + data.limit)}>Next findings</button>
      </div> : null}
    </> : null}
  </div>
}
