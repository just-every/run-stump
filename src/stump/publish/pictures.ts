import type { DueItem, Media, Picture } from './types.ts'

export const PICTURES = 'SELECT id,name,type,size,alt,sha256 FROM stump_media WHERE item_id=? ORDER BY created_at,id'
/** An item's pictures in the order they are sent, without their bytes. */
export const picturesOf = async (db: D1Database, itemId: string) => (await db.prepare(PICTURES).bind(itemId).all<Picture>()).results

/** The item with its pictures' bytes: to send it, and where a network's own check opens the files. */
export async function withBytes(db: D1Database, due: DueItem): Promise<DueItem<Media>> {
  if (!due.media.length) return { ...due, media: [] }
  const read = (await db.prepare('SELECT id,bytes FROM stump_media WHERE item_id=?').bind(due.id).all<{ id: string; bytes: ArrayBuffer | number[] }>()).results
  const bytes = new Map(read.map(row => [row.id, row.bytes instanceof ArrayBuffer ? new Uint8Array(row.bytes) : Uint8Array.from(row.bytes)]))
  return { ...due, media: due.media.map(picture => ({ ...picture, bytes: bytes.get(picture.id)! })) }
}
