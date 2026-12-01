import { toD1Sql } from '@runeditrun/rer/modules/erasure/fence'
import { redactionStatements } from '@runeditrun/rer/modules/portability/journal'
import { retireD1ImportCustody, type D1ImportContext, type D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { targetIdentity } from '../../modules/import-kit/src/d1/erasure-index.ts'
import { relatedSelection } from '../../modules/import-kit/src/d1/erasure-related.ts'
import { guard } from '../../modules/import-kit/src/d1/guards.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import type { SourceRecord } from '../../modules/import-kit/src/types.ts'
import type { ActionContext } from '../actions/types.ts'
import type { SproutPost } from '../lib/imports/sprout.ts'
import { SPROUT_DESTINATION, SPROUT_KIND, SPROUT_SOURCE, sproutBy, sproutTargets } from './sprout-targets.ts'

async function uploadsMention(db: D1Database, matches: (text: string) => boolean) {
  const uploads = await db.prepare('SELECT id FROM ik_door_uploads WHERE namespace=?').bind(SPROUT_SOURCE).all<{ id: string }>()
  for (const { id } of uploads.results) {
    const chunks = await db.prepare('SELECT base64 FROM ik_door_chunks WHERE upload_id=? ORDER BY ordinal').bind(id).all<{ base64: string }>()
    const decoder = new TextDecoder()
    const text = chunks.results.map(chunk => decoder.decode(Uint8Array.from(atob(chunk.base64), char => char.charCodeAt(0)), { stream: true })).join('')
    if (matches(text + decoder.decode())) return true
  }
  return false
}

/** Withdraw Sprout's import copies while keeping the native Ledger history. */
export async function eraseSproutCustody(ctx: ActionContext, id: string, mentions: (post: SproutPost) => boolean,
  attribution: (post: SproutPost, value: string) => boolean, original: (text: string) => boolean) {
  const db = ctx.db
  const bound = await db.prepare('SELECT 1 FROM ik_door_scopes WHERE destination=? LIMIT 1').bind(SPROUT_DESTINATION).first()
  if (!bound) return 0

  const { results } = await db.prepare("SELECT entry_id,value_json FROM stump_sprout_imports WHERE value_json<>'{}'").all<{ entry_id: string; value_json: string }>()
  const affected = new Set<string>()
  const native: D1Sql[] = [
    guard({ sql: "(SELECT COUNT(*) FROM stump_sprout_imports WHERE value_json<>'{}')=?", params: [results.length] }),
    ...jsonChunks(results).map(chunk => guard({
      sql: `NOT EXISTS(SELECT 1 FROM json_each(?) r WHERE NOT EXISTS(SELECT 1 FROM stump_sprout_imports i
        WHERE i.entry_id=json_extract(r.value,'$.entry_id') AND i.value_json=json_extract(r.value,'$.value_json')))`,
      params: [chunk],
    })),
  ]
  for (const row of results) {
    const post = JSON.parse(row.value_json) as SproutPost
    if (!mentions(post)) continue
    affected.add(row.entry_id)
    const author = post.author && !attribution(post, post.author) ? post.author : null
    const profile = attribution(post, post.profile) ? 'Erased profile' : post.profile
    if (author !== post.author || profile !== post.profile) native.push({
      sql: 'UPDATE stump_ledger SET by_label=? WHERE id=? AND legal_hold IS NULL',
      params: [sproutBy({ ...post, author, profile }), row.entry_id],
    })
    native.push({
      sql: "UPDATE stump_sprout_imports SET released=1,value_json='{}' WHERE entry_id=?",
      params: [row.entry_id],
    }, {
      sql: 'INSERT OR IGNORE INTO ik_d1_erased_targets(destination,identity) VALUES(?,?)',
      params: [SPROUT_DESTINATION, targetIdentity(SPROUT_DESTINATION, SPROUT_KIND, row.entry_id)],
    })
  }

  const related = {
    source(record: SourceRecord) {
      if (record.kind !== SPROUT_KIND) return false
      if (affected.has(record.sourceId)) return true
      const post = record.payload as unknown as SproutPost | null
      return typeof post?.profile === 'string' && mentions(post)
    },
    original: (bytes: Uint8Array) => original(new TextDecoder().decode(bytes)),
  }
  const storage: D1ImportContext = {
    destination: SPROUT_DESTINATION, namespace: 'erasure', mappingVersion: 'erasure',
    originalErasurePolicy: 'withdraw-affected-artifacts',
    storage: { database: db as never, targets: sproutTargets },
    authorization: {
      principalId: ctx.person.id,
      predicate: (_action, destination) => destination === SPROUT_DESTINATION
        ? { sql: "EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role IN ('owner','admin'))", params: [ctx.person.id] }
        : { sql: '0', params: [] },
    },
  }
  // Kit withdraws the destination's opaque files when a person is present.
  // An unrelated erasure should leave the owner's Sprout import review intact.
  if (!affected.size) {
    const selected = await relatedSelection(storage, related)
    if (!selected.identities.size && !selected.originals.size && !await uploadsMention(db, original)) return 0
  }
  const retired = await retireD1ImportCustody({
    target: { kind: SPROUT_KIND, id: `sprout-erasure:${id}` }, related,
  }, native, storage, (await redactionStatements(db)).map(toD1Sql))
  return retired.recordsErased
}
