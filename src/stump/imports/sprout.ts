import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import { REJECTED_KIND } from '../lib/imports/index.ts'
import { readSproutReport, type SproutPost } from '../lib/imports/sprout.ts'
import type { PlanRow } from '../venues/import/changes.ts'
import { SPROUT_KIND, sproutBy } from './sprout-targets.ts'

// This identifier belongs to the network's post within this installation's D1.
const postId = (post: SproutPost) => `sprout_${sha256(canonicalJson([post.network, post.network_id])).slice(0, 32)}`
const nameOf = (post: SproutPost) => post.text.trim().slice(0, 80) || `${post.profile} · ${post.network_id}`

export function sproutSource(db: D1Database) {
  let failure: string | null = null
  let rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  let omittedColumns: string[] = []
  const released = new Set<string>()
  const existingX = new Map<string, string>()
  const mapped = new Map<string, SproutPost>()
  const existing = new Map<string, { kind: 'entry'; source_id: string; id: string; name: string; reason: string }>()

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: 'stump-sprout-post-performance-1',
      map(record) {
        if (record.kind === REJECTED_KIND) return { effects: [], rejection: String((record.payload as { reason: string }).reason) }
        if (record.kind !== SPROUT_KIND) return { effects: [], rejection: 'Unknown Sprout record type.' }
        const post = record.payload as unknown as SproutPost, id = record.sourceId
        mapped.set(id, post)
        const found = post.network === 'x' ? existingX.get(post.network_id) : undefined
        if (found || released.has(id)) {
          const reason = found ? 'This X post is already in the ledger. Stump kept the existing entry.'
            : 'Kept in Ledger after Undo because it was edited in Stump.'
          existing.set(id, { kind: 'entry', source_id: id, id: found ?? id, name: found ? `X post ${post.network_id}` : nameOf(post), reason })
          return { effects: [], unmapped: [{ reason }] }
        }
        return { effects: [{ targetKind: SPROUT_KIND, targetId: id, value: record.payload }] }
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
      const posts = report.posts.map(post => ({ id: postId(post), post }))
      const imported = new Map<string, SproutPost | null>()
      for (const chunk of jsonChunks(posts.map(({ id }) => id))) {
        const { results } = await db.prepare(`SELECT entry_id,value_json,released FROM stump_sprout_imports
          WHERE entry_id IN (SELECT value FROM json_each(?))`).bind(chunk).all<{ entry_id: string; value_json: string; released: number }>()
        for (const row of results) {
          // For an erased record the kit rejects the mapped target and
          // discards the upload, even though the Ledger entry was retained.
          if (row.released && row.value_json !== '{}') released.add(row.entry_id)
          imported.set(row.entry_id, row.released ? null : JSON.parse(row.value_json) as SproutPost)
        }
      }
      // Match new X posts by network ID. Sprout's own rows still follow its update, Undo and erasure rules.
      const xIds = posts.flatMap(({ id, post }) => post.network === 'x' && !imported.has(id) ? [post.network_id] : [])
      for (const chunk of jsonChunks(xIds)) {
        const { results } = await db.prepare(`SELECT id,network_id FROM stump_ledger
          WHERE network='x' AND network_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
          .bind(chunk).all<{ id: string; network_id: string }>()
        for (const row of results) existingX.set(row.network_id, row.id)
      }
      omittedColumns = report.omittedColumns
      rejected = report.rejected.map(row => ({ kind: REJECTED_KIND, sourceId: `line-${row.line}`, reason: row.reason }))
      return [
        ...posts.map(({ id, post }) => {
          const earlier = imported.get(id)
          // A later export can select fewer metrics. Keep the known values
          // where the new file has no observation, including blank cells.
          const payload = earlier ? { ...post, author: post.author ?? earlier.author, url: post.url ?? earlier.url,
            metrics: { ...earlier.metrics, ...post.metrics } } : { ...post }
          return { kind: SPROUT_KIND, sourceId: id, payload }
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
      const current = currentById.get(row.sourceId)
      const timestamp = (ms: number) => new Date(ms).toISOString()
      const fields = current && incoming ? [
        { field: 'Post', before: current.text, after: incoming.text },
        { field: 'Link', before: current.url, after: incoming.url },
        { field: 'Post ID', before: current.network_id, after: incoming.network_id },
        { field: 'Published by', before: current.by_label, after: sproutBy(incoming) },
        { field: 'Date', before: timestamp(current.posted_at), after: timestamp(incoming.posted_at) },
        { field: 'Metrics', before: current.results ? (JSON.parse(current.results) as { values: unknown }).values : {}, after: incoming.metrics },
      ].filter(field => canonicalJson(field.before) !== canonicalJson(field.after)) : []
      return { kind: 'entry', source_id: row.sourceId, id: row.sourceId, name: incoming ? nameOf(incoming) : current?.text?.slice(0, 80) ?? null,
        conflict: row.conflict, cause: null, reason: row.reason, fields }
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

  return { source, preview, failure: () => failure, rejected: () => rejected, existing: () => [...existing.values()], changes, summary: () => null }
}
