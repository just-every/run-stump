import { targetIdentity } from '../../modules/import-kit/src/d1/erasure-index.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { erasedAuthors, foldAuthor } from '../data/tombstones.ts'
import type { CsvTable } from '../lib/imports/csv.ts'
import { HOOTSUITE_HISTORY_KINDS, type HootsuiteFields, type HootsuiteHistoryKind } from '../lib/imports/hootsuite-inbox.ts'

export const hootsuiteHistoryDestination = (kind: string) => `stump-hootsuite-inbox-${kind}`
export const HOOTSUITE_NETWORKS = ['x', 'linkedin', 'facebook', 'instagram', 'mastodon', 'bluesky'] as const
export const historyNamespace = (kind: HootsuiteHistoryKind) => `hootsuite-inbox-${kind}s`

export interface Participant {
  network: string
  handles: string[]
  refs: string[]
}

const columns = ['contact profile id', 'conversation id', 'message id']
const identifiers = ['primary identifier', 'secondary identifier', 'contact primary identifier', 'contact secondary identifier']

/** Profile, conversation and message IDs are distinct, case-sensitive keys across the Inbox reports. */
function participant(header: string[], cells: string[]): Participant {
  const field = (label: string) => cells[header.indexOf(label)]?.trim() ?? ''
  const medium = field('medium').toLowerCase()
  return {
    network: medium === 'twitter' ? 'x' : medium,
    handles: identifiers.map(label => foldAuthor(field(label))).filter(Boolean),
    refs: HOOTSUITE_HISTORY_KINDS.flatMap((kind, i) => {
      const id = field(columns[i]!)
      return id ? [kind + ':' + id] : []
    }),
  }
}

// A message with an explicit participant can share its conversation with other people.
export const membershipRefs = (row: Participant) =>
  row.refs.some(ref => ref.startsWith('contact:')) && row.refs.some(ref => ref.startsWith('message:'))
    ? row.refs.filter(ref => !ref.startsWith('conversation:')) : row.refs

export const historyParticipant = (fields: HootsuiteFields) =>
  participant(fields.map(([name]) => name.toLowerCase()), fields.map(([, value]) => value))

/** Agent results can hold a copy of a history row, including messages without a handle. */
export function matchesHistoryRecord(row: Record<string, unknown>, refs: Set<string>) {
  if (typeof row.id !== 'string' || !Array.isArray(row.fields) ||
    !row.fields.every(field => Array.isArray(field) && typeof field[0] === 'string' && typeof field[1] === 'string')) return false
  return membershipRefs(historyParticipant(row.fields as HootsuiteFields)).some(ref => refs.has(ref))
}

export function csvParticipants(csv: CsvTable) {
  const header = csv.header.map(label => label.toLowerCase())
  return csv.rows.map(row => ({ ...participant(header, row.cells), line: row.line }))
}

export function referenceDigest(ref: string) {
  const colon = ref.indexOf(':'), kind = ref.slice(0, colon)
  return targetIdentity(hootsuiteHistoryDestination(kind), kind, ref.slice(colon + 1))
}

export async function erasedReferences(db: D1Database, refs: Set<string>) {
  const byHash = new Map([...refs].map(ref => [referenceDigest(ref), ref]))
  const erased = new Set<string>()
  for (const chunk of jsonChunks([...byHash.keys()])) {
    const rows = await db.prepare('SELECT identity FROM ik_d1_erased_targets WHERE identity IN (SELECT value FROM json_each(?))')
      .bind(chunk).all<{ identity: string }>()
    for (const row of rows.results) erased.add(byHash.get(row.identity)!)
  }
  return erased
}

export async function containsErasedParticipant(db: D1Database, rows: Participant[]) {
  const fenced = await db.prepare(`SELECT 1 FROM stump_erased_authors UNION ALL
    SELECT 1 FROM ik_d1_erased_targets WHERE destination GLOB 'stump-hootsuite-inbox-*' LIMIT 1`).first()
  if (!fenced) return false
  // Check the raw rows, including duplicates or malformed rows whose bytes the kit would retain.
  if ((await erasedReferences(db, new Set(rows.flatMap(membershipRefs)))).size) return true
  for (const network of HOOTSUITE_NETWORKS) {
    const handles = rows.filter(row => row.network === network).flatMap(row => row.handles)
    if ((await erasedAuthors(db, network, handles)).size) return true
  }
  return false
}
