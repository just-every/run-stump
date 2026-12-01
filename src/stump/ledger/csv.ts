import { toEntry, type LedgerRow } from './entry.ts'
import { csvCell } from '../data/csv.ts'

// Each id that points at a venue, account or product sits beside its name, so a spreadsheet joining signups reads "Indie Hackers", not an id.
const COLUMNS = ['id', 'url', 'network', 'network_id', 'venue_id', 'venue_name', 'account_id', 'account_handle', 'person_id', 'agent_id', 'agent_name', 'by', 'text', 'disclosure_line', 'claims',
  'product_id', 'product_name', 'campaign', 'utm_content', 'route', 'state', 'confirmation', 'revision', 'posted_at', 'charge_usd', 'approved_by', 'hold', 'removal', 'legal_hold', 'versions'] as const

/** The rows as CSV: one header line, then one line per entry with every field of the record. */
export function toCsv(rows: LedgerRow[], versions: (row: LedgerRow) => number): string {
  const lines = [COLUMNS.join(',')]
  for (const row of rows) {
    const entry = toEntry(row, [])
    const values: Record<typeof COLUMNS[number], unknown> = {
      ...entry, account_handle: row.account_handle, product_name: row.product_name, agent_id: entry.agent && (entry.agent as { id?: string }).id, agent_name: entry.agent && (entry.agent as { name?: string }).name, versions: versions(row),
    }
    lines.push(COLUMNS.map(column => csvCell(values[column])).join(','))
  }
  return `${lines.join('\n')}\n`
}
