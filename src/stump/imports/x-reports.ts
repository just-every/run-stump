import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { guard } from '../../modules/import-kit/src/d1/guards.ts'
import type { TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { importedEntryFrom } from '../ledger/imported.ts'
import { EXISTING_X, guardRepair, samePost, type XResolution } from './x-recovery.ts'

export const hootsuiteId = (targetId: string) => `hts_${sha256(targetId).slice(0, 24)}`
export const sproutId = (network: string, id: string) => `sprout_${sha256(canonicalJson([network, id])).slice(0, 32)}`

type Report = 'hootsuite' | 'sprout-social'
/** One report's figures. The named ones were in an earlier file and are missing from the latest. */
export interface Figures { values: Record<string, number>; from_earlier_report?: string[] }

/** A later file replaces the figures it holds, zeros and lower numbers included.
 * One it leaves blank or has no column for stays as saved and is named, since a
 * kept rate can sit beside newer counts. A file that changes no figure adds no
 * names: reviewing the applied file again must stay unchanged, also where an
 * older version merged Sprout's figures without naming them. */
export function laterFigures(saved: Figures | null | undefined, report: Record<string, number>): Figures | null {
  const values = { ...saved?.values, ...report }
  if (!Object.keys(values).length) return null
  const kept = Object.keys(saved?.values ?? {}).filter(name => !Object.hasOwn(report, name)).sort()
  const same = canonicalJson(values) === canonicalJson(saved?.values ?? {})
  return kept.length && !(same && !saved?.from_earlier_report) ? { values, from_earlier_report: kept } : { values }
}

export interface XMatch { id: string; shared: boolean }

export function existingPost(source_id: string, networkId: string, match: XMatch) {
  return { kind: 'entry' as const, source_id, id: match.id, name: `X post ${networkId}`, shared: match.shared,
    reason: match.shared ? 'This X post is already in the ledger. If Undo removes the first entry, this report supplies its own details and results.'
      : EXISTING_X }
}

// A correction may add just a note. Keep the same marker as other Sprout posts.
export const sproutMarker = `n.updated_at||':'||n.state||':'||(n.legal_hold IS NOT NULL)||':'||
  EXISTS(SELECT 1 FROM stump_ledger_versions v WHERE v.entry_id=n.id)`
const reports = {
  hootsuite: { table: 'stump_hootsuite_imports', key: 'native_id', marker: "n.updated_at||''", metrics: '$.results.values', earlier: '$.results.from_earlier_report', by: "'Hootsuite'" },
  'sprout-social': { table: 'stump_sprout_imports', key: 'entry_id', marker: sproutMarker, metrics: '$.metrics', earlier: '$.from_earlier_report',
    by: "concat_ws(' · ',i.value_json->>'$.author',i.value_json->>'$.profile','Sprout Social')" },
}

/** Match only on X's own ID. An entry edited to point elsewhere, released by
 * Undo or from any other source stays outside the paired reports. */
export async function findXPosts(db: D1Database, other: Report, ids: string[], found: Map<string, XMatch>) {
  const { table, key } = reports[other]
  for (const chunk of jsonChunks(ids)) {
    const { results } = await db.prepare(`SELECT n.id,n.network_id,i.${key} IS NOT NULL AS shared FROM stump_ledger n
      LEFT JOIN ${table} i ON i.${key}=n.id AND i.value_json->>'$.network_id'=n.network_id${other === 'sprout-social' ? ' AND i.released=0' : ''}
      WHERE n.network='x' AND n.network_id IN (SELECT value FROM json_each(?)) ORDER BY n.id`)
      .bind(chunk).all<{ id: string; network_id: string; shared: number }>()
    for (const row of results) found.set(row.network_id, { id: row.id, shared: !!row.shared })
  }
}

// Each report keeps its own reviewed value and revision. Only one has a Ledger
// row. A shared marker points to the other report's entry, never to its metrics.
export const reportEntry = (own: string) =>
  `CASE WHEN i.native_marker='shared' THEN i.value_json->>'$.x_peer' ELSE ${own} END`
export const reportMarker = (own: string, marker: string) =>
  `CASE WHEN n.id<>${own} THEN 'shared' ELSE ${marker} END`

const sql = (statement: string, ...params: unknown[]) => ({ sql: statement, params })

// A post can appear or be corrected between review and write. Older reviewed
// values have no peer, so they can only write their own unique entry.
export function guardXPost(networkId: string, id: string, peer = id) {
  return guard(sql(`(SELECT COUNT(*)<=1 AND COUNT(*)=COUNT(CASE WHEN id IN (?,?) THEN 1 END)
    FROM stump_ledger WHERE network='x' AND network_id=?)
    AND NOT EXISTS(SELECT 1 FROM stump_ledger WHERE id IN (?,?) AND (network<>'x' OR network_id IS NOT ?))`,
  id, peer, networkId, id, peer, networkId))
}

/** Read just the selected report's own evidence in the same batch as its marker.
 * The patch leaves from_earlier_report out where the report has none. */
function record(source: Report, where: string, params: string[], replace: boolean) {
  const { table, key, metrics, earlier, by, marker } = reports[source]
  const now = Date.now()
  return [
    ...replace ? [] : [guard(sql(`NOT EXISTS(SELECT 1 FROM ${table} i JOIN stump_ledger n
      ON n.network='x' AND n.network_id=i.value_json->>'$.network_id' WHERE ${where})`, ...params))],
    importedEntryFrom(sql(`SELECT i.${key},i.value_json->>'$.url','x',i.value_json->>'$.network_id',NULL,${by},
        i.value_json->>'$.text',NULL,i.value_json->>'$.posted_at',
        CASE WHEN i.value_json->'${metrics}'<>'{}' THEN
          json_patch(json_object('source',?,'values',i.value_json->'${metrics}','read_at',NULL),json_object('from_earlier_report',i.value_json->'${earlier}')) END,
        NULL,?,?,'published','posted' FROM ${table} i WHERE ${where}`, source, now, now, ...params), replace),
    sql(`UPDATE ${table} AS i SET native_marker=(SELECT ${marker} FROM stump_ledger n WHERE n.id=i.${key}) WHERE ${where}`, ...params),
  ]
}

/** Resolve the first applied report in the same transaction as the native write. */
export function writeXReport(source: Report, row: TargetRow, id: string, peer: string, networkId: string) {
  const { table, key } = reports[source]
  const hootsuite = source === 'hootsuite'
  const resolution = (row.value as { x_resolution?: XResolution }).x_resolution
  return [
    guardXPost(networkId, id, peer),
    ...resolution ? [guardRepair(source, resolution, row.targetId, networkId, peer)] : [],
    sql(`INSERT INTO ${table}(${hootsuite ? 'target_id,kind,' : ''}${key},kit_revision,value_json,native_marker)
      VALUES(${hootsuite ? "?, 'ledger_entry'," : ''}?,?,?,CASE WHEN
        ${samePost('?', '?')}
        AND NOT EXISTS(SELECT 1 FROM stump_ledger WHERE id=?) THEN 'shared' ELSE '' END)
      ON CONFLICT(${key}) DO UPDATE SET kit_revision=excluded.kit_revision,value_json=excluded.value_json,native_marker=excluded.native_marker`,
    ...(hootsuite ? [row.targetId] : []), id, row.revision, canonicalJson(row.value), peer, networkId, id),
    ...record(source, `i.${key}=? AND i.native_marker=''`, [id], true),
  ]
}

/** Use the other report's indexed ID before deleting the withdrawn side row.
 * Only a live, applied, shared record can take over. No file or plan is replayed. */
export function revealXReport(source: Report, withdrawnTarget: string) {
  const shared = "i.native_marker='shared' AND i.value_json->>'$.x_peer'=?"
  if (source === 'sprout-social') {
    const post = withdrawnTarget.slice('hootsuite-x:'.length)
    return record(source, `i.entry_id=? AND i.released=0 AND ${shared}`, [sproutId('x', post), hootsuiteId(withdrawnTarget)], false)
  }
  return record(source, `i.target_id=(SELECT 'hootsuite-x:'||(value_json->>'$.network_id') FROM stump_sprout_imports
    WHERE entry_id=? AND released=0 AND value_json->>'$.network'='x') AND ${shared}`, [withdrawnTarget, withdrawnTarget], false)
}

/** Reconciliation counts visible posts. A verified second source has evidence
 * but supplies no second post. A mismatch is always left as the kit found it. */
export async function reconcilePosts(db: D1Database, source: string, report: Record<string, unknown>) {
  if (source !== 'hootsuite' && source !== 'sprout-social') return report
  const { table } = reports[source]
  const { results } = await db.prepare(`SELECT ${source === 'hootsuite' ? 'target_id' : 'entry_id'} AS id,
    ${samePost("i.value_json->>'$.x_peer'", "i.value_json->>'$.network_id'")} AS matched
    FROM ${table} i WHERE native_marker='shared'${source === 'sprout-social' ? ' AND released=0' : ''}`).all<{ id: string; matched: number }>()
  const shared = new Map(results.map(row => [row.id, row.matched]))
  const counts = report.counts as { present: number; explained: number; shared?: number; nativeTargets: number; byKind: Record<string, number> }
  for (const row of report.sourceIds as { sourceId: string; status: string; reason?: string; shared?: boolean }[]) {
    if (row.status === 'mismatched' || !shared.has(row.sourceId)) continue
    counts.nativeTargets--
    counts.byKind.ledger_entry--
    if (!shared.get(row.sourceId)) {
      // A local correction changed the X ID. The saved evidence can still
      // be undone, but it no longer accounts for the visible post.
      report.ok = false
      if (row.status === 'present') counts.present--
      else counts.explained--
      row.status = 'mismatched'
      row.reason = 'The X post ID changed in Ledger.'
      continue
    }
    row.shared = true
    counts.shared = (counts.shared ?? 0) + 1
    if (row.status === 'present') {
      row.status = 'explained'
      row.reason = 'This X post is already in the ledger. The first entry stays visible. This report keeps its own figures separately.'
      counts.present--
      counts.explained++
    }
  }
  return report
}
