// Hootsuite Analytics → Post performance → CSV, filtered to X accounts.
import { parseCsv } from './csv.ts'
import { ImportInputError, type ImportRow, type RejectedRow } from './types.ts'

const METRICS = [
  ['likes', 'likes'], ['replies', 'replies'], ['reposts', 'reposts'], ['quotes', 'quotes'],
  ['impressions', 'impressions'], ['engagements', 'engagements'], ['engagement rate', 'engagement_rate'],
  ['link clicks', 'link_clicks'], ['video views', 'video_views'],
] as const

function columns(cells: string[]) {
  const names = cells.map(cell => cell.trim().toLowerCase())
  function find(...options: string[]) {
    for (const option of options) {
      const index = names.indexOf(option)
      if (index >= 0) return index
    }
    return -1
  }
  return {
    id: find('post id'),
    date: find('date', 'post date', 'published date', 'published at'),
    text: find('message', 'post', 'post text'),
    network: find('social network', 'network', 'platform'),
    metrics: METRICS.map(([label, key]) => ({ index: find(label, `post ${label}`), key })).filter(column => column.index >= 0),
  }
}

/** Hootsuite reports Analytics times in GMT. A timestamp's explicit offset takes precedence. */
function postedAt(value: string): number | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})(.*)$/u.exec(value)
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/u.exec(value)
  if (!date && !us) return null
  const day = date ? date[0].slice(0, 10) : `${us![3]}-${us![1]!.padStart(2, '0')}-${us![2]!.padStart(2, '0')}`
  const midnight = Date.parse(day)
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return null
  const time = (date ?? us)![4]!.trim().replace(/^T/u, '')
  if (!time) return midnight
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(?:\s?(AM|PM))?(?:\s?(Z|GMT|UTC|[+-]\d{2}:?\d{2}))?$/iu.exec(time)
  if (!clock) return null
  const [, hours, minutes, seconds = '00', fraction = '', period, zone] = clock
  const hour = Number(hours)
  if (hour > 23 || (period && (hour < 1 || hour > 12)) || Number(minutes) > 59 || Number(seconds) > 59) return null
  const hh = period ? hour % 12 + (period.toUpperCase() === 'PM' ? 12 : 0) : hour
  const offset = zone && /^[+-]/u.test(zone) ? zone : 'Z'
  const at = Date.parse(`${day}T${String(hh).padStart(2, '0')}:${minutes}:${seconds}${fraction}${offset}`)
  return Number.isFinite(at) ? at : null
}

function metric(value: string, rate: boolean): number | undefined {
  if (!value || /^(?:—|-|n\/?a)$/iu.test(value)) return undefined
  const number = rate ? value.replace(/%$/u, '').trim() : value
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(number)) return NaN
  const amount = Number(number.replaceAll(',', ''))
  return rate && Number.isFinite(amount) || Number.isSafeInteger(amount) ? amount : NaN
}

export function parseHootsuiteCsv(input: string, maxRows: number): { rows: ImportRow[]; rejected: RejectedRow[] } {
  const csv = parseCsv(input, maxRows + 12)
  const records = [{ line: 1, cells: csv.header }, ...csv.rows]
  // A report can start with its title and date range before the table.
  const header = records.slice(0, 12).findIndex(({ cells }) => {
    const { id, date, text } = columns(cells)
    return id >= 0 && date >= 0 && text >= 0
  })
  if (header < 0) throw new ImportInputError('csv_missing_column', 'Use the X Post performance CSV with Post ID, Date and Message columns.')
  const table = records[header]!
  const fields = columns(table.cells)
  if (fields.network < 0 && !fields.metrics.some(({ key }) => key === 'reposts' || key === 'quotes')) {
    throw new ImportInputError('csv_missing_column', 'Include the Reposts or Quotes metric so Stump can identify the X table.')
  }
  if (records.length - header - 1 > maxRows) throw new ImportInputError('too_many_rows', `The CSV holds more than ${maxRows} posts.`)

  const rows: ImportRow[] = [], rejected: RejectedRow[] = []
  const seen = new Set<string>()
  for (const { line, cells } of records.slice(header + 1)) {
    if (cells.every(cell => !cell.trim())) continue
    const get = (index: number) => cells[index]?.trim() ?? ''
    const id = get(fields.id), text = cells[fields.text] ?? '', at = postedAt(get(fields.date))
    const reasons: string[] = []
    if (cells.length !== table.cells.length) reasons.push('The row has a different number of columns than the header.')
    if (fields.network >= 0 && !/^(?:x|twitter|x \(twitter\))$/iu.test(get(fields.network))) reasons.push('This report row is not from X.')
    if (!/^[1-9]\d{0,19}$/u.test(id)) reasons.push('Post ID must be the original numeric X post ID.')
    if (at === null) reasons.push('Date must be a valid publication date.')
    const results: Record<string, number> = {}
    for (const { index, key } of fields.metrics) {
      const value = metric(get(index), key === 'engagement_rate')
      if (value === undefined) continue
      if (Number.isNaN(value)) reasons.push(`${table.cells[index]} must be a number or empty.`)
      else results[key] = value
    }
    if (seen.has(id)) reasons.push(`Duplicate Post ID ${id}. The first valid row was kept.`)
    if (reasons.length) {
      rejected.push({ id: `on line ${line}`, kind: 'post', line, reason: reasons.join(' '), reasons })
      continue
    }
    seen.add(id)
    rows.push({
      kind: 'ledger_entry', sourceId: `hootsuite-x:${id}`, line,
      payload: { network_id: id, posted_at: at, text, results: Object.keys(results).length ? { values: results } : null },
    })
  }
  return { rows, rejected }
}
