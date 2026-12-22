/**
 * Meta's error answers.
 *
 * Sources, read 22 Dec 2026:
 *   https://developers.facebook.com/docs/graph-api/guides/error-handling
 *   https://developers.facebook.com/docs/graph-api/overview/rate-limiting
 *   https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes
 * Meta documents error.code and error_subcode, not the HTTP status, so those decide.
 */
import type { MetaError, MetaErrorKind } from './types.ts'

interface Envelope { error?: { message?: unknown; code?: unknown; error_subcode?: unknown; error_user_title?: unknown; error_user_msg?: unknown } }

const RATE_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002])
/** Instagram's subcodes for a picture, a caption or a carousel it will not take. */
const MEDIA_SUBCODES = new Set([2207003, 2207004, 2207005, 2207009, 2207010, 2207028, 2207040, 2207052])
const HOUR = 3_600_000

const integer = (value: unknown) => typeof value === 'number' && Number.isInteger(value) ? value : null

function kindOf(code: number | null, subcode: number | null): MetaErrorKind {
  if (subcode === 2207042) return 'day_limit'
  if (subcode === 2207051 || code === 368) return 'blocked'
  if (subcode === 2207027) return 'not_ready'
  if (subcode === 2207006 || subcode === 2207008 || subcode === 2207020) return 'not_found'
  if (subcode !== null && MEDIA_SUBCODES.has(subcode) || code === 324) return 'media_refused'
  if (code !== null && RATE_CODES.has(code)) return 'rate_limited'
  if (code === 190 || code === 102) return subcode === 463 ? 'auth_expired' : 'auth_revoked'
  if (code === 10 || code !== null && code >= 200 && code <= 299) return 'permission_denied'
  if (code === 506) return 'duplicate_content'
  // Meta gives this one answer both for an object that is gone and for one this token may not see.
  if (code === 100 && subcode === 33) return 'not_found'
  if (code === 1 || code === 2 || code === -1) return 'server_error'
  return 'invalid_request'
}

/** When the limit lifts: Meta's own estimate in minutes, else an hour, the window its limits are counted in. */
function regainAt(headers: Headers, now: number): number {
  let minutes = 0
  try {
    const usage = JSON.parse(headers.get('x-business-use-case-usage') ?? '{}') as Record<string, Array<{ estimated_time_to_regain_access?: unknown }>>
    for (const entries of Object.values(usage)) for (const entry of entries) minutes = Math.max(minutes, Number(entry?.estimated_time_to_regain_access) || 0)
  } catch { /* no estimate in the header */ }
  return now + (minutes > 0 ? minutes * 60_000 : HOUR)
}

/** Reads a refusal. `writes` is true for a request that publishes: Meta's own server errors then leave the outcome open. */
export function classifyMetaAnswer(status: number, headers: Headers, body: unknown, writes: boolean, now = Date.now()): MetaError {
  const error = (body as Envelope | null)?.error
  if (!error || typeof error !== 'object') {
    return { kind: writes ? 'unknown_outcome' : 'server_error', code: null, subcode: null, mayHaveApplied: writes, retryAt: null,
      message: `Meta answered ${status} without saying what happened.` }
  }
  const code = integer(error.code), subcode = integer(error.error_subcode), kind = kindOf(code, subcode)
  const said = [error.error_user_title, error.error_user_msg].filter((part): part is string => typeof part === 'string' && part.trim() !== '').join(': ')
  const message = said || (typeof error.message === 'string' && error.message.trim() ? error.message : `Meta refused the request with code ${code ?? 'unknown'}.`)
  const open = writes && kind === 'server_error'
  return { kind: open ? 'unknown_outcome' : kind, code, subcode, message: message.slice(0, 500), mayHaveApplied: open,
    retryAt: kind === 'rate_limited' ? regainAt(headers, now) : null }
}

/** The request left and no answer came back. */
export const metaUnanswered = (writes: boolean, cause: unknown): MetaError => ({
  kind: writes ? 'unknown_outcome' : 'network_error', code: null, subcode: null, mayHaveApplied: writes, retryAt: null,
  message: cause instanceof Error && cause.name === 'TimeoutError' ? 'Meta did not answer in time.' : 'Meta could not be reached or its answer was lost.',
})

export const metaRefusal = (kind: MetaErrorKind, message: string): MetaError => ({ kind, message, code: null, subcode: null, mayHaveApplied: false, retryAt: null })
