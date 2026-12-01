import type { D1Sql, D1TargetAdapter, D1UndoDependency, TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'

export const BRAND24_DESTINATION = 'stump-brand24'
const SIDE = 'stump_brand24_imports'
const NOW = "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)"
export const HISTORY = 'brand24-history'
export const brand24NativeId = (targetId: string) => `b24_${sha256(targetId).slice(0, 32)}`
export const WATCH_ID = brand24NativeId(HISTORY)

const SHAPES = {
  watch: {
    table: 'stump_watches',
    fields: 'name product_ids terms sources alerts blocked_authors muted_until last_error next_poll_at revision created_by created_at updated_at interval_minutes muted lease_until',
  },
  finding: {
    table: 'stump_findings',
    fields: 'watch_id source url url_key title text author points published_at relevance reasons routes backfill mentions state created_at raw source_key dismissed_at dismissed_by',
  },
} as const
type Kind = keyof typeof SHAPES

function shape(kind: string) {
  if (!Object.hasOwn(SHAPES, kind)) throw new Error('IMPORT_TARGET_SCOPE_INVALID')
  const { table, fields } = SHAPES[kind as Kind]
  return { table, snapshot: `json_array(${fields.split(' ').map(column => `n.${column}`).join(',')})` }
}

const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const joined = (kind: string) => `FROM ${SIDE} i JOIN ${shape(kind).table} n ON n.id=i.native_id WHERE i.kind='${kind}'`
const selected = (kind: Kind) => `SELECT i.target_id,i.kit_revision,i.value_json,i.native_snapshot,${shape(kind).snapshot} AS current ${joined(kind)}`
interface Read { target_id: string; kit_revision: string; value_json: string; native_snapshot: string; current: string }
function target(destination: string, kind: Kind, row: Read): TargetRow {
  return {
    destination, targetKind: kind, targetId: row.target_id, value: JSON.parse(row.value_json) as Json,
    revision: row.current === row.native_snapshot ? row.kit_revision : `edited:${row.current}`,
  }
}

function writeFinding(id: string, value: Record<string, Json>): D1Sql {
  return sql(`INSERT INTO stump_findings(id,watch_id,source,url,url_key,title,text,author,published_at,backfill,created_at)
    VALUES(?,?,'brand24',?,?,?,?,?,?,1,${NOW})
    ON CONFLICT(id) DO UPDATE SET url=excluded.url,title=excluded.title,text=excluded.text,author=excluded.author,published_at=excluded.published_at`,
  id, WATCH_ID, value.url, value.url_key, value.title, value.text, value.author, value.published_at)
}

// Native findings can share this watch after an owner configures live sources.
const outsideFindings = `FROM stump_findings WHERE watch_id=? AND id NOT IN (SELECT native_id FROM ${SIDE} WHERE kind='finding')`

export const brand24Targets: D1TargetAdapter = {
  async read(db, destination, kind, id) {
    const row = await db.prepare(`${selected(kind as Kind)} AND i.target_id=?`).bind(id).first<Read>()
    if (row) return target(destination, kind as Kind, row)
    return undefined
  },
  matches(row, _destination, kind, id) {
    const { table, snapshot } = shape(kind)
    if (!row) return sql(`NOT EXISTS(SELECT 1 FROM ${SIDE} WHERE target_id=?) AND NOT EXISTS(SELECT 1 FROM ${table} WHERE id=?)`, id, brand24NativeId(id))
    const exact = `EXISTS(SELECT 1 ${joined(kind)} AND i.target_id=? AND i.value_json=?`
    return row.revision.startsWith('edited:')
      ? sql(`${exact} AND ${snapshot}=? AND ${snapshot}<>i.native_snapshot)`, id, canonicalJson(row.value), row.revision.slice(7))
      : sql(`${exact} AND i.kit_revision=? AND ${snapshot}=i.native_snapshot)`, id, canonicalJson(row.value), row.revision)
  },
  matchesCount(count) {
    return sql(`(SELECT COUNT(*) FROM ${SIDE})=?`, count)
  },
  async list(db, destination) {
    const rows: TargetRow[] = []
    for (const kind of ['watch', 'finding'] as const) {
      const result = await db.prepare(`${selected(kind)} ORDER BY i.target_id`).all<Read>()
      rows.push(...result.results.map(row => target(destination, kind, row)))
    }
    return rows
  },
  write(row) {
    const { table, snapshot } = shape(row.targetKind)
    const id = brand24NativeId(row.targetId), value = row.value as Record<string, Json>
    const native = row.targetKind === 'watch'
      ? sql(`INSERT INTO stump_watches(id,name,created_by,created_at,updated_at) VALUES(?,?,?,${NOW},${NOW})`, id, value.name, value.created_by)
      : writeFinding(id, value)
    return [native, sql(`INSERT INTO ${SIDE}(target_id,kind,native_id,kit_revision,value_json,native_snapshot)
      SELECT ?,?,n.id,?,?,${snapshot} FROM ${table} n WHERE n.id=?
      ON CONFLICT(target_id) DO UPDATE SET kit_revision=excluded.kit_revision,value_json=excluded.value_json,native_snapshot=excluded.native_snapshot`,
    row.targetId, row.targetKind, row.revision, canonicalJson(row.value), id)]
  },
  remove(_destination, kind, id) {
    const { table } = shape(kind)
    return [
      sql(`DELETE FROM ${table} WHERE id=(SELECT native_id FROM ${SIDE} WHERE target_id=? AND kind=?)`, id, kind),
      sql(`DELETE FROM ${SIDE} WHERE target_id=? AND kind=?`, id, kind),
    ]
  },
  async preparePreservedUndo(db, destination, effects) {
    const rows = await this.list(db, destination)
    const byTarget = new Map(rows.map(row => [row.targetId, row]))
    const watch = effects.find(effect => effect.expected.targetKind === 'watch')
    const dependencies: D1UndoDependency[] = []
    const guards = [this.matchesCount!(rows.length, destination)]
    if (watch) {
      const outside = await db.prepare(`SELECT id ${outsideFindings} ORDER BY id LIMIT 1`).bind(WATCH_ID).first<{ id: string }>()
      guards.push(sql(`(EXISTS(SELECT 1 ${outsideFindings}))=?`, WATCH_ID, outside ? 1 : 0))
      if (outside) dependencies.push({ requiredEffectId: watch.provenance.id, cause: { table: 'stump_findings', recordId: outside.id }, evidence: { watch: WATCH_ID } })
      for (const effect of effects) {
        if (effect.expected.targetKind !== 'finding') continue
        dependencies.push({ requiredEffectId: watch.provenance.id, dependentEffectId: effect.provenance.id,
          cause: { table: 'stump_findings', recordId: brand24NativeId(effect.expected.targetId) }, evidence: { watch: WATCH_ID } })
      }
    }
    return {
      observations: effects.map(({ expected, provenance }) => ({
        effectId: provenance.id, current: byTarget.get(expected.targetId) ?? null,
        entity: { table: shape(expected.targetKind).table, recordId: brand24NativeId(expected.targetId) },
      })),
      dependencies, guards,
    }
  },
}

interface Kept { kind: Kind; targetId: string; id: string; name: string | null; reason: 'edited' | 'in_use' }
export async function brand24Kept(db: D1Database, jobId: string): Promise<Kept[]> {
  const { results } = await db.prepare(`SELECT record_json FROM ik_d1_reversal_reports WHERE job_id=? ORDER BY position`).bind(jobId).all<{ record_json: string }>()
  const kept: Kept[] = []
  for (const { record_json } of results) {
    const { disposition, reason, targetKind, targetId } = JSON.parse(record_json) as {
      disposition: string; reason: string; targetKind: Kind; targetId: string
    }
    if (disposition !== 'retained' || !Object.hasOwn(SHAPES, targetKind)) continue
    kept.push({ kind: targetKind, targetId, id: brand24NativeId(targetId), name: targetKind === 'watch' ? 'Brand24 history' : null,
      reason: reason === 'edited' ? 'edited' : 'in_use' })
  }
  return kept
}

export async function releaseBrand24Kept(db: D1Database, kept: Kept[]) {
  if (kept.length) await db.batch(kept.map(row => db.prepare(`DELETE FROM ${SIDE} WHERE target_id=? AND kind=?`).bind(row.targetId, row.kind)))
}
