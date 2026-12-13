import type { ActionContext } from '../actions/types.ts'
import { IMAGE_TYPES } from '../drafting/image-limits.ts'
import { refusal } from '../http/person.ts'
import { readHandoff } from './model.ts'
import { one } from './view.ts'

export async function checkedAsset(ctx: ActionContext, handoffId: string, assetId: string, briefRevision: string | null, itemRevision: string | null) {
  const row = await readHandoff(ctx.db, handoffId)
  if (!row || row.person_id !== ctx.person.id || ctx.person.role === 'viewer') return refusal('not_found')
  const detail = await one(ctx, handoffId)
  if (String(detail.revision) !== briefRevision || detail.checked_revision === null || String(detail.checked_revision) !== itemRevision) {
    return refusal('revision_conflict', { reason: 'This checked pack was withdrawn. Reopen the hand-off before posting.' })
  }
  const asset = await ctx.db.prepare(`SELECT m.name,m.type,m.bytes FROM stump_media m
    JOIN stump_items i ON i.id=m.item_id JOIN stump_handoffs h ON h.item_id=i.id
    WHERE m.id=? AND h.id=? AND h.person_id=? AND h.revision=? AND h.state='open' AND i.revision=? AND i.state IN ('draft','ready','held')`)
    .bind(assetId, row.id, ctx.person.id, detail.revision, detail.checked_revision)
    .first<{ name: string; type: string; bytes: ArrayBuffer | number[] }>()
  if (!asset || !IMAGE_TYPES.includes(asset.type)) return refusal('not_found')
  const name = new TextDecoder().decode(new TextEncoder().encode(asset.name))
  const filename = encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16))
  const bytes = asset.bytes instanceof ArrayBuffer ? asset.bytes : Uint8Array.from(asset.bytes)
  return new Response(bytes, {
    headers: {
      'content-type': asset.type, 'content-disposition': "attachment; filename*=UTF-8''" + filename,
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    },
  })
}
