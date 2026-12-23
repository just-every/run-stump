// Fetches the pictures of imported posts from where the old tool keeps them and
// puts them on the posts, a few per call, before that tool is switched off. Each
// address comes from a file, so it is read as any address a person names
// (publicFetch). A picture that cannot come across is named with its reason.
import type { D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import type { StumpEnv } from '../env.ts'
import { recheckItems } from '../data/recheck.ts'
import { IMAGE_MAX_BYTES } from '../drafting/image-limits.ts'
import { importedPictures, PICTURE_ID, type ImportedPicture } from '../drafting/imported-pictures.ts'
import { AnswerTooLargeError, NotPublicError, publicFetch } from '../net/fetch.ts'

/** Pictures one call fetches, and how often a picture whose server did not answer is asked. */
const PER_CALL = 8, TRIES = 3
const REPLACE = 'Attach a copy with stump.items.media attach, or discard this post (stump.drafts.revise discard) and write it again without it.'
export interface PictureStatus { attached: number; waiting: number; failed: Array<{ item_id: string; url: string | null; reason: string }> }

const hex = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map(byte => byte.toString(16).padStart(2, '0')).join('')
/** The image type its own first bytes show; a storage server's content type is often only "octet-stream". */
function imageType(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 12))
  return head.startsWith('\u0089PNG') ? 'image/png' : head.startsWith('\u00ff\u00d8\u00ff') ? 'image/jpeg' : head.startsWith('GIF8') ? 'image/gif' : head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : null
}
/** The file name an address ends in, as written where its escapes are not valid ones. */
function nameOf(url: string): string {
  const name = new URL(url).pathname.split('/').at(-1) || 'picture'
  try { return decodeURIComponent(name).slice(0, 200) } catch { return name.slice(0, 200) }
}
type Fetched = { bytes: Uint8Array; type: string } | { reason: string; again?: boolean }

async function fetchOne(env: StumpEnv, picture: ImportedPicture): Promise<Fetched> {
  if (picture.part) return { reason: `It belongs to part ${picture.part} of the thread, and Stump puts pictures on the first part only. ${REPLACE}` }
  if (!picture.url) return { reason: `The file gave no address for it. ${REPLACE}` }
  if (/^(video|document|application)/.test(picture.type ?? '')) return { reason: `It is a ${/^video/.test(picture.type!) ? 'video' : 'document'}, and Stump posts images only. Have a person post this one by hand, or discard it (stump.drafts.revise discard) and write it again without the ${/^video/.test(picture.type!) ? 'video' : 'document'}.` }
  try {
    const response = await publicFetch(env, fetch, { maxBytes: IMAGE_MAX_BYTES, httpsOnly: true })(picture.url, { headers: { accept: 'image/*' }, signal: AbortSignal.timeout(15_000) })
    if (!response.ok) {
      await response.body?.cancel()
      return { reason: `Its address answered HTTP ${response.status}. ${REPLACE}`, again: response.status === 429 || response.status >= 500 }
    }
    const bytes = new Uint8Array(await response.arrayBuffer()), type = imageType(bytes)
    return type ? { bytes, type } : { reason: `Its address did not answer with a PNG, JPEG, GIF or WebP image. ${REPLACE}` }
  } catch (error) {
    if (error instanceof AnswerTooLargeError) return { reason: `It is larger than Stump's ${IMAGE_MAX_BYTES} byte limit. Attach a smaller copy with stump.items.media attach: ${picture.url}` }
    if (error instanceof NotPublicError) return { reason: `Its address is not an https address on the public web. ${REPLACE}` }
    return { reason: `Its address did not answer. ${REPLACE}`, again: true }
  }
}

/**
 * Fetches the next few waiting pictures onto their posts, checks those posts again, and answers where every picture stands.
 * Whoever runs the import must still be allowed to when each post's pictures are read and written; the rest wait. Without an authority it only answers.
 */
export async function fetchPictures(env: StumpEnv, now: number, authority: D1Sql | null): Promise<PictureStatus> {
  const db = env.DB, allowed = authority?.sql ?? '0', values = authority?.params ?? []
  // A released post that a later file changed waits for its pictures again; one released before Stump fetched pictures is left as it was approved.
  const rows = (await db.prepare(`SELECT n.id,n.revision,n.state,n.scheduled_by IS NOT NULL AND n.state IN ('scheduled','paused','held') AS agreed,n.person_id,n.options,n.created_at,(SELECT COUNT(*) FROM stump_media m WHERE m.item_id=n.id) AS held FROM stump_items n JOIN stump_buffer_imports i ON i.kind='item' AND i.native_id=n.id
    WHERE json_type(n.options,'$.pictures')='array' AND n.state IN ('paused','draft','held','ready','scheduled') OR json_type(n.options,'$.media.photo')='text' AND n.state IN ('paused','draft','held')
    ORDER BY n.scheduled_at IS NULL,n.scheduled_at,n.id`)
    .all<{ id: string; revision: number; state: string; agreed: number; person_id: string; options: string; created_at: number; held: number }>()).results
  const status: PictureStatus = { attached: 0, waiting: 0, failed: [] }, touched: string[] = []
  let budget = authority ? PER_CALL : 0
  for (const row of rows) {
    const options = JSON.parse(row.options) as Record<string, unknown>
    let pictures = importedPictures(options)
    // Someone put their own image in its place and the post was scheduled so: it goes out as it was agreed.
    if (row.agreed && row.held >= pictures.length) { status.attached += pictures.filter(picture => picture.state === 'attached').length; continue }
    if (budget > 0 && pictures.some(picture => !picture.state) && !await db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...values).first()) budget = 0
    if (budget > 0 && pictures.some(picture => !picture.state)) {
      const got = await Promise.all(pictures.map(picture => picture.state || budget-- <= 0 ? null : fetchOne(env, picture)))
      const inserts: D1PreparedStatement[] = []
      const next: ImportedPicture[] = []
      for (const [index, picture] of pictures.entries()) {
        const result = got[index]
        if (!result) { next.push(picture); continue }
        if ('reason' in result) {
          const tries = (picture.tries ?? 0) + 1
          next.push(result.again && tries < TRIES ? { ...picture, tries } : { ...picture, state: 'failed', reason: result.reason })
          continue
        }
        const sha256 = await hex(result.bytes), id = PICTURE_ID + (await hex(new TextEncoder().encode(`${row.id}|${index}|${picture.url}`))).slice(0, 32)
        // Pictures keep the order they had, whichever call brought each: the send reads them by time, then id.
        inserts.push(db.prepare(`INSERT INTO stump_media(id,item_id,name,type,size,sha256,bytes,alt,created_by,created_at)
          SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND options=?) AND (${allowed}) ON CONFLICT(id) DO NOTHING`)
          .bind(id, row.id, nameOf(picture.url!), result.type, result.bytes.byteLength, sha256, result.bytes, picture.alt, row.person_id, row.created_at + index, row.id, row.revision, row.state, row.options, ...values))
        next.push({ ...picture, state: 'attached' })
      }
      const saved = await db.batch([...inserts, db.prepare(`UPDATE stump_items SET options=? WHERE id=? AND revision=? AND state=? AND options=? AND (${allowed})`).bind(JSON.stringify({ ...options, pictures: next }), row.id, row.revision, row.state, row.options, ...values),
        // Whoever signed the post off had not seen these pictures, so it asks for sign-off again.
        ...(inserts.length ? [db.prepare('DELETE FROM stump_item_signoff WHERE item_id=? AND changes()=1').bind(row.id)] : [])])
      if (saved[inserts.length]!.meta.changes) { pictures = next; touched.push(row.id) }
    }
    status.attached += pictures.filter(picture => picture.state === 'attached').length
    status.waiting += pictures.filter(picture => !picture.state).length
    // An image someone attached in its place settles a picture that could not come across.
    if (row.held < pictures.length) for (const picture of pictures) if (picture.state === 'failed') status.failed.push({ item_id: row.id, url: picture.url, reason: picture.reason! })
  }
  await recheckItems(db, touched, now)
  return status
}
