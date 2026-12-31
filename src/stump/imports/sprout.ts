import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { canonicalJson } from '../../modules/import-kit/src/provenance/identity.ts'
import { REJECTED_KIND } from '../lib/imports/index.ts'
import { readSproutReport, type SproutPost } from '../lib/imports/sprout.ts'
import type { PlanRow } from '../venues/import/changes.ts'
import { SPROUT_KIND, sproutBy } from './sprout-targets.ts'
import { laterFigures, type Figures } from './figures.ts'
import { existingPost, findXPosts, hootsuiteId, sproutId, type XMatch } from './x-reports.ts'
import { XReview, type XResolution } from './x-recovery.ts'

type ImportedPost = SproutPost & { x_peer?: string; x_resolution?: XResolution }

const nameOf = (post: SproutPost) => post.text.trim().slice(0, 80) || `${post.profile} · ${post.network_id}`

export function sproutSource(db: D1Database) {
  let failure: string | null = null
  let rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  let omittedColumns: string[] = []
  const shared = new Map<string, SproutPost>()
  const mapped = new Map<string, SproutPost>()
  const existing = new Map<string, ReturnType<typeof existingPost>>()
  const xReview = new XReview()

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-sprout-post-performance-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return { effects: [], rejection: String((record.payload as { reason: string }).reason) }
        if (record.kind !== SPROUT_KIND) return { effects: [], rejection: 'Unknown Sprout record type.' }
        const post = record.payload as unknown as SproutPost, id = record.sourceId
        mapped.set(id, post)
        const found = existing.get(id)
        if (found && !found.shared) return { effects: [], unmapped: [{ reason: found.reason }] }
        const value = post.network === 'x' ? { ...post, x_peer: hootsuiteId(`hootsuite-x:${post.network_id}`) } : record.payload
        return { effects: [{ targetKind: SPROUT_KIND, targetId: id, value }] }
      },
    },
    async readRaw(upload, limits) {
      let report: ReturnType<typeof readSproutReport>
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes)
        report = readSproutReport(text, limits.maxRecords)
      } catch (error) {
        failure = error instanceof TypeError ? 'The report must be a UTF-8 CSV.' : (error as Error).message
        throw error
      }
      const posts = report.posts.map(post => ({ id: sproutId(post.network, post.network_id), post }))
      const released = new Set<string>(), existingX = new Map<string, XMatch>()
      const imported = new Map<string, ImportedPost | null>()
      for (const chunk of jsonChunks(posts.map(({ id }) => id))) {
        const { results } = await db.prepare(`SELECT entry_id,value_json,released,native_marker FROM stump_sprout_imports
          WHERE entry_id IN (SELECT value FROM json_each(?))`).bind(chunk).all<{ entry_id: string; value_json: string; released: number; native_marker: string }>()
        for (const row of results) {
          // For an erased record the kit rejects the mapped target and
          // discards the upload, even though the Ledger entry was retained.
          if (row.released && row.value_json !== '{}') released.add(row.entry_id)
          const prior = row.released ? null : JSON.parse(row.value_json) as ImportedPost
          imported.set(row.entry_id, prior)
          if (row.native_marker === 'shared' && prior?.x_peer) {
            existingX.set(prior.network_id, { id: prior.x_peer, shared: true })
            shared.set(row.entry_id, prior)
          }
        }
      }
      // Match new X posts by network ID. Sprout's own rows still follow its update, Undo and erasure rules.
      const xIds = posts.flatMap(({ id, post }) => post.network === 'x' && !imported.has(id) ? [post.network_id] : [])
      await findXPosts(db, 'hootsuite', xIds, existingX)
      const facts = await xReview.resolve('sprout-social', upload.sha256, posts.flatMap(({ id, post }) => {
        if (post.network !== 'x') return []
        const match = existingX.get(post.network_id)
        return [{ sourceId: id, networkId: post.network_id, peer: hootsuiteId(`hootsuite-x:${post.network_id}`),
          shared: !!match?.shared, known: imported.has(id), occupied: match?.shared === false, saved: imported.get(id)?.x_resolution }]
      }))
      omittedColumns = report.omittedColumns
      rejected = report.rejected.map(row => ({ kind: REJECTED_KIND, sourceId: `line-${row.line}`, reason: row.reason }))
      return [
        ...posts.map(({ id, post }) => {
          const earlier = imported.get(id)
          const match = post.network === 'x' ? existingX.get(post.network_id) : undefined
          if (match) existing.set(id, existingPost(id, post.network_id, match))
          if (released.has(id)) existing.set(id, { kind: 'entry', source_id: id, id, name: nameOf(post), shared: false,
            reason: 'Kept in Ledger after Undo because it was edited in Stump.' })
          // A later export can select fewer metrics. Keep the known values
          // where the new file has no observation, including blank cells.
          const figures = laterFigures(earlier && { values: earlier.metrics, from_earlier_report: earlier.from_earlier_report }, post.metrics)
          const payload = { ...post, author: post.author ?? earlier?.author ?? null, url: post.url ?? earlier?.url ?? null, metrics: figures?.values ?? {},
            ...(figures?.from_earlier_report ? { from_earlier_report: figures.from_earlier_report } : {}) }
          const fact = facts.get(id)
          return { kind: SPROUT_KIND, sourceId: id, payload: fact ? { ...payload, x_resolution: fact } : payload }
        }),
        ...rejected.map(row => ({ kind: row.kind, sourceId: row.sourceId, payload: { reason: row.reason } })),
      ]
    },
  }

  async function changes(rows: PlanRow[]) {
    if (!rows.length) return []
    const { results } = await db.prepare(`SELECT id,text,url,network_id,by_label,posted_at,results
      FROM stump_ledger WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(rows.map(row => row.sourceId)))
      .all<{ id: string; text: string; url: string | null; network_id: string; by_label: string; posted_at: number; results: string | null }>()
    const currentById = new Map(results.map(row => [row.id, row]))
    return rows.map(row => {
      const incoming = mapped.get(row.sourceId)
      const prior = shared.get(row.sourceId)
      const current = prior ? { ...prior, by_label: sproutBy(prior), results: null } : currentById.get(row.sourceId)
      const timestamp = (ms: number) => new Date(ms).toISOString()
      const saved: Partial<Figures> = prior ? { values: prior.metrics, from_earlier_report: prior.from_earlier_report }
        : current?.results ? JSON.parse(current.results) as Figures : {}
      const relabelled = canonicalJson(saved.from_earlier_report ?? []) !== canonicalJson(incoming?.from_earlier_report ?? [])
      const fields = current && incoming ? [
        { field: 'Post', before: current.text, after: incoming.text },
        { field: 'Link', before: current.url, after: incoming.url },
        { field: 'Post ID', before: current.network_id, after: incoming.network_id },
        { field: 'Published by', before: current.by_label, after: sproutBy(incoming) },
        { field: 'Date', before: timestamp(current.posted_at), after: timestamp(incoming.posted_at) },
        { field: 'Metrics', before: saved.values ?? {}, after: incoming.metrics },
      ].filter(field => canonicalJson(field.before) !== canonicalJson(field.after) || field.field === 'Metrics' && relabelled) : []
      return { kind: 'entry', source_id: row.sourceId, id: row.sourceId, name: incoming ? nameOf(incoming) : current?.text?.slice(0, 80) ?? null,
        conflict: row.conflict, cause: null, reason: row.reason, fields,
        ...(incoming?.from_earlier_report ? { from_earlier_report: incoming.from_earlier_report } : {}) }
    })
  }

  function preview(additions: Array<{ sourceId: string }>) {
    return {
      omittedColumns,
      newPosts: additions.slice(0, 25).flatMap(({ sourceId }) => {
        const post = mapped.get(sourceId)
        return post ? [{ id: sourceId, name: nameOf(post), by: sproutBy(post), date: new Date(post.posted_at).toISOString(), metrics: post.metrics }] : []
      }),
    }
  }

  return { source, xReview, preview, failure: () => failure, rejected: () => rejected, existing: () => [...existing.values()], changes, summary: () => null }
}
