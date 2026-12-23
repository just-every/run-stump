// The pictures an imported post had in the tool it came from. The export links
// to them, so each one is fetched onto the post after the import; until every
// one is there, the post does not go out (it would go out bare, and nobody
// would be told).

/** Media the import fetched carries this prefix, apart from what a person or agent attached. */
export const PICTURE_ID = 'imp_'
export interface ImportedPicture { url: string | null; type: string | null; alt: string | null; part?: number; state?: 'attached' | 'failed'; tries?: number; reason?: string }

/** The pictures the post had; an import from before they were fetched kept only the address of the first. */
export function importedPictures(options: Record<string, unknown> | null | undefined): ImportedPicture[] {
  if (Array.isArray(options?.pictures)) return options.pictures as ImportedPicture[]
  const media = options?.media as { photo?: unknown } | undefined
  return options?.imported_from === 'buffer' && typeof media?.photo === 'string' ? [{ url: media.photo, type: null, alt: null }] : []
}

/** The file name a fetched picture is kept under: what its address ends in, as written where its escapes are not valid ones. */
export function pictureName(url: string): string {
  const name = new URL(url).pathname.split('/').at(-1) || 'picture'
  try { return decodeURIComponent(name).slice(0, 200) } catch { return name.slice(0, 200) }
}

/** The post's options once somebody took a picture off on purpose, so the post no longer waits for it; null when nothing changes. `left` is how many it still holds. */
export function withoutPicture(options: Record<string, unknown> | null | undefined, name: string, left: number) {
  const pictures = importedPictures(options)
  if (pictures.length <= left) return null
  const named = pictures.findIndex(picture => picture.state === 'attached' && !!picture.url && pictureName(picture.url) === name), replaced = pictures.findIndex(picture => picture.state === 'failed')
  return { ...options, pictures: pictures.toSpliced(named >= 0 ? named : replaced >= 0 ? replaced : pictures.length - 1, 1) }
}

/** What stops the post while a picture it had is not on it. An image attached in its place counts. */
export function pictureFlag(options: Record<string, unknown> | null | undefined, attached: number) {
  const pictures = importedPictures(options), missing = pictures.length - attached
  if (missing <= 0) return null
  const left = pictures.filter(picture => picture.state !== 'attached').slice(0, missing)
  return { code: 'media_missing', blocking: true, missing, media: left.map(picture => ({ url: picture.url, type: picture.type, reason: picture.reason ?? null })),
    reason: `This post had ${pictures.length} ${pictures.length === 1 ? 'picture' : 'pictures'} in ${(options?.source_post as { from?: string } | undefined)?.from ?? 'Buffer'} and holds ${attached}. ${left.map(picture => picture.reason ?? 'It has not been fetched yet: an agent calls stump.data.import import_apply again with the same plan_id, a person opens Settings → Import.').join(' ')}` }
}
