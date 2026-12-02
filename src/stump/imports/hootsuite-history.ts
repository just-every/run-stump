import { canonicalJson, type D1TargetAdapter } from '../../modules/import-kit/src/d1/index.ts'
import { assertNoCredentials } from '../../modules/import-kit/src/provenance/credentials.ts'
import { parseCsv } from '../lib/imports/csv.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'
import { mapRecord, REJECTED_KIND, toRecords, type ImportRecord } from '../lib/imports/records.ts'
import { parseHootsuiteInboxCsv, type HootsuiteFields, type HootsuiteHistoryKind, type HootsuiteInboxKind } from '../lib/imports/hootsuite-inbox.ts'
import { ImportInputError } from '../lib/imports/types.ts'
import { containsErasedParticipant, csvParticipants } from './hootsuite-identities.ts'
import type { PlanRow } from '../venues/import/changes.ts'

interface HistoryValue { fields: HootsuiteFields; notes: string[] }
interface Row { source_id: string; revision: string; value_json: string }

const table = 'stump_hootsuite_history'
const key = 'kind=? AND source_id=?'
const bodyOf = (value: HistoryValue) => value.fields.find(([label]) => label.toLowerCase() === 'content')?.[1]
const withheld = (value: HistoryValue) => value.fields.some(([label, text]) =>
  ['hidden at', 'deleted at'].includes(label.toLowerCase()) && text.trim())

const changedAt = (value: HistoryValue) => {
  const date = value.fields.find(([label]) => label.toLowerCase() === 'last updated')?.[1].trim() ?? ''
  // Compare only instants whose offsets the source specified.
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/iu.test(date) ? Date.parse(date) : NaN
}

/** Import-kit writes the historical records directly. They have no live Inbox state or delivery path. */
export function hootsuiteHistoryTargets(kind: HootsuiteInboxKind): D1TargetAdapter {
  const check = (targetKind: string) => {
    if (targetKind !== kind || kind === 'user') throw new Error('IMPORT_TARGET_SCOPE_INVALID')
  }
  const asTarget = (destination: string, row: Row) => ({
    destination, targetKind: kind, targetId: row.source_id, revision: row.revision, value: JSON.parse(row.value_json) as Json,
  })
  return {
    async read(db, destination, targetKind, id) {
      check(targetKind)
      const row = await db.prepare(`SELECT * FROM ${table} WHERE ${key}`).bind(kind, id).first<Row>()
      return row ? asTarget(destination, row) : undefined
    },
    matches(row, _destination, targetKind, id) {
      check(targetKind)
      return row
        ? { sql: `EXISTS(SELECT 1 FROM ${table} WHERE ${key} AND revision=? AND value_json=?)`,
          params: [kind, id, row.revision, canonicalJson(row.value)] }
        : { sql: `NOT EXISTS(SELECT 1 FROM ${table} WHERE ${key})`, params: [kind, id] }
    },
    matchesCount(count) {
      return { sql: `(SELECT COUNT(*) FROM ${table} WHERE kind=?)=?`, params: [kind, count] }
    },
    async list(db, destination) {
      const { results } = await db.prepare(`SELECT * FROM ${table} WHERE kind=? ORDER BY source_id`).bind(kind).all<Row>()
      return results.map(row => asTarget(destination, row))
    },
    write(row) {
      check(row.targetKind)
      return [{ sql: `INSERT INTO ${table}(kind,source_id,revision,value_json) VALUES(?,?,?,?)
        ON CONFLICT(kind,source_id) DO UPDATE SET revision=excluded.revision,value_json=excluded.value_json`,
        params: [kind, row.targetId, row.revision, canonicalJson(row.value)] }]
    },
    remove(_destination, targetKind, id) {
      check(targetKind)
      return [{ sql: `DELETE FROM ${table} WHERE ${key}`, params: [kind, id] }]
    },
  }
}

export function hootsuiteHistorySource(db: D1Database, kind: HootsuiteInboxKind) {
  let failure: string | null = null
  let erased = false
  let omissions: string[] | null = null
  let rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  const mapped = new Map<string, HistoryValue>()
  const stored = new Map<string, HistoryValue>()
  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-hootsuite-inbox-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return mapRecord(record as ImportRecord)
        if (record.kind !== kind || kind === 'user') return { effects: [], rejection: 'Unsupported Hootsuite Inbox record.' }
        const value = record.payload as unknown as HistoryValue
        mapped.set(record.sourceId, value)
        const previous = stored.get(record.sourceId)
        if (kind === 'message' && previous && withheld(previous) && !withheld(value)) {
          return { effects: [], rejection: 'Stump kept the hidden or deleted message. A second export cannot restore its body.' }
        }
        if (kind === 'message' && previous && bodyOf(previous) && !bodyOf(value) && !withheld(value)) {
          return { effects: [], rejection: 'The export omitted the message body. Stump kept the existing record.' }
        }
        if (previous && changedAt(previous) > changedAt(value)) {
          return { effects: [], rejection: 'Stump already has a newer Last Updated timestamp for this record. The newer record was kept.' }
        }
        return { effects: [{ targetKind: kind, targetId: record.sourceId, value: record.payload }] }
      },
    },
    async readRaw(upload, limits) {
      let read: ReturnType<typeof parseHootsuiteInboxCsv>
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes)
        const csv = parseCsv(text, limits.maxRecords)
        // Import-kit retains the original. Inspect rows before removing bodies or rejecting activity rows.
        for (const { cells } of csv.rows) {
          try { assertNoCredentials(cells.map((value, index) => [csv.header[index] ?? '', value])) }
          catch { throw new ImportInputError('bad_format', 'Remove credential fields or private URL parameters from the CSV and export it again.') }
        }
        if (kind !== 'user' && await containsErasedParticipant(db, csvParticipants(csv))) {
          erased = true
          throw new ImportInputError('bad_format', 'The CSV includes an erased Inbox participant. Exclude their records and export it again.')
        }
        read = parseHootsuiteInboxCsv(csv, kind)
      } catch (error) {
        if (error instanceof ImportInputError) failure = error.message
        if (error instanceof TypeError) failure = 'Choose a UTF-8 Hootsuite Inbox CSV.'
        throw error
      }
      for (const ids of jsonChunks(read.rows.map(row => row.sourceId))) {
        const { results } = await db.prepare(`SELECT source_id,value_json FROM ${table} WHERE kind=? AND source_id IN (SELECT value FROM json_each(?))`)
          .bind(kind, ids).all<Pick<Row, 'source_id' | 'value_json'>>()
        for (const row of results) stored.set(row.source_id, JSON.parse(row.value_json) as HistoryValue)
      }
      omissions = read.omissions
      const records = toRecords(read)
      rejected = records.filter(record => record.kind === REJECTED_KIND)
        .map(record => ({ kind: record.kind, sourceId: record.sourceId, reason: mapRecord(record).rejection! }))
      return records
    },
  }
  return {
    source, erased: () => erased, failure: () => failure, rejected: () => rejected, existing: () => [],
    summary: () => omissions ? { fieldOmissions: omissions } : null,
    async changes(rows: PlanRow[]) {
      if (!rows.length) return []
      const { results } = await db.prepare(`SELECT source_id,value_json FROM ${table} WHERE kind=? AND source_id IN (SELECT value FROM json_each(?))`)
        .bind(kind, JSON.stringify(rows.map(row => row.sourceId))).all<Row>()
      const previous = new Map(results.map(row => [row.source_id, JSON.parse(row.value_json) as HistoryValue]))
      return rows.map(row => {
        const oldValue = previous.get(row.sourceId), newValue = mapped.get(row.sourceId)
        const before = new Map(oldValue?.fields), after = new Map(newValue?.fields)
        if (kind === 'message' && ((oldValue && withheld(oldValue)) || (newValue && withheld(newValue)))) {
          for (const fields of [before, after]) {
            for (const name of fields.keys()) if (name.toLowerCase() === 'content') fields.delete(name)
          }
        }
        const fields = [...new Set([...before.keys(), ...after.keys()])].flatMap(field => before.get(field) === after.get(field) ? [] : [{
          field, before: before.get(field) ?? null, after: after.get(field) ?? null,
        }])
        return { kind, source_id: row.sourceId, id: row.sourceId, name: row.sourceId, conflict: row.conflict, reason: row.reason, fields }
      })
    },
  }
}

export async function listHootsuiteHistory(db: D1Database, kind: HootsuiteHistoryKind, offset: number, id?: string) {
  const where = id ? key : 'kind=?'
  const args = id ? [kind, id] : [kind]
  const [rows, counts] = await db.batch<{ source_id: string; value_json: string; total: number }>([
    db.prepare(`SELECT source_id,value_json FROM ${table} WHERE ${where} ORDER BY source_id LIMIT 25 OFFSET ?`).bind(...args, offset),
    db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).bind(...args),
  ])
  return {
    total: counts!.results[0]!.total,
    items: rows!.results.map(row => ({ id: row.source_id, ...JSON.parse(row.value_json) as HistoryValue })),
  }
}
