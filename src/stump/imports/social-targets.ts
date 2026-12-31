// Native targets for social imports. A side row per
// target keeps the exact value the import wrote and the native marker right
// after, so any later edit in Stump reads as an edit: a rerun names it, and
// Undo keeps it and every record it depends on. For an item the marker is what
// a person changes (its text revision, time and account) and whether it has
// begun posting or a reviewer has signed or commented on it; the import's own
// release from paused to scheduled, the draft check and a hold are not edits, so
// Undo removes a released post that has not gone out.
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import type { D1Database, D1Sql, D1TargetAdapter, D1UndoDependency, TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'
import { importedEntrySql, removeImportedEntrySql } from '../ledger/imported.ts'
import { PICTURE_ID } from '../drafting/imported-pictures.ts'
import { IMPORT_HOLD_SQL } from '../items/state.ts'
import type { Figures } from './figures.ts'
import { guardXPost, hootsuiteId, reportEntry, reportMarker, revealXReport, writeXReport } from './x-reports.ts'

export type BufferKind = 'account' | 'slots' | 'ledger_entry' | 'item'
export type Value = Record<string, Json>
const sql = (text: string, ...params: unknown[]): D1Sql => ({ sql: text, params })
const NOW = "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)"
export type SocialImportTable = 'stump_buffer_imports' | 'stump_hootsuite_imports'
export const BUFFER_IMPORT_TABLE = 'stump_buffer_imports'
export const HOOTSUITE_IMPORT_TABLE = 'stump_hootsuite_imports'

/** A target's native id: stable for the same target, so a rerun and Undo find it. */
export const bufferId = (targetId: string) => `buf_${sha256(targetId).slice(0, 24)}`
export const postsId = (targetId: string) => `pst_${sha256(targetId).slice(0, 24)}`
/** Buffer's records and a posts file's share one side table; the start of each target id tells whose it is, and no import reads the other's. */
export const BUFFER_TARGETS = 'buffer-', POSTS_TARGETS = 'posts-'
type SocialSource = 'buffer' | 'hootsuite' | 'posts'
const ours = (scope: string, column = 'target_id') => scope ? `substr(${column},1,${scope.length})='${scope}'` : '1'
/** The page where an account waiting for its owner is connected. */
export const reconnectPath = (accountId: string) => `/app/settings/accounts?reconnect=${encodeURIComponent(accountId)}`

interface Shape { table: string; key: string; marker: string }
export const SHAPES: Record<BufferKind, Shape> = {
  account: { table: 'stump_accounts', key: 'id', marker: "n.revision||''" },
  slots: { table: 'stump_queue_slots', key: 'account_id', marker: "n.updated_at||''" },
  ledger_entry: { table: 'stump_ledger', key: 'id', marker: "n.updated_at||''" },
  item: {
    table: 'stump_items', key: 'id',
    marker: `n.revision||':'||COALESCE(n.scheduled_at,'')||':'||COALESCE(n.account_id,'')||':'||CASE WHEN n.state IN ('posting','posted','partly_posted','failed','uncertain')
      OR EXISTS(SELECT 1 FROM stump_item_history h WHERE h.item_id=n.id AND h.to_state='posting') THEN 'posting'
      WHEN EXISTS(SELECT 1 FROM stump_item_signoff s WHERE s.item_id=n.id AND (s.next_step>1 OR s.signed_by<>'[]' OR s.comment IS NOT NULL))
      OR EXISTS(SELECT 1 FROM stump_draft_review_links l JOIN stump_draft_review_events e ON e.link_id=l.id WHERE l.item_id=n.id AND e.kind='outside_comment') THEN 'reviewed' ELSE '' END`,
  },
}
const shape = (kind: string) => { if (!Object.hasOwn(SHAPES, kind)) throw new Error('IMPORT_TARGET_SCOPE_INVALID'); return SHAPES[kind as BufferKind] }
/** The native record a target names: the id its value carries. */
export const nativeOf = (kind: BufferKind, value: Value) => String(kind === 'slots' ? value.account_id : value.id)

export function nativeRow(side: SocialImportTable, kind: BufferKind) {
  const { table, key, marker } = SHAPES[kind], report = side === HOOTSUITE_IMPORT_TABLE
  return { marker: report ? reportMarker('i.native_id', marker) : marker,
    join: `FROM ${side} i JOIN ${table} n ON n.${key}=${report ? reportEntry('i.native_id') : 'i.native_id'}` }
}
const selectRows = (side: SocialImportTable, kind: BufferKind, where: string) => {
  const { marker, join } = nativeRow(side, kind)
  return `SELECT i.target_id,i.kit_revision,i.value_json,${marker} AS current,i.native_marker AS written ${join} WHERE i.kind='${kind}' ${where}`
}
interface Read { target_id: string; kit_revision: string; value_json: string; current: string; written: string }
/** Unchanged rows carry the kit's applied revision; an edited one carries its native marker, so it never matches the applied snapshot. */
const toRow = (destination: string, kind: BufferKind, row: Read): TargetRow => ({
  destination, targetKind: kind, targetId: row.target_id, value: JSON.parse(row.value_json) as Json,
  revision: row.current === row.written ? row.kit_revision : `edited:${row.current}`,
})

function writeAccount(value: Value): D1Sql[] {
  // A Mastodon account keeps the server it is on, so its owner's reconnect link knows where to sign in.
  return [sql(`INSERT INTO stump_accounts(id,network,handle,display_name,instance,owner_kind,owner_person_id,connected_by,connected_at,state,reconnect_url,created_at,updated_at)
    VALUES(?,?,?,?,?,'company',NULL,NULL,NULL,'expired',?,${NOW},${NOW})
    ON CONFLICT(id) DO UPDATE SET network=excluded.network,handle=excluded.handle,display_name=excluded.display_name,instance=COALESCE(excluded.instance,stump_accounts.instance),revision=stump_accounts.revision+1,updated_at=excluded.updated_at`,
  value.id, value.network, value.handle, value.display_name, value.instance ?? null, reconnectPath(String(value.id)))]
}
function writeSlots(value: Value): D1Sql[] {
  return [sql(`INSERT INTO stump_queue_slots(account_id,time_zone,slots,updated_by,updated_at) VALUES(?,?,?,?,${NOW})
    ON CONFLICT(account_id) DO UPDATE SET time_zone=excluded.time_zone,slots=excluded.slots,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
  value.account_id, value.time_zone, JSON.stringify(value.slots), value.created_by)]
}
function writeEntry(value: Value, source: SocialSource): D1Sql[] {
  const results = value.results as (Figures & { read_at?: number }) | null
  return importedEntrySql(String(value.id), {
    network: String(value.network), account_id: value.account_id as string | null, url: value.url as string | null, network_id: value.network_id as string | null, text: String(value.text),
    posted_at: Number(value.posted_at), by: typeof value.by === 'string' ? value.by : source === 'buffer' ? 'Buffer' : 'Hootsuite',
    // The network itself never confirmed an entry a posts file lists.
    confirmation: source === 'buffer' && value.confirmation !== null ? 'network' : null, campaign: (value.campaign as string | undefined) ?? null,
    // A posts file names the tool it was written from, and every record keeps that name.
    results: results ? { source: source === 'posts' ? String(value.from) : source, values: results.values, read_at: results.read_at ?? null, ...(results.from_earlier_report ? { from_earlier_report: results.from_earlier_report } : {}) } : null,
  }, Date.now()).map(statement => sql(statement.sql, ...statement.params))
}
function writeItem(value: Value, source: SocialSource): D1Sql[] {
  const id = value.id, tool = source === 'posts' ? String((value.source_post as Value).from) : 'Buffer'
  const media = value.media as { photo?: string } | null
  // Buffer gives links to its copies of the pictures; pictures.ts puts the pictures themselves on the post.
  const pictures = value.pictures ?? (media?.photo ? [{ url: media.photo, type: null, alt: null }] : null)
  const options = { ...(source === 'posts' ? { imported_from: 'posts', source_post: value.source_post } : { imported_from: 'buffer', buffer_update_id: value.update_id }), ...(media ? { media } : {}), ...(pictures ? { pictures } : {}), ...(value.link ? { link: value.link } : {}), ...(value.content_warning ? { content_warning: value.content_warning } : {}), ...(value.buffer ? { buffer: value.buffer } : {}) }
  const parts = value.parts ? JSON.stringify(value.parts) : null, text = parts ? null : value.text
  const hold = value.state === 'paused'
    ? { owner_id: value.person_id, reason: `Imported from ${tool}. Clear it from ${tool}'s queue, then release it here so it never posts twice.`, next_attempt_at: null, kind: 'import' }
    : null
  return [
    // Each imported item waits for the draft check before anything schedules it (blocking until checked).
    // Whoever released a post or marked it ready did so for its old words, so one a later file changes waits for them again.
    // A removal recorded for a draft covered the old words too: it goes, and any other hold stays.
    sql(`INSERT INTO stump_items(id,format,network,account_id,person_id,state,text,parts,campaign,flags,options,hold,scheduled_at,time_zone,queued,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${NOW},${NOW})
      ON CONFLICT(id) DO UPDATE SET format=excluded.format,network=excluded.network,account_id=excluded.account_id,text=excluded.text,parts=excluded.parts,campaign=excluded.campaign,flags=excluded.flags,options=excluded.options,
        state=CASE WHEN stump_items.state IN ('scheduled','ready') THEN excluded.state ELSE stump_items.state END,
        hold=CASE WHEN stump_items.state IN ('paused','scheduled','ready') THEN excluded.hold WHEN ${IMPORT_HOLD_SQL} THEN NULL ELSE json_remove(stump_items.hold,'$.clearance') END,scheduled_by=NULL,approved_by=NULL,scheduled_at=excluded.scheduled_at,
        time_zone=excluded.time_zone,queued=excluded.queued,revision=stump_items.revision+1,updated_at=excluded.updated_at`,
    id, parts ? 'thread' : 'post', value.network, value.account_id, value.person_id, value.state, text, parts, value.campaign ?? null,
    JSON.stringify([{ code: 'not_checked', blocking: true, reason: 'Imported; the draft check runs once the import is applied.' }]),
    JSON.stringify(options), hold ? JSON.stringify(hold) : null, value.scheduled_at, value.time_zone, value.queued ? 1 : 0, value.person_id),
    sql(`INSERT INTO stump_item_revisions(item_id,revision,text,parts,saved_by,at) SELECT id,revision,text,parts,?,${NOW} FROM stump_items WHERE id=? ON CONFLICT(item_id,revision) DO UPDATE SET text=excluded.text,parts=excluded.parts`, value.person_id, id),
    // A post Buffer changed brings its pictures again; the ones a person attached stay.
    sql(`DELETE FROM stump_media WHERE item_id=? AND substr(id,1,${PICTURE_ID.length})='${PICTURE_ID}'`, id),
    sql(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,reason,at) VALUES(lower(hex(randomblob(16))),?,NULL,?,?,?,${NOW})`, id, value.state, value.person_id, `imported from ${tool}`),
  ]
}

const sideWrite = (side: SocialImportTable, kind: BufferKind, row: TargetRow, value: Value): D1Sql => {
  const { table, key, marker } = SHAPES[kind], native = nativeOf(kind, value)
  return sql(`INSERT INTO ${side}(target_id,kind,native_id,kit_revision,value_json,native_marker) SELECT ?,?,?,?,?,${marker} FROM ${table} n WHERE n.${key}=?
    ON CONFLICT(target_id) DO UPDATE SET kit_revision=excluded.kit_revision,value_json=excluded.value_json,native_marker=excluded.native_marker`,
  row.targetId, kind, native, row.revision, canonicalJson(row.value), native)
}

/** Native rows outside this import that use an imported account: Undo keeps the account they need. */
const outsideQueries = (side: SocialImportTable, scope: string) => [
  ['stump_items', `SELECT id FROM stump_items WHERE account_id=? AND id NOT IN (SELECT native_id FROM ${side} WHERE kind='item' AND ${ours(scope)})`],
  ['stump_ledger', `SELECT id FROM stump_ledger WHERE account_id=? AND id NOT IN (SELECT native_id FROM ${side} WHERE kind='ledger_entry' AND ${ours(scope)})`],
  ['stump_queue_slots', `SELECT account_id AS id FROM stump_queue_slots WHERE account_id=? AND account_id NOT IN (SELECT native_id FROM ${side} WHERE kind='slots' AND ${ours(scope)})`],
  ['stump_pause', 'SELECT scope_key AS id FROM stump_pause WHERE account_id=?'],
] as const
async function outsideUse(db: D1Database, side: SocialImportTable, scope: string, id: string): Promise<{ table: string; recordId: string; count: number } | null> {
  for (const [table, query] of outsideQueries(side, scope)) {
    const rows = (await db.prepare(query).bind(id).all<{ id: string }>()).results
    if (rows.length) return { table, recordId: rows[0]!.id, count: rows.length }
  }
  return null
}
// Plain placeholders only: the kit joins guard fragments into one statement, so numbered ones would bind the wrong values.
const outsideCount = (side: SocialImportTable, scope: string, id: string): D1Sql => sql(outsideQueries(side, scope).map(([, query]) => `(SELECT COUNT(*) FROM (${query}))`).join('+'), id, id, id, id)

function socialTargets(
  side: SocialImportTable, source: SocialSource, scope: string, kinds: readonly BufferKind[], nativeId: (targetId: string) => string,
): D1TargetAdapter {
  function targetShape(kind: string) {
    if (!kinds.some(allowed => allowed === kind)) throw new Error('IMPORT_TARGET_SCOPE_INVALID')
    return shape(kind)
  }
  return {
    async read(db, destination, kind, id) {
      const { table, key } = targetShape(kind)
      const found = await db.prepare(selectRows(side, kind as BufferKind, 'AND i.target_id=?')).bind(id).first<Read>()
      if (found) return toRow(destination, kind as BufferKind, found)
      if (await db.prepare(`SELECT 1 FROM ${side} WHERE target_id=?`).bind(id).first()) throw new Error('IMPORT_TARGET_COLLISION')
      // A native record in the import's place is never treated as absent (it is refused, not overwritten).
      const native = kind === 'slots' ? nativeId(`buffer-channel:${id.slice('buffer-schedule:'.length)}`) : nativeId(id)
      if (await db.prepare(`SELECT 1 FROM ${table} WHERE ${key}=?`).bind(native).first()) throw new Error('IMPORT_TARGET_COLLISION')
      return undefined
    },
    matches(row, _destination, kind, id) {
      const { table, key } = targetShape(kind)
      if (!row) return kind === 'slots'
        ? sql(`NOT EXISTS(SELECT 1 FROM ${side} WHERE target_id=?)`, id)
        : sql(`NOT EXISTS(SELECT 1 FROM ${side} WHERE target_id=?) AND NOT EXISTS(SELECT 1 FROM ${table} WHERE ${key}=?)`, id, nativeId(id))
      const { marker, join: native } = nativeRow(side, kind as BufferKind)
      const join = `${native} WHERE i.target_id=? AND i.kind='${kind}' AND i.value_json=?`
      return row.revision.startsWith('edited:')
        ? sql(`EXISTS(SELECT 1 ${join} AND ${marker}=? AND ${marker}<>i.native_marker)`, id, canonicalJson(row.value), row.revision.slice('edited:'.length))
        : sql(`EXISTS(SELECT 1 ${join} AND i.kit_revision=? AND ${marker}=i.native_marker)`, id, canonicalJson(row.value), row.revision)
    },
    matchesCount(count) {
      return sql(`(SELECT COUNT(*) FROM ${side} WHERE ${ours(scope)})=?`, count)
    },
    write(row) {
      const kind = row.targetKind as BufferKind, value = row.value as Value
      targetShape(kind)
      if (source === 'hootsuite' && typeof value.x_peer === 'string') return writeXReport(source, row, String(value.id), value.x_peer, String(value.network_id))
      const native = kind === 'account' ? writeAccount(value) : kind === 'slots' ? writeSlots(value) : kind === 'ledger_entry' ? writeEntry(value, source) : writeItem(value, source)
      return [...source === 'hootsuite' ? [guardXPost(String(value.network_id), String(value.id))] : [], ...native, sideWrite(side, kind, row, value)]
    },
    remove(_destination, kind, id) {
      const { table, key } = targetShape(kind)
      // Only a record the import still holds: one an earlier Undo kept and released is Stump's own and is never removed by an import.
      const native = `(SELECT native_id FROM ${side} WHERE target_id=?)`, held = { sql: `EXISTS(SELECT 1 FROM ${side} WHERE target_id=?)`, params: [id] }
      const rows = kind === 'ledger_entry'
        ? removeImportedEntrySql(nativeId(id), held).map(statement => sql(statement.sql, ...statement.params))
        : kind === 'item'
          ? ['stump_item_revisions', 'stump_item_history', 'stump_media'].map(child => sql(`DELETE FROM ${child} WHERE item_id=${native} AND ${held.sql}`, id, id))
            .concat(sql(`DELETE FROM stump_items WHERE id=${native} AND ${held.sql}`, id, id))
          : [sql(`DELETE FROM ${table} WHERE ${key}=${native} AND ${held.sql}`, id, id)]
      return [...rows, ...(source === 'hootsuite' ? revealXReport('sprout-social', id) : []),
        sql(`DELETE FROM ${side} WHERE target_id=?`, id)]
    },
    async list(db, destination) {
      const rows: TargetRow[] = []
      for (const kind of kinds) rows.push(...(await db.prepare(selectRows(side, kind, `AND ${ours(scope, 'i.target_id')} ORDER BY i.target_id`)).all<Read>()).results.map(row => toRow(destination, kind, row)))
      return rows
    },
    // Undo keeps an edited record and the account it needs, and an account something outside the import now uses.
    async preparePreservedUndo(db, destination, effects) {
      const rows = await this.list(db, destination)
      const byTarget = new Map(effects.map(effect => [`${effect.expected.targetKind}|${effect.expected.targetId}`, effect.provenance.id]))
      const dependencies: D1UndoDependency[] = [], guards: D1Sql[] = [this.matchesCount!(rows.length, destination), ...rows.map(row => this.matches(row, destination, row.targetKind, row.targetId))]
      for (const effect of effects) {
        const kind = effect.expected.targetKind as BufferKind, value = effect.expected.value as Value
        if (kind !== 'account') {
          const required = typeof value.account_target === 'string' ? byTarget.get(`account|${value.account_target}`) : undefined
          if (required) dependencies.push({ requiredEffectId: required, dependentEffectId: effect.provenance.id, cause: { table: SHAPES[kind].table, recordId: nativeOf(kind, value) }, evidence: { needs: `account ${String(value.account_target)}` } })
          continue
        }
        const id = nativeOf(kind, value), used = await outsideUse(db, side, scope, id), count = outsideCount(side, scope, id)
        if (used) dependencies.push({ requiredEffectId: effect.provenance.id, cause: { table: used.table, recordId: used.recordId }, evidence: { used_by: used.count } })
        guards.push(sql(`(${count.sql})=?`, ...count.params!, used?.count ?? 0))
      }
      return {
        observations: effects.map(effect => ({
          effectId: effect.provenance.id, current: rows.find(row => row.targetKind === effect.expected.targetKind && row.targetId === effect.expected.targetId) ?? null,
          entity: { table: targetShape(effect.expected.targetKind).table, recordId: nativeOf(effect.expected.targetKind as BufferKind, effect.expected.value as Value) },
        })),
        dependencies, guards,
      }
    },
  }
}

export const bufferTargets = socialTargets(BUFFER_IMPORT_TABLE, 'buffer', BUFFER_TARGETS, ['account', 'slots', 'ledger_entry', 'item'], bufferId)
export const postsTargets = socialTargets(BUFFER_IMPORT_TABLE, 'posts', POSTS_TARGETS, ['account', 'ledger_entry', 'item'], postsId)
export const hootsuiteTargets = socialTargets(HOOTSUITE_IMPORT_TABLE, 'hootsuite', '', ['ledger_entry'], hootsuiteId)
