export const GRAPH_VERSION = 'v27.0'
export const GRAPH_ORIGIN = 'https://graph.facebook.com'

export interface MetaAppKeys { clientId: string; clientSecret: string }

/** One token's calls to the Graph API: the app secret signs each as appsecret_proof. */
export interface MetaContext {
  fetch: typeof fetch
  accessToken: string
  appSecret: string
}

export type MetaErrorKind =
  | 'rate_limited' | 'day_limit' | 'auth_expired' | 'auth_revoked' | 'permission_denied' | 'blocked'
  | 'duplicate_content' | 'media_refused' | 'invalid_request' | 'not_found' | 'not_ready' | 'unknown_outcome' | 'server_error' | 'network_error'

export interface MetaError {
  kind: MetaErrorKind
  message: string
  code: number | null
  subcode: number | null
  /** The request may have taken effect although its answer did not arrive or did not say. */
  mayHaveApplied: boolean
  /** When Meta says the limit lifts, in ms; null when it does not say. */
  retryAt: number | null
}

export type MetaOutcome<T> = { ok: true; value: T } | { ok: false; error: MetaError }

/** A list read from Meta; `complete` is false when more of it was left unread. */
export type MetaList<T> = { ok: true; value: T[]; complete: boolean } | { ok: false; error: MetaError }

/** A post, media object or comment as it reads back from Meta. */
export interface MetaPost { id: string; url: string; text: string; createdAt: number | null }

/** What a post drew. Null is a count Meta did not give. */
export interface MetaCounts { likes: number | null; reposts: number | null; replies: number | null }

export interface MetaComment {
  id: string
  /** The comment this one answers; null when it answers the post itself. */
  parentId: string | null
  text: string
  createdAt: number | null
  /** Null where Meta keeps the author back from this app. */
  authorId: string | null
  authorName: string | null
}
