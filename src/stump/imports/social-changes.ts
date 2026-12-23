import { classify, targetKey, type JsonObject } from '../lib/imports/index.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'
import { nativeOf, SHAPES, type BufferKind, type SocialImportTable, type Value } from './social-targets.ts'

export interface RowChange { kind: BufferKind; source_id: string; id: string; name: string | null; time_zone: string | null; conflict: boolean; cause: string | null; reason: string | null; fields: Array<{ field: string; before: unknown; after: unknown }> }
export interface PlanRow { kind: string; sourceId: string; conflict: boolean; reason: string | null }

/** What each kind of row in a Buffer file becomes here; Hootsuite's rows already carry the record's own kind. */
const RECORDS: Record<string, BufferKind> = { channel: 'account', schedule: 'slots', sent: 'ledger_entry', queued: 'item', buffer_draft: 'item', ledger_entry: 'ledger_entry' }
const nameOf = (kind: BufferKind, value: Value): string | null =>
  kind === 'account' ? `${String(value.network)} ${String(value.handle)}` : kind === 'slots' ? String(value.account_id) : typeof value.text === 'string' ? value.text.slice(0, 80) : null

/** Each replaced or conflicting row with its fields before (as Stump holds it now) and after (as the file has it). */
export async function socialRowChanges(db: D1Database, sideTable: SocialImportTable, rows: PlanRow[], mapped: Map<string, Value>): Promise<RowChange[]> {
  const out: RowChange[] = []
  for (const row of rows) {
    if (!Object.hasOwn(RECORDS, row.kind)) continue
    const kind = RECORDS[row.kind]!, s = SHAPES[kind], incoming = mapped.get(`${kind}|${row.sourceId}`)
    const side = await db.prepare(`SELECT i.native_id,i.value_json,(${s.marker})=i.native_marker AS unchanged FROM ${sideTable} i JOIN ${s.table} n ON n.${s.key}=i.native_id WHERE i.target_id=?`)
      .bind(row.sourceId).first<{ native_id: string; value_json: string; unchanged: number }>()
    const imported = side ? JSON.parse(side.value_json) as Value : null
    const current = imported && !side!.unchanged ? { ...imported, ...await nativeNow(db, kind, side!.native_id) } : imported
    let fields: Array<{ field: string; current: unknown; incoming: unknown }> = [], cause: string | null = null
    if (incoming && current) {
      const difference = classify({ targetKind: kind, targetId: row.sourceId, value: incoming as JsonObject },
        { [targetKey(kind, row.sourceId)]: { current: current as JsonObject, imported: imported as JsonObject } })
      fields = difference.fields; cause = difference.cause ?? null
    }
    out.push({ kind, source_id: row.sourceId, id: imported ? nativeOf(kind, imported) : incoming ? nativeOf(kind, incoming) : '', name: nameOf(kind, incoming ?? imported ?? {}),
      time_zone: ((incoming ?? imported)?.time_zone as string | null | undefined) ?? null, conflict: row.conflict, cause, reason: row.reason, fields: fields.map(field => ({ field: field.field, before: field.current, after: field.incoming })) })
  }
  return out
}

/** The fields a person may have changed since the import, as Stump holds them now. */
async function nativeNow(db: D1Database, kind: BufferKind, id: string): Promise<Value> {
  const query = kind === 'account' ? 'SELECT handle,display_name FROM stump_accounts WHERE id=?'
    : kind === 'slots' ? 'SELECT time_zone,slots FROM stump_queue_slots WHERE account_id=?'
      : kind === 'ledger_entry' ? 'SELECT url,network_id,text FROM stump_ledger WHERE id=?'
        : 'SELECT state,text,scheduled_at,account_id FROM stump_items WHERE id=?'
  const row = await db.prepare(query).bind(id).first<Record<string, Json>>()
  if (!row) return {}
  return kind === 'slots' ? { time_zone: row.time_zone!, slots: JSON.parse(String(row.slots)) as Json } : row
}

/** Every record the undone import wrote that the kit retained, because a person edited it since or an edited record needs it. */
export interface Kept { kind: BufferKind; id: string; target_id: string; name: string | null; reason: 'edited' | 'in_use' }

export async function socialKept(db: D1Database, sideTable: SocialImportTable, jobId: string): Promise<Kept[]> {
  const rows = (await db.prepare('SELECT record_json FROM ik_d1_reversal_reports WHERE job_id=? ORDER BY position').bind(jobId).all<{ record_json: string }>()).results
  const kept: Kept[] = []
  for (const record of rows.map(row => JSON.parse(row.record_json) as { disposition: string; reason: string; targetKind?: string; targetId?: string })) {
    if (record.disposition !== 'retained' || typeof record.targetId !== 'string' || !Object.hasOwn(SHAPES, record.targetKind ?? '')) continue
    const kind = record.targetKind as BufferKind
    const side = await db.prepare(`SELECT native_id,value_json FROM ${sideTable} WHERE target_id=?`).bind(record.targetId).first<{ native_id: string; value_json: string }>()
    if (!side) continue
    const still = await db.prepare(`SELECT 1 FROM ${SHAPES[kind].table} WHERE ${SHAPES[kind].key}=?`).bind(side.native_id).first()
    if (!still) continue
    kept.push({ kind, id: side.native_id, target_id: record.targetId, name: nameOf(kind, JSON.parse(side.value_json) as Value), reason: record.reason === 'edited' ? 'edited' : 'in_use' })
  }
  return kept
}

/** Releases every record a finished Undo kept: Stump's own from then on, met by a later import as already in Stump. */
export async function releaseSocialKept(db: D1Database, sideTable: SocialImportTable, kept: Kept[]): Promise<void> {
  if (kept.length) await db.batch(kept.map(item => db.prepare(`DELETE FROM ${sideTable} WHERE target_id=?`).bind(item.target_id)))
}
