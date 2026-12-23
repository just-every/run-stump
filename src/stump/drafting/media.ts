import { refuse } from '../actions/refusals.ts'

import { IMAGE_MAX_BYTES, IMAGE_TYPES } from './image-limits.ts'

// base64 takes more than an image may weigh, so that one over the limit is answered with its size and the limit.
export const imageFile = {
  type: 'object', additionalProperties: false, required: ['name', 'type', 'base64'],
  properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, type: { enum: IMAGE_TYPES }, base64: { type: 'string', minLength: 4, maxLength: 8_000_000, description: `At most ${IMAGE_MAX_BYTES} bytes once decoded. Resize a larger picture first.` } },
}
export const imageAlt = { type: 'string', maxLength: 2000 }

export interface ImageSummary { id: string; name: string; type: string; size: number; alt: string | null; sha256: string }

/** An image's bytes as base64, in steps a call can take as arguments. */
export function imageBase64(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

export async function readImage(upload: unknown, altText: unknown) {
  const file = upload as { name: string; type: string; base64: string }
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0)) } catch { refuse('invalid_arguments', { field: 'file.base64' }) }
  if (!bytes.byteLength) refuse('invalid_arguments', { field: 'file.base64' })
  if (bytes.byteLength > IMAGE_MAX_BYTES) refuse('media_too_large', { size: bytes.byteLength, limit: IMAGE_MAX_BYTES })
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return { name: file.name, type: file.type, size: bytes.byteLength, bytes, sha256, alt: typeof altText === 'string' ? altText.trim() || null : null }
}
