export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** Leave room for metadata in D1's 2 MB row limit. */
export const IMAGE_LIMIT = 1_900_000
export const RIGHTS = ['company', 'licensed', 'third_party'] as const

export interface ImageDetails {
  alt: string | null
  rights: typeof RIGHTS[number] | null
  rights_note: string | null
}

export interface Image extends ImageDetails {
  id: string
  name: string
  type: string
  size: number
}

export const IMAGE_FIELDS = 'm.id,m.name,m.type,m.size,m.alt,m.rights,m.rights_note'
export const ITEM_IMAGES = 'FROM stump_item_media a JOIN stump_media m ON m.id=a.media_id WHERE a.item_id=? ORDER BY a.attached_at,m.id'

export function itemImages(db: D1Database, itemId: string) {
  return db.prepare(`SELECT ${IMAGE_FIELDS} ${ITEM_IMAGES}`).bind(itemId)
}

export function imageFlags(image: Image) {
  const about = { blocking: true, media_id: image.id, name: image.name, type: image.type }
  return [
    ...(!image.alt?.trim() ? [{ ...about, code: 'alt_text_missing' }] : []),
    ...(!image.rights ? [{ ...about, code: 'media_rights_missing' }]
      : image.rights === 'licensed' && !image.rights_note?.trim() ? [{ ...about, code: 'media_license_source_missing' }]
      : image.rights === 'third_party' && !image.rights_note?.trim() ? [{ ...about, code: 'media_permission_missing' }]
      : []),
  ]
}
