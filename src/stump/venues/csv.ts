import { csvCell } from '../csv.ts'
import type { Venue } from './ui/types.ts'

const COLUMNS = ['id', 'name', 'url', 'kind', 'status', 'priority', 'category'] as const

/** A summary of the current view, in the format the reviewed venue importer reads. */
export function venuesCsv(venues: readonly Venue[]): string {
  const lines = [[...COLUMNS, 'reason', 'alternative', 'stump_venue_csv'].join(',')]
  for (const venue of venues) {
    const values = [
      ...COLUMNS.map(column => venue[column]), venue.excluded?.reason, venue.excluded?.alternative, '1',
    ]
    // The marker lets our importer reverse spreadsheet protection. Double a
    // literal leading apostrophe so it remains distinguishable from protection.
    lines.push(values.map(value => csvCell(value?.startsWith("'") ? `'${value}` : value)).join(','))
  }
  return lines.join('\n') + '\n'
}
