import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import { sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import type { ParsedRecord } from '../../modules/import-kit/src/types.ts'
import { erasedAmong, erasedAuthors } from '../data/tombstones.ts'
import { REJECTED_KIND } from '../lib/imports/index.ts'
import type { PlanRow } from '../venues/import/changes.ts'
import { Brand24ReportError } from './brand24-workbook.ts'
import { readBrand24, type Mention } from './brand24-reader.ts'
import { brand24NativeId, HISTORY, WATCH_ID } from './brand24-targets.ts'

const fields = ['url', 'published_at', 'title', 'text', 'author'] as const
const display = (value: string | number | null) => typeof value === 'number' ? new Date(value).toISOString() : value

export function brand24Source(db: D1Database, ownerId: string) {
  let summary: Record<string, number | string[]> | null = null
  let failure: string | null = null
  let erasedReport = false
  const existing = new Map<string, { kind: string; source_id: string; id: string; name: string | null; reason: string }>()
  const mapped = new Map<string, Mention>()
  const alreadyThere = new Map<string, Mention & { id: string; managed: number }>()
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
        const mention = record.payload as unknown as Mention
        const current = alreadyThere.get(mention.url_key)
        if (current && !current.managed) {
          existing.set(record.sourceId, { kind: 'finding', source_id: record.sourceId, id: current.id, name: mention.title, reason: 'This mention is already in the history watch.' })
          return { effects: [], unmapped: [{ reason: 'This mention is already in the history watch.' }] }
        }
        mapped.set(record.sourceId, mention)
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
        erasedAmong(db, report.urls.map(url => ({ url, author: '', source: 'brand24' }))),
        erasedAuthors(db, 'brand24', report.authors),
      ])
      if (erased.size || authors.size) {
        erasedReport = true
        failure = 'This report contains a mention Stump erased. Exclude the erased mentions in Brand24 and download the report again.'
        throw new Error('BRAND24_ERASED_MENTION')
      }
      if (report.protectedReddit) {
        failure = 'The report contains Reddit text or other metadata. Exclude Reddit in Brand24, or clear all fields except the link, date and category on Reddit rows before uploading.'
        throw new Brand24ReportError(failure)
      }
      // Once erasure withdraws a lineage's baseline, surviving findings are kept in
      // Stump. They cannot be replaced by a new baseline that lacks their review history.
      const known = await db.prepare(`WITH RECURSIVE active(id,previous_id,job_id) AS (
        SELECT p.id,p.previous_id,p.job_id FROM ik_door_namespaces n JOIN ik_door_plans p ON p.id=n.head_id
        WHERE n.namespace='brand24' AND EXISTS(SELECT 1 FROM ik_door_plan_chunks c WHERE c.plan_id=p.id)
        UNION ALL SELECT p.id,p.previous_id,p.job_id FROM ik_door_plans p JOIN active a ON a.previous_id=p.id
      ), managed AS (
        SELECT pk.target_id FROM ik_provenance pk JOIN active a ON a.job_id=pk.job_id
        WHERE pk.destination='stump-brand24' AND pk.reversed=0
      )
      SELECT f.id,f.url_key,f.url,f.published_at,f.title,f.text,f.author,
        EXISTS(SELECT 1 FROM managed m WHERE m.target_id=i.target_id) AS managed
      FROM stump_findings f LEFT JOIN stump_brand24_imports i ON i.native_id=f.id WHERE f.watch_id=?`)
        .bind(WATCH_ID).all<Mention & { id: string; managed: number }>()
      alreadyThere.clear()
      for (const row of known.results) alreadyThere.set(row.url_key, row)
      watchReleased = !!await db.prepare('SELECT 1 FROM stump_watches WHERE id=?').bind(WATCH_ID).first()
      summary = {
        mentions: report.mentions.length, linksOnly: report.linksOnly, skipped: report.rejected.length,
        omittedColumns: report.omittedColumns, ignoredSheets: report.ignoredSheets, shortenedFields: report.shortenedFields,
      }
      const records: ParsedRecord[] = report.mentions.map(mention => ({
        kind: 'finding', sourceId: sha256(mention.url_key), payload: { ...mention },
      }))
      if (records.length) records.unshift({ kind: 'watch', sourceId: HISTORY, payload: { name: 'Brand24 history' } })
      for (const { sheet, row, reason } of report.rejected) {
        records.push({ kind: REJECTED_KIND, sourceId: `sheet-${sheet}-row-${row}`, payload: { reason: `Row ${row}, worksheet ${sheet}. ${reason}` } })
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
    includeAdditions: true,
    changes: async (rows: PlanRow[]) => rows.flatMap(row => {
      const mention = mapped.get(row.sourceId)
      if (!mention) return []
      const current = alreadyThere.get(mention.url_key)
      return [{
        kind: row.kind, source_id: row.sourceId, id: brand24NativeId(row.sourceId),
        name: mention.title ?? mention.url, conflict: row.conflict, reason: row.reason,
        fields: current ? fields.filter(field => current[field] !== mention[field]).map(field => ({
          field, before: display(current[field]), after: display(mention[field]),
        })) : [
          { field: 'url', before: null, after: mention.url },
          ...(mention.published_at === null ? [] : [{ field: 'published_at', before: null, after: display(mention.published_at) }]),
        ],
      }]
    }),
  }
}
