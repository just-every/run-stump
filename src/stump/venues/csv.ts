import { csvCell } from '../csv.ts'
import type { Venue } from './ui/types.ts'

const COLUMNS = ['id', 'name', 'url', 'kind', 'status', 'priority', 'category'] as const

/** The importer ignores the evidence pointers after the marker so a directory
 * snapshot can never supply posting permission. */
export function venuesCsv(venues: readonly Venue[]): string {
  const lines = [[...COLUMNS, 'reason', 'alternative', 'stump_venue_csv',
    'venue_path', 'venue_revision', 'why_on_file', 'fit_override_count', 'self_promotion_at_export'].join(',')]
  for (const venue of venues) {
    const values = [
      ...COLUMNS.map(column => venue[column]), venue.excluded?.reason, venue.excluded?.alternative, '1',
      `/app/venues/${encodeURIComponent(venue.id)}`, String(venue.revision), venue.why ? 'yes' : 'no',
      String(venue.products.filter(product => product.ranking?.override).length), String(venue.rules.self_promotion?.value ?? 'not recorded'),
    ]
    // The marker lets our importer reverse spreadsheet protection. Double a
    // literal leading apostrophe so it remains distinguishable from protection.
    lines.push(values.map(value => csvCell(value?.startsWith("'") ? `'${value}` : value)).join(','))
  }
  return lines.join('\n') + '\n'
}
