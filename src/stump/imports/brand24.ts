import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import { sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import type { ParsedRecord } from '../../modules/import-kit/src/types.ts'
import { erasedAmong, erasedAuthors } from '../data/tombstones.ts'
import { REJECTED_KIND } from '../lib/imports/index.ts'
import type { PlanRow } from '../venues/import/changes.ts'
import { Brand24ReportError } from './brand24-workbook.ts'
import { readBrand24 } from './brand24-reader.ts'
import { brand24NativeId, HISTORY, WATCH_ID } from './brand24-targets.ts'

export function brand24Source(db: D1Database, ownerId: string) {
  let summary: Record<string, number> | null = null
  let failure: string | null = null
  let erasedReport = false
  const existing = new Map<string, { kind: string; source_id: string; id: string; name: string | null; reason: string }>()
  const mapped = new Map<string, string>()
  const alreadyThere = new Map<string, { id: string; managed: number }>()
  let watchReleased = false
  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-brand24-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return { effects: [], rejection: String((record.payload as { reason: string }).reason) }
        if (record.kind === 'watch') {
          return watchReleased ? { effects: [], unmapped: [{ reason: 'The history watch is already in Stump.' }] }
            : { effects: [{ targetKind: 'watch', targetId: HISTORY, value: { name: 'Brand24 history', created_by: ownerId } }] }
        }
        const mention = record.payload as { url_key: string; title: string | null; url: string }
        const current = alreadyThere.get(mention.url_key)
        if (current && !current.managed) {
          existing.set(record.sourceId, { kind: 'finding', source_id: record.sourceId, id: current.id, name: mention.title, reason: 'This mention is already in the history watch.' })
          return { effects: [], unmapped: [{ reason: 'This mention is already in the history watch.' }] }
        }
        mapped.set(record.sourceId, mention.title ?? mention.url)
        return { effects: [{ targetKind: 'finding', targetId: record.sourceId, value: record.payload }] }
      },
    },
    async readRaw(upload) {
      let report: ReturnType<typeof readBrand24>
      try {
        report = readBrand24(upload.bytes)
      } catch (error) {
        failure = error instanceof Brand24ReportError ? error.message : 'Download the Brand24 Mentions Excel report (.xlsx).'
        throw error
      }
      const [erased, authors] = await Promise.all([
        erasedAmong(db, report.mentions.map(mention => ({ url: mention.url, author: '', source: 'brand24' }))),
        erasedAuthors(db, 'brand24', report.authors),
      ])
      if (erased.size || authors.size) {
        erasedReport = true
        failure = 'This report contains a mention Stump erased. Exclude the erased mentions in Brand24 and download the report again.'
        throw new Error('BRAND24_ERASED_MENTION')
      }
      const known = await db.prepare(`SELECT f.id,f.url_key,(i.native_id IS NOT NULL) AS managed FROM stump_findings f
        LEFT JOIN stump_brand24_imports i ON i.native_id=f.id WHERE f.watch_id=?`).bind(WATCH_ID).all<{ id: string; url_key: string; managed: number }>()
      alreadyThere.clear()
      for (const row of known.results) alreadyThere.set(row.url_key, row)
      watchReleased = !!await db.prepare(`SELECT 1 FROM stump_watches w WHERE w.id=? AND NOT EXISTS(SELECT 1 FROM stump_brand24_imports i WHERE i.native_id=w.id)`).bind(WATCH_ID).first()
      summary = { mentions: report.mentions.length, linksOnly: report.linksOnly, skipped: report.rejected.length }
      const records: ParsedRecord[] = report.mentions.map(mention => ({
        kind: 'finding', sourceId: sha256(mention.url_key), payload: { ...mention },
      }))
      if (records.length) records.unshift({ kind: 'watch', sourceId: HISTORY, payload: { name: 'Brand24 history' } })
      for (const { row, reason } of report.rejected) {
        records.push({ kind: REJECTED_KIND, sourceId: `row-${row}`, payload: { reason: `Row ${row}. ${reason}` } })
      }
      return records
    },
  }
  return {
    source,
    summary: () => summary,
    rejected: () => null,
    existing: () => [...existing.values()],
    failure: () => failure,
    erased: () => erasedReport,
    changes: async (rows: PlanRow[]) => rows.map(row => ({
      kind: row.kind, source_id: row.sourceId, id: brand24NativeId(row.sourceId),
      name: mapped.get(row.sourceId) ?? null, conflict: row.conflict, reason: row.reason,
      fields: [],
    })),
  }
}
