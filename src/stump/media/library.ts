import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { loadBrand } from '../drafting/check.ts'
import { mayWrite, NOT_EDITABLE, prepareSave, readItem as readDraft } from '../drafting/items.ts'
import { parse, type Row } from '../drafting/records.ts'
import { EDITORS } from '../people/roles.ts'
import { itemView, readItem } from '../publish/items.ts'
import { IMAGE_FIELDS, IMAGE_LIMIT, itemImages, type Image, type ImageDetails } from './store.ts'

interface Asset extends Image {
  item_id: string | null
  sha256: string
  created_by: string
  version: string
}

export async function imageAsset(db: D1Database, id: string) {
  const image = await db.prepare(`SELECT ${IMAGE_FIELDS},m.item_id,m.sha256,m.created_by,m.version FROM stump_media m WHERE m.id=?`).bind(id).first<Asset>()
  if (!image) refuse('not_found', { media_id: id })
  return image
}

function describe(image: Asset) {
  const { version: _version, created_by: _creator, ...details } = image
  return details
}

export async function listImages(db: D1Database, offset: number) {
  const items = (await db.prepare(`SELECT ${IMAGE_FIELDS} FROM stump_media m ORDER BY m.created_at DESC,m.id LIMIT 51 OFFSET ?`).bind(offset).all<Image>()).results
  return { items: items.slice(0, 50), next_offset: items.length > 50 ? offset + 50 : null }
}

export async function imageUsage(db: D1Database, mediaId: string) {
  const [image, [items, entries]] = await Promise.all([
    imageAsset(db, mediaId),
    db.batch([
      db.prepare(`SELECT i.id,i.master_id,i.network,i.state,i.text,i.parts FROM stump_item_media a
        JOIN stump_items i ON i.id=a.item_id WHERE a.media_id=? ORDER BY a.attached_at,i.id`).bind(mediaId),
      db.prepare(`SELECT l.id,l.item_id,l.state,l.network,l.url FROM stump_ledger_media a
        JOIN stump_ledger l ON l.id=a.ledger_id WHERE a.media_id=? ORDER BY l.posted_at,l.id`).bind(mediaId),
    ]),
  ])
  return { media: describe(image), items: items!.results, ledger_entries: entries!.results }
}

function imageDetails(args: Args): ImageDetails {
  return {
    alt: typeof args.alt === 'string' ? args.alt.trim() || null : null,
    rights: (args.rights as ImageDetails['rights']) ?? null,
    rights_note: typeof args.rights_note === 'string' ? args.rights_note.trim() || null : null,
  }
}

async function upload(args: Args, ctx: ActionContext, itemId: string | null) {
  const file = args.file as { name: string; type: string; base64: string }
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0)) } catch { refuse('invalid_arguments', { field: 'file.base64' }) }
  if (!bytes.byteLength) refuse('invalid_arguments', { field: 'file.base64' })
  if (bytes.byteLength > IMAGE_LIMIT) refuse('media_too_large', { size: bytes.byteLength, limit: IMAGE_LIMIT })
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
  const image: Asset = { id: crypto.randomUUID(), item_id: itemId, name: file.name, type: file.type, size: bytes.byteLength,
    sha256: sha, created_by: ctx.person.id, version: crypto.randomUUID(), ...imageDetails(args) }
  const insertion = `INSERT INTO stump_media(id,item_id,name,type,size,sha256,bytes,alt,rights,rights_note,created_by,created_at,version)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?`
  const values = [image.id, itemId, image.name, image.type, image.size, sha, bytes, image.alt, image.rights, image.rights_note, image.created_by, ctx.now(), image.version]
  return { image, insertion, values }
}

export async function uploadImage(args: Args, ctx: ActionContext) {
  const { image, insertion, values } = await upload(args, ctx, null)
  await ctx.db.prepare(insertion).bind(...values).run()
  return { media: describe(image) }
}

const rowGuard = 'EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=?)'
const editable = (row: Row) => !NOT_EDITABLE.some(state => state === row.state)

async function saveMedia(ctx: ActionContext, row: Row, media: Image[], reason: string, mediaWrite: { id: string; version: string }) {
  return prepareSave(ctx, await loadBrand(ctx.db), row, {
    text: (row.text as string | null) ?? null, parts: parse<string[] | null>(row.parts, null), media, mediaWrite,
  }, reason)
}

async function savedItem(ctx: ActionContext, id: string, revision: number) {
  ctx.emit('item.saved', `stump://items/${id}`, { revision })
  return itemView(ctx.db, (await readItem(ctx.db, id))!)
}

export async function attachImage(args: Args, ctx: ActionContext, existing: boolean) {
  const itemId = String(args.item_id)
  const row = await readDraft(ctx, itemId)
  mayWrite(ctx, row.person_id)
  if (!editable(row)) refuse('not_editable', { item_id: row.id, state: row.state })
  const fresh = existing ? null : await upload(args, ctx, itemId)
  const image = fresh?.image ?? await imageAsset(ctx.db, String(args.media_id))
  const images = (await itemImages(ctx.db, itemId).all<Image>()).results
  const media = { ...describe(image), item_id: itemId }
  if (images.some(item => item.id === image.id)) return { media, item: await itemView(ctx.db, (await readItem(ctx.db, itemId))!) }

  const saved = await saveMedia(ctx, row, [...images, image], 'image attached', image)
  const statements = [
    ...(fresh ? [ctx.db.prepare(`${fresh.insertion} WHERE ${rowGuard}`).bind(...fresh.values, row.id, row.revision, row.state)] : []),
    ctx.db.prepare(`INSERT INTO stump_item_media(item_id,media_id,attached_at)
      SELECT ?,?,? WHERE ${rowGuard} AND EXISTS(SELECT 1 FROM stump_media WHERE id=? AND version=?)`)
      .bind(itemId, image.id, ctx.now(), row.id, row.revision, row.state, image.id, image.version),
    ...saved.statements,
  ]
  const written = await ctx.db.batch(statements)
  if (!written[fresh ? 1 : 0]!.meta.changes) refuse('revision_conflict', { item_id: itemId, current_revision: (await readItem(ctx.db, itemId))?.revision ?? null })
  return { media, item: await savedItem(ctx, itemId, saved.revision) }
}

export async function updateImage(args: Args, ctx: ActionContext, altOnly: boolean) {
  const image = await imageAsset(ctx.db, String(args.media_id))
  const rows = (await ctx.db.prepare(`SELECT i.* FROM stump_item_media a JOIN stump_items i ON i.id=a.item_id
    WHERE a.media_id=? AND i.state NOT IN ('posted','cancelled')`).bind(image.id).all<Row>()).results
  const ownsInlineDraft = rows.some(row => row.id === image.item_id && row.person_id === ctx.person.id)
  if (!EDITORS.includes(ctx.person.role) && (
    (image.created_by !== ctx.person.id && !ownsInlineDraft) || rows.some(row => row.person_id !== ctx.person.id)
  )) {
    refuse('forbidden', { media_id: image.id })
  }
  const inFlight = rows.find(row => !editable(row))
  if (inFlight) refuse('not_editable', { media_id: image.id, item_id: inFlight.id, state: inFlight.state })

  const details = imageDetails(args)
  const next = { ...image, ...(altOnly ? { alt: details.alt } : details), version: crypto.randomUUID() }
  if (image.alt === next.alt && image.rights === next.rights && image.rights_note === next.rights_note) return { media: describe(image) }

  // Compare every affected item once, inside the same batch as the asset and
  // item revisions. New attachments or a concurrent approval force a retry.
  const expected = JSON.stringify(rows.map(row => [row.id, row.revision, row.state]))
  const current = `FROM stump_item_media a JOIN stump_items i ON i.id=a.item_id`
  const active = `a.media_id=? AND i.state NOT IN ('posted','cancelled')`
  const update = ctx.db.prepare(`UPDATE stump_media SET alt=?,rights=?,rights_note=?,version=? WHERE id=? AND version=?
    AND (SELECT COUNT(*) ${current} WHERE ${active})=?
    AND NOT EXISTS(SELECT 1 ${current} WHERE ${active} AND NOT EXISTS(
      SELECT 1 FROM json_each(?) e WHERE json_extract(e.value,'$[0]')=i.id
        AND json_extract(e.value,'$[1]')=i.revision AND json_extract(e.value,'$[2]')=i.state))`)
    .bind(next.alt, next.rights, next.rights_note, next.version, image.id, image.version, image.id, rows.length, image.id, expected)
  const edits = []
  const brand = rows.length ? await loadBrand(ctx.db) : null
  for (const row of rows) {
    const images = (await itemImages(ctx.db, String(row.id)).all<Image>()).results
    edits.push(await prepareSave(ctx, brand!, row, {
      text: (row.text as string | null) ?? null, parts: parse<string[] | null>(row.parts, null),
      media: images.map(item => item.id === image.id ? next : item), mediaWrite: next,
    }, 'image details changed'))
  }
  const [written] = await ctx.db.batch([update, ...edits.flatMap(edit => edit.statements)])
  if (!written!.meta.changes) refuse('revision_conflict', { media_id: image.id })
  for (const [index, row] of rows.entries()) ctx.emit('item.saved', `stump://items/${String(row.id)}`, { revision: edits[index]!.revision })
  const legacyItem = image.item_id && rows.some(row => row.id === image.item_id) ? await readItem(ctx.db, image.item_id) : null
  return { media: describe(next), ...(legacyItem ? { item: await itemView(ctx.db, legacyItem) } : {}) }
}
