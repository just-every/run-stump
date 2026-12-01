import { refuse } from '../actions/refusals.ts'

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** A D1 row holds about 2 MB. */
export const IMAGE_MAX_BYTES = 1_900_000
export const imageFile = {
  type: 'object', additionalProperties: false, required: ['name', 'type', 'base64'],
  properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, type: { enum: IMAGE_TYPES }, base64: { type: 'string', minLength: 4, maxLength: 2_600_000 } },
}
export const imageAlt = { type: 'string', maxLength: 2000 }

export interface ImageSummary { id: string; name: string; type: string; size: number; alt: string | null }

export async function readImage(upload: unknown, altText: unknown) {
  const file = upload as { name: string; type: string; base64: string }
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0)) } catch { refuse('invalid_arguments', { field: 'file.base64' }) }
  if (!bytes.byteLength) refuse('invalid_arguments', { field: 'file.base64' })
  if (bytes.byteLength > IMAGE_MAX_BYTES) refuse('media_too_large', { size: bytes.byteLength, limit: IMAGE_MAX_BYTES })
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return { name: file.name, type: file.type, size: bytes.byteLength, bytes, sha256, alt: typeof altText === 'string' ? altText.trim() || null : null }
}
