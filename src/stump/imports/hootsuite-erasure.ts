import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { toD1Sql } from '@runeditrun/rer/modules/erasure/fence'
import { redactionStatements } from '@runeditrun/rer/modules/portability/journal'
import { retireD1ImportCustody, type D1ImportContext, type D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { relatedSelection } from '../../modules/import-kit/src/d1/erasure-related.ts'
import { guard } from '../../modules/import-kit/src/d1/guards.ts'
import { exactRows, jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import type { ActionContext } from '../actions/types.ts'
import type { Handles } from '../data/erase.ts'
import { tombstoneStatements } from '../data/tombstones.ts'
import { parseCsv } from '../lib/imports/csv.ts'
import { HOOTSUITE_HISTORY_KINDS as kinds, type HootsuiteFields, type HootsuiteHistoryKind } from '../lib/imports/hootsuite-inbox.ts'
import { ImportInputError } from '../lib/imports/types.ts'
import { csvParticipants, erasedReferences, historyNamespace, hootsuiteHistoryDestination, historyParticipant, referenceDigest, type Participant } from './hootsuite-identities.ts'
import { hootsuiteHistoryTargets } from './hootsuite-history.ts'

const profileOf = (row: Participant) => row.refs.find(ref => ref.startsWith('contact:'))

const eraseAuthority = (ctx: ActionContext): D1Sql => ({
  sql: "EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role IN ('owner','admin'))", params: [ctx.person.id],
})

function context(ctx: ActionContext, kind: HootsuiteHistoryKind): D1ImportContext {
  return {
    destination: hootsuiteHistoryDestination(kind), namespace: 'erasure', mappingVersion: 'erasure',
    storage: { database: ctx.db as never, targets: hootsuiteHistoryTargets(kind) },
    authorization: { principalId: ctx.person.id, predicate: () => eraseAuthority(ctx) },
  }
}

/** Include historical revisions and files waiting at the door. An old contact may be the
 * only row that links a handle to a profile, or a conversation to a scheduled message. */
export async function hootsuiteErasureScope(ctx: ActionContext, handles: Handles) {
  const db = ctx.db, guards: D1Sql[] = []
  const byRef = new Map<string, Participant[]>(), selected = new Set<Participant>()
  const files = new Map<string, ReturnType<typeof csvParticipants>>()
  const named = new Map(Object.entries(handles))
  function index(row: Participant) {
    if (row.network && !named.has(row.network)) return row
    if (row.handles.some(h => named.get(row.network)?.includes(h))) selected.add(row)
    for (const ref of row.refs) {
      const peers = byRef.get(ref)
      if (peers) peers.push(row)
      else byRef.set(ref, [row])
    }
    return row
  }
  function file(hash: string, bytes: Uint8Array) {
    if (!files.has(hash)) {
      const rows = csvParticipants(parseCsv(new TextDecoder().decode(bytes), 100_000))
      rows.forEach(index)
      files.set(hash, rows)
    }
  }
  const current: { kind: HootsuiteHistoryKind; id: string; participant: Participant }[] = []
  const members = new Map<HootsuiteHistoryKind, Participant[]>()
  const opaque = new Set<HootsuiteHistoryKind>()
  const sources = new Map<HootsuiteHistoryKind, Set<string>>()
  for (const kind of kinds) {
    const rows: Participant[] = []
    members.set(kind, rows)
    let cursor = ''
    for (;;) {
      const page = await db.prepare(`SELECT kind,source_id,revision,value_json FROM stump_hootsuite_history
        WHERE kind=? AND source_id>? ORDER BY source_id LIMIT 16`).bind(kind, cursor)
        .all<{ kind: string; source_id: string; revision: string; value_json: string }>()
      guards.push(...exactRows('stump_hootsuite_history', ['kind', 'source_id', 'revision'], page.results))
      for (const row of page.results) {
        const person = index(historyParticipant(JSON.parse(row.value_json).fields))
        rows.push(person)
        current.push({ kind, id: row.source_id, participant: person })
      }
      if (page.results.length < 16) break
      cursor = page.results.at(-1)!.source_id
    }
    const hashes = new Set<string>()
    sources.set(kind, hashes)
    const scan = await relatedSelection(context(ctx, kind), {
      source(record) {
        if (record.kind === kind) rows.push(index(historyParticipant((record.payload as { fields: HootsuiteFields }).fields)))
        return false
      },
      original(bytes, artifact) { file(artifact.sha256, bytes); hashes.add(artifact.sha256); return false },
    })
    guards.push(...scan.guards)
    const scope = { sql: 'namespace=?', params: [historyNamespace(kind)] }
    const uploads = (await db.prepare('SELECT id,bundle_sha256,total_chunks FROM ik_door_uploads WHERE namespace=?')
      .bind(...scope.params).all<{ id: string; bundle_sha256: string; total_chunks: number }>()).results
    guards.push(...exactRows('ik_door_uploads', ['id', 'bundle_sha256'], uploads, scope))
    for (const upload of uploads) {
      hashes.add(upload.bundle_sha256)
      const chunks: Buffer[] = []
      while (chunks.length < upload.total_chunks) {
        const page = (await db.prepare('SELECT base64 FROM ik_door_chunks WHERE upload_id=? ORDER BY ordinal LIMIT 16 OFFSET ?')
          .bind(upload.id, chunks.length).all<{ base64: string }>()).results
        chunks.push(...page.map(row => Buffer.from(row.base64, 'base64')))
        if (page.length < 16) break
      }
      // The door cannot establish whom an incomplete or unreadable file holds.
      if (chunks.length !== upload.total_chunks) {
        guards.push(guard({ sql: '(SELECT COUNT(*) FROM ik_door_chunks WHERE upload_id=?)=?', params: [upload.id, chunks.length] }))
        opaque.add(kind)
      } else {
        const bytes = Buffer.concat(chunks)
        if (createHash('sha256').update(bytes).digest('hex') !== upload.bundle_sha256) opaque.add(kind)
        else {
          try { file(upload.bundle_sha256, bytes) }
          catch (error) {
            if (!(error instanceof ImportInputError)) throw error
            opaque.add(kind)
          }
        }
      }
    }
  }

  // Follow stable IDs across report types and revisions, including any work fenced
  // by a previous, interrupted erasure. No message content participates in matching.
  guards.push(guard({ sql: '(SELECT COUNT(*) FROM stump_hootsuite_history)=?', params: [current.length] }))
  const refs = await erasedReferences(db, new Set(byRef.keys()))
  for (const row of selected) {
    for (const ref of row.refs) refs.add(ref)
    // A handle-only message can identify a profile via its conversation. A
    // conversation shared by several profiles cannot establish which one.
    if (!profileOf(row)) {
      const profiles = new Set(row.refs.flatMap(ref => (byRef.get(ref) ?? []).map(profileOf)).filter(Boolean))
      if (profiles.size === 1) refs.add([...profiles][0]!)
    }
  }
  for (const ref of refs) for (const row of byRef.get(ref) ?? []) {
    const profile = profileOf(row)
    if (profile && !refs.has(profile)) continue
    selected.add(row)
    for (const linked of row.refs) refs.add(linked)
  }
  const lines = new Map<string, Set<number>>()
  for (const [hash, rows] of files) {
    const affected = rows.filter(row => selected.has(row))
    if (affected.length) lines.set(hash, new Set(affected.map(row => row.line)))
  }
  const affectedKinds = kinds.filter(kind => opaque.has(kind) || members.get(kind)!.some(row => selected.has(row)) ||
    [...sources.get(kind)!].some(hash => lines.has(hash)))
  const native = current.filter(row => selected.has(row.participant)).map(({ kind, id }) => ({ kind, id }))
  return { refs, guards, lines, affectedKinds, native }
}
export type HootsuiteScope = Awaited<ReturnType<typeof hootsuiteErasureScope>>

/** Fence all linked IDs before withdrawing any file. A retry can follow the digests
 * even if the report that originally identified the participant has already gone. */
export async function eraseHootsuiteCustody(ctx: ActionContext, erasureId: string, scope: HootsuiteScope, handles: Handles) {
  const db = ctx.db
  const fences = await tombstoneStatements(db, erasureId, [], Object.entries(handles).flatMap(([source, names]) => names.map(handle => ({ source, handle }))))
  const ids = new Map(kinds.map(kind => [kind, new Set<string>()]))
  for (const ref of scope.refs) {
    const colon = ref.indexOf(':')
    ids.get(ref.slice(0, colon) as HootsuiteHistoryKind)!.add(ref.slice(colon + 1))
  }
  for (const [kind, keys] of ids) for (const chunk of jsonChunks([...keys].map(id => referenceDigest(kind + ':' + id)))) {
    fences.push({ sql: 'INSERT OR IGNORE INTO ik_d1_erased_targets(destination,identity) SELECT ?,value FROM json_each(?)',
      params: [hootsuiteHistoryDestination(kind), chunk] })
  }
  const checkpoint = (await redactionStatements(db)).map(toD1Sql)
  const authority = guard(eraseAuthority(ctx))
  await db.batch([authority, ...scope.guards, ...fences, ...checkpoint, { sql: 'DELETE FROM ik_d1_assertions' }].map(s => db.prepare(s.sql).bind(...s.params ?? [])))

  let records = 0
  for (const kind of scope.affectedKinds) {
    const keys = ids.get(kind)!
    const nativeIds = scope.native.filter(row => row.kind === kind).map(row => row.id)
    const native: D1Sql[] = jsonChunks(nativeIds).map(chunk => ({
      sql: 'DELETE FROM stump_hootsuite_history WHERE kind=? AND source_id IN (SELECT value FROM json_each(?))', params: [kind, chunk],
    }))
    native.push({ sql: 'DELETE FROM stump_import_summaries WHERE namespace=?', params: [historyNamespace(kind)] })
    const retired = await retireD1ImportCustody({
      target: { kind, id: '!erasure:' + erasureId },
      related: {
        source(record) {
          if (record.kind !== kind) return scope.lines.get(record.artifactHash)?.has(Number((record.payload as { line?: number }).line)) ?? false
          if (!keys.has(record.sourceId)) return false
          const profile = profileOf(historyParticipant((record.payload as { fields: HootsuiteFields }).fields))
          return !profile || scope.refs.has(profile)
        },
        original: (_bytes, artifact) => scope.lines.has(artifact.sha256),
      },
    }, native, context(ctx, kind), checkpoint)
    records += retired.recordsErased
  }
  return records
}
