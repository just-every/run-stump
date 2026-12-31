import { unzipSync } from 'fflate'
import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import type { Json } from '../../modules/import-kit/src/types.ts'
import { parseHootsuiteCsv } from '../lib/imports/hootsuite.ts'
import { mapRecord, REJECTED_KIND, toRecords, type ImportRecord } from '../lib/imports/records.ts'
import { ImportInputError } from '../lib/imports/types.ts'
import { socialRowChanges, type PlanRow } from './social-changes.ts'
import { HOOTSUITE_IMPORT_TABLE, type Value } from './social-targets.ts'
import { laterFigures, type Figures } from './figures.ts'
import { existingPost, findXPosts, hootsuiteId, sproutId, type XMatch } from './x-reports.ts'
import { XReview, type XResolution } from './x-recovery.ts'

export const HOOTSUITE_DESTINATION = 'stump-hootsuite'
/** X opens a post by its ID alone. A new post gets this link where the report has no Post URL. */
const anyLink = (networkId: string) => `https://x.com/i/web/status/${networkId}`

export function hootsuiteSource(db: D1Database) {
  let summary: { posts: number; omittedColumns: string[]; skippedFiles: string[] } | null = null
  let failure: string | null = null
  let rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  const mapped = new Map<string, Value>()
  const existing = new Map<string, ReturnType<typeof existingPost>>()
  const xReview = new XReview()

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-hootsuite-x-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return mapRecord(record as ImportRecord)
        if (record.kind !== 'ledger_entry') return { effects: [], rejection: 'Unknown Hootsuite record.' }
        const post = record.payload as Value
        const networkId = String(post.network_id), found = existing.get(record.sourceId)
        if (found && !found.shared) return { effects: [], unmapped: [{ reason: found.reason }] }
        const value = {
          ...post, id: hootsuiteId(record.sourceId), network: 'x', account_id: null,
          url: post.url ?? anyLink(networkId),
        }
        mapped.set(`ledger_entry|${record.sourceId}`, value)
        return { effects: [{ targetKind: 'ledger_entry', targetId: record.sourceId, value: { ...value, x_peer: sproutId('x', networkId) } }] }
      },
    },
    async readRaw(upload, limits) {
      let read: ReturnType<typeof readHootsuiteReport>
      try {
        read = readHootsuiteReport(upload.bytes, Math.min(limits.maxRecords, 10_000))
      } catch (cause) {
        failure = cause instanceof ImportInputError ? cause.message : 'Choose the Hootsuite X Post performance ZIP or CSV.'
        throw cause
      }
      const prior = await db.prepare(`SELECT target_id,native_marker,value_json->>'$.x_peer' AS peer,
        value_json->>'$.x_resolution' AS resolution,value_json->>'$.results' AS results,value_json->>'$.url' AS url FROM ${HOOTSUITE_IMPORT_TABLE}
        WHERE target_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(read.rows.map(row => row.sourceId)))
        .all<{ target_id: string; native_marker: string; peer: string | null; resolution: string | null; results: string | null; url: string | null }>()
      const earlier = new Map(prior.results.map(row => [row.target_id, row]))
      const native = new Map<string, XMatch>()
      await findXPosts(db, 'sprout-social', read.rows.flatMap(row => earlier.has(row.sourceId) ? [] : [String(row.payload.network_id)]), native)
      const facts = await xReview.resolve('hootsuite', upload.sha256, read.rows.map(({ sourceId, payload }) => {
        const old = earlier.get(sourceId), id = String(payload.network_id)
        const match = old?.native_marker === 'shared' && old.peer ? { id: old.peer, shared: true } : native.get(id)
        if (match) existing.set(sourceId, existingPost(sourceId, id, match))
        return { sourceId, networkId: id, peer: sproutId('x', id), known: !!old, occupied: match?.shared === false,
          shared: !!match?.shared, saved: old?.resolution ? JSON.parse(old.resolution) as XResolution : undefined }
      }))
      for (const { sourceId, payload } of read.rows) {
        if (facts.has(sourceId)) payload.x_resolution = facts.get(sourceId)!
        const { results: saved, url } = earlier.get(sourceId) ?? {}
        // A report without Post URL says nothing against the link an earlier one gave.
        if (!payload.url && url && url !== anyLink(String(payload.network_id))) payload.url = url
        if (saved) payload.results = laterFigures(JSON.parse(saved) as Figures, (payload.results as Figures | null)?.values ?? {}) as unknown as Json
      }
      summary = { posts: read.rows.length, omittedColumns: read.omittedColumns, skippedFiles: read.skippedFiles }
      const records = toRecords(read)
      rejected = records.filter(record => record.kind === REJECTED_KIND)
        .map(record => ({ kind: record.kind, sourceId: record.sourceId, reason: mapRecord(record).rejection! }))
      return records
    },
  }
  return {
    source, xReview, summary: () => summary, rejected: () => rejected, failure: () => failure,
    existing: () => [...existing.values()], changes: (rows: PlanRow[]) => socialRowChanges(db, HOOTSUITE_IMPORT_TABLE, rows, mapped),
  }
}

/** The download can include unrelated metric CSVs. Identify the posts by their headers. */
function readHootsuiteReport(bytes: Uint8Array, maxRows: number) {
  const decode = (csv: Uint8Array) => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(csv) }
    catch { throw new ImportInputError('not_text', 'Choose a UTF-8 Hootsuite Post performance CSV.') }
  }
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b
    && ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))
  if (!zipped) return { ...parseHootsuiteCsv(decode(bytes), maxRows), skippedFiles: [] }

  let entries = 0, expanded = 0, files: ReturnType<typeof unzipSync>
  try {
    files = unzipSync(bytes, { filter: ({ name, size, originalSize }) => {
      if (++entries > 100) throw new ImportInputError('bad_format', 'The report ZIP has more than 100 entries. Choose the X posts CSV from it.')
      if (!name.toLowerCase().endsWith('.csv') || name.startsWith('__MACOSX/')) return false
      expanded += Math.max(size, originalSize)
      if (expanded > 16 * 1024 * 1024) throw new ImportInputError('input_too_large', 'The report ZIP expands to more than 16 MiB of CSV. Export a shorter date range.')
      return true
    } })
  } catch (cause) {
    if (cause instanceof ImportInputError) throw cause
    throw new ImportInputError('bad_format', 'The Hootsuite ZIP could not be read. Download the report again or choose its CSV.')
  }

  let report: ReturnType<typeof parseHootsuiteCsv> | undefined
  let refusal: ImportInputError | undefined
  const skippedFiles: string[] = []
  for (const [name, csv] of Object.entries(files)) {
    let candidate: ReturnType<typeof parseHootsuiteCsv>
    try { candidate = parseHootsuiteCsv(decode(csv), maxRows) }
    catch (cause) {
      if (!(cause instanceof ImportInputError)) throw cause
      if (cause.code !== 'csv_missing_column' && cause.code !== 'not_venue_list') refusal ??= cause
      skippedFiles.push(name)
      continue
    }
    if (report) throw new ImportInputError('bad_format', 'The ZIP contains multiple X post tables. Choose each X posts CSV separately.')
    report = candidate
  }
  if (!report) throw refusal ?? new ImportInputError('csv_missing_column', 'The ZIP needs an X post table with Post ID, Date and Message, plus Social Network, Post URL, Reposts or Quotes.')
  return { ...report, skippedFiles }
}
