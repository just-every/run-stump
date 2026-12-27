import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { ActionError, runAction } from '../ui/api.ts'
import { Icon } from '../ui/icons.tsx'
import { Outcome, Parts, SelectField, useLoaded, useRun } from '../ui/kit.tsx'
import { useAfterPause } from '../ui/pause.tsx'
import { deviceZone, instantIn, storedZone, wallText, zoneName } from '../ui/zones.ts'
import { periodOf } from '../venues/period.ts'
import type { CalendarEntry, CalendarRange, CalendarState } from './range.ts'

export const VIEWS = { month: 'Month', week: 'Week', list: 'List' } as const
export type CalendarView = keyof typeof VIEWS

const STATES: Record<CalendarState, string> = { scheduled: 'Scheduled', paused: 'Paused', handed_off: 'Handed off', uncertain: 'Delivery unconfirmed', posted: 'Posted' }
const FILTERS = { account_id: 'Account', person_id: 'Person', venue_id: 'Venue', campaign: 'Campaign', state: 'State' } as const
type Filter = keyof typeof FILTERS
const FILTER_FIELDS = Object.keys(FILTERS) as Filter[]
const DAY = 86_400_000
const DRAG_TYPE = 'application/x-stump-calendar-item'
const dateOf = (at: number) => new Date(at).toISOString().slice(0, 10)
const utc = (fields: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...fields, timeZone: 'UTC' })
const monthName = utc({ month: 'long', year: 'numeric' })
const weekName = utc({ month: 'short', day: 'numeric', year: 'numeric' })
const longDay = utc({ weekday: 'long', month: 'long', day: 'numeric' })
const shortDay = utc({ weekday: 'short', day: 'numeric' })
const weekday = utc({ weekday: 'short' })
const timeIn = (at: string, zone: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(Date.parse(at))
const dateIn = (at: string, zone: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: zone }).format(Date.parse(at))
const entryKey = (entry: CalendarEntry) => `${entry.source}:${entry.id}`
/** The day and the time of day an entry goes out on the clock of `zone`. */
const wallOf = (entry: CalendarEntry, zone: string) => {
  const [day, time] = wallText(Date.parse(entry.at), zone).split('T') as [string, string]
  return { day, time: time + entry.at.slice(16, 19) }
}

async function loadRange(from: string, to: string) {
  const items: CalendarEntry[] = []
  let offset: number | null = 0
  do {
    const page: CalendarRange = await runAction('stump.calendar.plan', { action: 'range', from, to, offset })
    items.push(...page.items)
    offset = page.next_offset
  } while (offset !== null)
  return items
}

function options(field: Filter, items: CalendarEntry[]) {
  const labels = new Map<string, string>()
  for (const item of items) {
    const value = item[field]
    if (!value) continue
    const label = field === 'account_id' ? [item.account_handle, item.network].filter(Boolean).join(' · ')
      : field === 'person_id' ? item.person_name
      : field === 'venue_id' ? item.venue_name
      : field === 'state' ? STATES[item.state] : value
    labels.set(value, label || value)
  }
  return [...labels].sort((a, b) => a[1].localeCompare(b[1]))
}

// Keep the product's accent stable across date ranges, filters and views.
function productHue(id: string | null) {
  if (!id) return undefined
  let hash = 2166136261
  for (const char of id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619)
  return (hash >>> 0) * 360 / 2 ** 32
}

function CalendarCard({ entry, zone, busy, onEdit }: { entry: CalendarEntry; zone: string; busy: boolean; onEdit(entry: CalendarEntry): void }) {
  const content = <>
    <span className="st-calendar-card-meta"><time dateTime={entry.at}>{timeIn(entry.at, zone)}</time><span>{STATES[entry.state]}</span></span>
    <span className="st-calendar-card-text">{entry.text?.trim() || STATES[entry.state]}</span>
    <Parts className="st-calendar-card-meta" parts={[entry.product_name, entry.account_handle, entry.person_name, entry.venue_name, entry.campaign]} />
    {entry.next_step ? <span className="st-calendar-card-meta">{entry.next_step}</span> : null}
  </>
  return <div className="st-calendar-card" data-calendar-entry={entryKey(entry)}
    style={{ '--st-calendar-product-hue': productHue(entry.product_id) } as CSSProperties}>
    {entry.can_reschedule ? <button type="button" className="st-calendar-card-button" disabled={busy} draggable={!busy}
      onDragStart={event => { event.dataTransfer.setData(DRAG_TYPE, entryKey(entry)); event.dataTransfer.effectAllowed = 'move' }}
      onClick={() => onEdit(entry)} aria-label={`Reschedule ${entry.text?.trim() || 'scheduled item'}`}>{content}</button> : content}
  </div>
}

interface Props { date: string; view: CalendarView; onNavigate(date: string, view: CalendarView): void }

export function CalendarPage({ date, view, onNavigate }: Props) {
  const at = Date.parse(date), period = view === 'week' ? 'week' : 'month'
  const { start, end } = periodOf(at, period)
  const [filters, setFilters] = useState<Partial<Record<Filter, string>>>({})
  return <section className="st-page st-calendar" aria-labelledby="calendar-title">
    <h1 id="calendar-title">Content calendar</h1>
    <p><Link className="st-button" to="/app/compose" search={{ plan: 'all' }}>Draft plan</Link>{' '}Review a sheet or choose a venue’s next draft.</p>
    <div className="st-calendar-controls">
      <div className="st-actions" role="group" aria-label="Calendar view">
        {(Object.keys(VIEWS) as CalendarView[]).map(mode => <button key={mode} type="button" className="st-button"
          aria-pressed={mode === view} onClick={() => onNavigate(date, mode)}>{VIEWS[mode]}</button>)}
      </div>
      <label className="st-field">Go to date<input type="date" value={date} onChange={event => {
        if (event.target.value && event.target.validity.valid) onNavigate(event.target.value, view)
      }} /></label>
    </div>
    <div className="st-calendar-header">
      <h2 className="st-panel-title">{period === 'month' ? monthName.format(start) : weekName.formatRange(start, end - DAY)}</h2>
      <div className="st-actions">
        <button className="st-button small" type="button" onClick={() => onNavigate(dateOf(start - DAY), view)}>Previous {period}</button>
        <button className="st-button small" type="button" onClick={() => onNavigate(dateOf(end), view)}>Next {period}</button>
      </div>
    </div>
    <CalendarPeriod key={`${start}:${end}`} start={start} end={end} view={view} filters={filters}
      setFilter={(field, value) => setFilters(current => ({ ...current, [field]: value }))} />
  </section>
}

function CalendarPeriod({ start, end, view, filters, setFilter }: {
  start: number; end: number; view: CalendarView
  filters: Partial<Record<Filter, string>>; setFilter(field: Filter, value: string): void
}) {
  // The clock the person schedules on, as in Compose. The server renders before it can know that clock.
  const [zone, setZone] = useState('UTC')
  useEffect(() => setZone(storedZone() ?? deviceZone()), [])
  // A day on that clock can begin or end on the UTC day beside it.
  const { data, error, refresh } = useLoaded(() => loadRange(dateOf(start - DAY), dateOf(end + DAY)))
  useAfterPause(refresh)
  const { busy, message, run } = useRun()
  const [editing, setEditing] = useState<CalendarEntry | null>(null)
  const [nextOpen, setNextOpen] = useState<string | null>(null)
  const from = dateOf(start), until = dateOf(end)
  const items = (data ?? []).filter(entry => { const { day } = wallOf(entry, zone); return day >= from && day < until })
  const shown = items.filter(item => FILTER_FIELDS.every(field => !filters[field] || item[field] === filters[field]))
  const days = Array.from({ length: (end - start) / DAY }, (_, index) => start + index * DAY)
  const byDay = new Map(days.map(day => [dateOf(day), [] as CalendarEntry[]]))
  for (const entry of shown) byDay.get(wallOf(entry, zone).day)?.push(entry)

  async function move(entry: CalendarEntry, wall: string) {
    if (!entry.can_reschedule || busy) return
    if (wall === Object.values(wallOf(entry, zone)).join('T')) { setEditing(null); return }
    const at = new Date(instantIn(wall, zone)).toISOString()
    setNextOpen(null)
    await run(async () => {
      const { item } = await runAction<{ item: { state: string } }>('stump.items.schedule', {
        action: 'schedule', item_id: entry.id, account_id: entry.account_id, at,
        previous_at: entry.at, expected_revision: entry.revision,
      }).catch(error => {
        if (error instanceof ActionError && error.code === 'shared_limit' && typeof error.fields.next_open_at === 'string')
          setNextOpen(error.fields.next_open_at)
        throw error
      })
      setEditing(null)
      await refresh()
      return item
    }, item => item.state === 'paused' ? 'Time updated. Publishing is paused.' : 'Schedule updated.')
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    const form = new FormData(event.currentTarget)
    // A browser leaves the seconds out when they are zero.
    void move(editing, `${form.get('date')}T${`${form.get('time')}:00`.slice(0, 8)}`)
  }

  return <>
    <div className="st-calendar-filters" role="group" aria-label="Calendar filters">
      {FILTER_FIELDS.map(field => {
        const choices = options(field, items), selected = filters[field]
        return <SelectField key={field} label={FILTERS[field]} value={selected ?? ''} onChange={event => setFilter(field, event.target.value)}>
          <option value="">All</option>
          {selected && !choices.some(([value]) => value === selected) ? <option value={selected}>No matches in this period</option> : null}
          {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
      })}
    </div>
    <div className="st-calendar-info">
      <span className="st-meta"><Icon name="clock" /> Times in {zoneName(zone)}</span>
      <Outcome message={message && nextOpen ? {
        ...message, text: `${message.text} Next opening is ${dateIn(nextOpen, zone)} at ${timeIn(nextOpen, zone)} ${zoneName(zone)}.`,
      } : message} />
    </div>
    {editing ? <form key={entryKey(editing)} className="st-panel st-calendar-edit" aria-label="Reschedule item" onSubmit={submit}>
      <h3>{editing.text?.trim() || 'Reschedule item'}</h3>
      <div className="st-actions">
        <label className="st-field">New date ({zoneName(zone)})<input name="date" type="date" defaultValue={wallOf(editing, zone).day} required autoFocus /></label>
        <label className="st-field">New time ({zoneName(zone)})<input name="time" type="time" step="1" defaultValue={wallOf(editing, zone).time} required /></label>
        <button type="submit" className="st-button primary" disabled={busy}>Save schedule</button>
        <button type="button" className="st-button" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
      </div>
    </form> : null}
    {error ? <p className="st-error" role="alert">{error} <button type="button" className="st-button small" onClick={() => void refresh()}>Retry</button></p> : null}
    {!data && !error ? <p className="st-meta" role="status">Loading calendar…</p> : null}
    {data && !shown.length ? <p className="st-meta" role="status">No items match this period and filters.</p> : null}
    {data ? <div className={`st-calendar-days ${view}`} role="group" aria-label={`${VIEWS[view]} calendar`}>
      {view === 'month' ? days.slice(0, 7).map((_, index) =>
        <span key={index} className="st-calendar-weekday" aria-hidden="true">{weekday.format(Date.UTC(2024, 0, 1 + index))}</span>) : null}
      {days.map((day, index) => {
        const key = dateOf(day), entries = byDay.get(key) ?? []
        if (view === 'list' && !entries.length) return null
        return <section key={key} className="st-calendar-day" aria-label={longDay.format(day)} data-day={key}
          style={view === 'month' && index === 0 ? { '--st-calendar-start': (new Date(day).getUTCDay() + 6) % 7 + 1 } as CSSProperties : undefined}
          onDragOver={event => { if (!busy && event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
          onDrop={event => {
            const entry = shown.find(item => entryKey(item) === event.dataTransfer.getData(DRAG_TYPE))
            if (!entry) return
            event.preventDefault()
            void move(entry, `${key}T${wallOf(entry, zone).time}`)
          }}>
          <h3><time dateTime={key}>{view === 'list' ? longDay.format(day) : shortDay.format(day)}</time></h3>
          {entries.map(entry => <CalendarCard key={entryKey(entry)} entry={entry} zone={zone} busy={busy} onEdit={setEditing} />)}
        </section>
      })}
    </div> : null}
  </>
}
