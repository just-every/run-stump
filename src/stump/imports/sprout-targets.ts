import type { D1Database, D1TargetAdapter, TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { canonicalJson } from '../../modules/import-kit/src/provenance/identity.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'
import type { SproutPost } from '../lib/imports/sprout.ts'
import { importedEntrySql, removeImportedEntrySql } from '../ledger/imported.ts'
import { guardXPost, reportEntry, reportMarker, revealXReport, sproutMarker, writeXReport } from './x-reports.ts'

export const SPROUT_DESTINATION = 'stump-sprout-social'
export const SPROUT_KIND = 'ledger_entry'
export const SPROUT_SOURCE = 'sprout-social'
export const sproutBy = (post: SproutPost) => [post.author, post.profile, 'Sprout Social'].filter(Boolean).join(' · ')

const sql = (statement: string, ...params: unknown[]) => ({ sql: statement, params })
const join = `FROM stump_sprout_imports i JOIN stump_ledger n ON n.id=${reportEntry('i.entry_id')}`
const managed = 'i.released=0'
const marker = reportMarker('i.entry_id', sproutMarker)
const currentRevision = `CASE WHEN (${marker})=i.native_marker THEN i.kit_revision ELSE 'edited:'||(${marker}) END`
const select = `SELECT i.entry_id,i.value_json,i.kit_revision,i.native_marker,${marker} AS current ${join} WHERE ${managed}`
interface Row { entry_id: string; value_json: string; kit_revision: string; native_marker: string; current: string }

function scope(destination: string, kind = SPROUT_KIND) {
  if (destination !== SPROUT_DESTINATION || kind !== SPROUT_KIND) throw new Error('IMPORT_TARGET_SCOPE_INVALID')
}

function target(row: Row): TargetRow {
  return { destination: SPROUT_DESTINATION, targetKind: SPROUT_KIND, targetId: row.entry_id, value: JSON.parse(row.value_json) as Json,
    revision: row.current === row.native_marker ? row.kit_revision : `edited:${row.current}` }
}

export const sproutTargets: D1TargetAdapter = {
  async read(db, destination, kind, id) {
    scope(destination, kind)
    const row = await db.prepare(`${select} AND i.entry_id=?`).bind(id).first<Row>()
    if (row) return target(row)
    if (await db.prepare('SELECT 1 FROM stump_ledger WHERE id=?').bind(id).first()) throw new Error('IMPORT_TARGET_COLLISION')
    return undefined
  },
  matches(row, destination, kind, id) {
    scope(destination, kind)
    if (!row) return sql('NOT EXISTS(SELECT 1 FROM stump_sprout_imports WHERE entry_id=?) AND NOT EXISTS(SELECT 1 FROM stump_ledger WHERE id=?)', id, id)
    const match = `${join} WHERE ${managed} AND i.entry_id=? AND i.value_json=?`
    const value = canonicalJson(row.value)
    return row.revision.startsWith('edited:')
      ? sql(`EXISTS(SELECT 1 ${match} AND (${marker})=? AND (${marker})<>i.native_marker)`, id, value, row.revision.slice(7))
      : sql(`EXISTS(SELECT 1 ${match} AND i.kit_revision=? AND (${marker})=i.native_marker)`, id, value, row.revision)
  },
  matchesCount(count, destination) {
    scope(destination)
    return sql(`(SELECT COUNT(*) ${join} WHERE ${managed})=?`, count)
  },
  matchesMany(rows, destination) {
    scope(destination)
    const snapshots = rows.map(row => {
      scope(row.destination, row.targetKind)
      return [row.targetId, canonicalJson(row.value), row.revision]
    })
    return [
      this.matchesCount!(rows.length, destination),
      ...jsonChunks(snapshots).map(chunk => sql(`NOT EXISTS(SELECT 1 FROM json_each(?) r
        WHERE NOT EXISTS(SELECT 1 ${join} WHERE ${managed} AND i.entry_id=json_extract(r.value,'$[0]')
          AND i.value_json=json_extract(r.value,'$[1]') AND (${currentRevision})=json_extract(r.value,'$[2]')))`, chunk)),
    ]
  },
  write(row) {
    scope(row.destination, row.targetKind)
    const post = row.value as unknown as SproutPost & { x_peer?: string }
    if (post.x_peer) return writeXReport(SPROUT_SOURCE, row, row.targetId, post.x_peer, post.network_id)
    const results = Object.keys(post.metrics).length ? { source: SPROUT_SOURCE, values: post.metrics, read_at: null,
      ...(post.from_earlier_report ? { from_earlier_report: post.from_earlier_report } : {}) } : null
    return [
      ...post.network === 'x' ? [guardXPost(post.network_id, row.targetId)] : [],
      ...importedEntrySql(row.targetId, { ...post, account_id: null, by: sproutBy(post), results, confirmation: null }, Date.now()),
      sql(`INSERT INTO stump_sprout_imports(entry_id,kit_revision,value_json,native_marker)
        SELECT n.id,?,?,${sproutMarker} FROM stump_ledger n WHERE n.id=?
        ON CONFLICT(entry_id) DO UPDATE SET kit_revision=excluded.kit_revision,value_json=excluded.value_json,native_marker=excluded.native_marker`,
      row.revision, canonicalJson(row.value), row.targetId),
    ]
  },
  remove(destination, kind, id) {
    scope(destination, kind)
    const held = sql('EXISTS(SELECT 1 FROM stump_sprout_imports WHERE entry_id=? AND released=0)', id)
    return [...removeImportedEntrySql(id, held), ...revealXReport('hootsuite', id),
      sql('DELETE FROM stump_sprout_imports WHERE entry_id=? AND released=0', id)]
  },
  async list(db, destination) {
    scope(destination)
    return (await db.prepare(`${select} ORDER BY i.entry_id`).all<Row>()).results.map(target)
  },
  async preparePreservedUndo(db, destination, effects) {
    const rows = await this.list(db, destination)
    const byId = new Map(rows.map(row => [row.targetId, row]))
    return {
      observations: effects.map(({ provenance, expected }) => ({
        effectId: provenance.id, current: byId.get(expected.targetId) ?? null,
        entity: { table: 'stump_ledger', recordId: expected.targetId },
      })),
      nativeRows: rows,
      dependencies: [],
      guards: [this.matchesCount!(rows.length, destination)],
    }
  },
}

export async function sproutKept(db: D1Database, jobId: string) {
  const { results } = await db.prepare(`SELECT i.entry_id, n.text, i.kit_revision
    FROM ik_d1_reversal_reports r
    JOIN stump_sprout_imports i ON i.entry_id=json_extract(r.record_json,'$.targetId')
    JOIN stump_ledger n ON n.id=i.entry_id
    WHERE r.job_id=? AND json_extract(r.record_json,'$.disposition')='retained'
    ORDER BY r.position`).bind(jobId).all<{ entry_id: string; text: string | null; kit_revision: string }>()
  return results.map(row => ({ kind: SPROUT_KIND, id: row.entry_id, name: row.text?.slice(0, 80) || row.entry_id, reason: 'edited', revision: row.kit_revision }))
}

export async function releaseSproutKept(db: D1Database, kept: Awaited<ReturnType<typeof sproutKept>>) {
  if (!kept.length) return
  await db.batch(kept.map(row => db.prepare('UPDATE stump_sprout_imports SET released=1 WHERE entry_id=? AND kit_revision=?').bind(row.id, row.revision)))
}
