import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import { parseHootsuiteCsv } from '../lib/imports/hootsuite.ts'
import { mapRecord, REJECTED_KIND, toRecords } from '../lib/imports/records.ts'
import { ImportInputError } from '../lib/imports/types.ts'
import { socialRowChanges, type PlanRow } from './social-changes.ts'
import { HOOTSUITE_IMPORT_TABLE, hootsuiteId, type Value } from './social-targets.ts'

export const HOOTSUITE_DESTINATION = 'stump-hootsuite'

export function hootsuiteSource(db: D1Database) {
  let summary: { posts: number } | null = null
  let failure: string | null = null
  const mapped = new Map<string, Value>()
  const existing: Array<{ source_id: string; id: string; name: string; reason: string }> = []
  const native = new Map<string, string>()

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-hootsuite-x-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return mapRecord(record)
        if (record.kind !== 'ledger_entry') return { effects: [], rejection: 'Unknown Hootsuite record.' }
        const post = record.payload as Value
        const networkId = String(post.network_id), found = native.get(networkId)
        if (found) {
          const reason = 'This X post is already in the ledger. Stump kept the existing entry.'
          existing.push({ source_id: record.sourceId, id: found, name: networkId, reason })
          return { effects: [], unmapped: [{ reason }] }
        }
        const value = {
          ...post, id: hootsuiteId(record.sourceId), network: 'x', account_id: null,
          url: `https://x.com/i/web/status/${networkId}`,
        }
        mapped.set(`ledger_entry|${record.sourceId}`, value)
        return { effects: [{ targetKind: 'ledger_entry', targetId: record.sourceId, value }] }
      },
    },
    async readRaw(upload, limits) {
      let read: ReturnType<typeof parseHootsuiteCsv>
      try {
        read = parseHootsuiteCsv(new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes), Math.min(limits.maxRecords, 10_000))
      } catch (cause) {
        failure = cause instanceof ImportInputError ? cause.message : 'Unzip the Hootsuite download and choose the UTF-8 X Post performance CSV.'
        throw cause
      }
      // Match existing posts in this installation, including those kept by a prior Undo.
      const rows = await db.prepare(`SELECT n.id,n.network_id FROM stump_ledger n
        WHERE n.network='x' AND n.network_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM ${HOOTSUITE_IMPORT_TABLE} i WHERE i.native_id=n.id)
        ORDER BY n.id`).all<{ id: string; network_id: string }>()
      for (const row of rows.results) native.set(row.network_id, row.id)
      summary = { posts: read.rows.length }
      return toRecords(read)
    },
  }
  return {
    source, summary: () => summary, failure: () => failure,
    existing: () => existing, changes: (rows: PlanRow[]) => socialRowChanges(db, HOOTSUITE_IMPORT_TABLE, rows, mapped),
  }
}
