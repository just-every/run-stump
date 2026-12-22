/**
 * The signed_request Meta posts when a person removes the app or asks for deletion:
 * base64url(signature) "." base64url(payload), signed over the encoded payload by the app secret.
 * Source, read 22 Dec 2026: https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback
 */
const bytes = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))

/** `issuedAt` is in ms, to the second Meta gives. */
export interface SignedRequest { userId: string; issuedAt: number }

/** The app-scoped user id the request names and when Meta made it, or null when Meta did not sign it with this secret. */
export async function openSignedRequest(signed: string, appSecret: string): Promise<SignedRequest | null> {
  const [signature, payload, extra] = signed.split('.')
  if (!signature || !payload || extra !== undefined) return null
  try {
    const enc = new TextEncoder(), key = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
    if (!await crypto.subtle.verify('HMAC', key, bytes(signature), enc.encode(payload))) return null
    const data = JSON.parse(new TextDecoder().decode(bytes(payload))) as { algorithm?: unknown; user_id?: unknown; issued_at?: unknown }
    if (String(data.algorithm).toUpperCase() !== 'HMAC-SHA256' || typeof data.issued_at !== 'number') return null
    return typeof data.user_id === 'string' || typeof data.user_id === 'number' ? { userId: String(data.user_id), issuedAt: data.issued_at * 1000 } : null
  } catch { return null }
}
