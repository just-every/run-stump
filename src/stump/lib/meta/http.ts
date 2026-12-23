import { classifyMetaAnswer, metaUnanswered } from './errors.ts'
import { GRAPH_ORIGIN, GRAPH_VERSION, type MetaContext, type MetaError, type MetaList, type MetaOutcome } from './types.ts'

const TIMEOUT_MS = 30_000

export interface GraphRequest {
  method?: 'GET' | 'POST' | 'DELETE'
  path: string
  params?: Record<string, string | undefined>
  /** One picture sent with a POST as multipart form data. */
  file?: { field: string; name: string; type: string; bytes: Uint8Array }
  /** True where a lost answer could leave something public: the outcome is then unknown, not failed. */
  publishes?: boolean
}

/** appsecret_proof: HMAC-SHA256 of the token by the app secret (docs/graph-api/guides/secure-requests). */
export async function appSecretProof(token: string, appSecret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** One request to the Graph API, unsigned: the login endpoints carry the app's own keys. */
export async function graphFetch<T>(fetcher: typeof fetch, request: GraphRequest): Promise<MetaOutcome<T>> {
  const { method = 'GET', publishes = false } = request, url = new URL(`${GRAPH_ORIGIN}/${GRAPH_VERSION}/${request.path}`)
  const params = Object.entries(request.params ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)
  let body: BodyInit | undefined
  if (method === 'GET') for (const [name, value] of params) url.searchParams.set(name, value)
  else if (request.file) {
    const form = new FormData()
    for (const [name, value] of params) form.set(name, value)
    form.set(request.file.field, new Blob([new Uint8Array(request.file.bytes)], { type: request.file.type }), request.file.name)
    body = form
  } else body = new URLSearchParams(params)
  try {
    const response = await fetcher(url, { method, headers: { accept: 'application/json' }, ...(body ? { body } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) })
    const text = await response.text()
    let answer: unknown = null
    try { answer = JSON.parse(text) } catch { /* classified below as an answer that says nothing */ }
    if (!response.ok || answer === null || typeof answer === 'object' && 'error' in answer) return { ok: false, error: classifyMetaAnswer(response.status, response.headers, answer, publishes) }
    return { ok: true, value: answer as T }
  } catch (error) {
    return { ok: false, error: metaUnanswered(publishes, error) }
  }
}

/** One request as the connected Page. */
export async function graph<T>(ctx: MetaContext, request: GraphRequest): Promise<MetaOutcome<T>> {
  return graphFetch<T>(ctx.fetch, { ...request, params: { ...request.params, access_token: ctx.accessToken, appsecret_proof: await appSecretProof(ctx.accessToken, ctx.appSecret) } })
}

/** An answer that came back in another shape than Meta documents: after a send its outcome is open, else it is a moment's trouble. */
const odd = (writes: boolean): MetaError => ({ kind: writes ? 'unknown_outcome' : 'server_error', code: null, subcode: null, mayHaveApplied: writes, retryAt: null,
  message: 'Meta gave an answer Stump cannot read.' })

/** The id a request that makes something answers with. */
export async function graphId(ctx: MetaContext, request: GraphRequest, pick: (value: Record<string, unknown>) => unknown = value => value.id): Promise<MetaOutcome<string>> {
  const answer = await graph<Record<string, unknown>>(ctx, request)
  if (!answer.ok) return answer
  const id = pick(answer.value)
  return typeof id === 'string' && id ? { ok: true, value: id } : { ok: false, error: odd(request.publishes === true) }
}

/** One post or comment read by its id. An answer that does not name it says nothing about it. */
export async function graphOne<T extends { id: string }>(ctx: MetaContext, id: string, fields: string): Promise<MetaOutcome<T>> {
  const answer = await graph<T>(ctx, { path: id, params: { fields } })
  return answer.ok && !metaText(answer.value.id) ? { ok: false, error: odd(false) } : answer
}

/** The rows of a list that have an id, and whether that is all of them. */
export function rowsOf<T extends { id: string }>(data: unknown): { rows: T[]; whole: boolean } {
  const all = Array.isArray(data) ? data as unknown[] : [], rows = all.filter((row): row is T => typeof (row as T | null)?.id === 'string' && (row as T).id !== '')
  return { rows, whole: rows.length === all.length }
}

/** Words as Meta gave them, or null when it gave something else. */
export const metaText = (value: unknown): string | null => typeof value === 'string' ? value : null

/**
 * Reads a paged list to its end, to the page `enough` accepts, or to `pages` pages. `complete` says whether it got
 * there with every row readable. A page that fails or is no list fails the read: a part is never passed off as the whole.
 */
export async function graphPages<T extends { id: string }>(ctx: MetaContext, request: GraphRequest, pages: number, enough: (page: T[]) => boolean = () => false): Promise<MetaList<T>> {
  const items: T[] = []
  let after: string | undefined, every = true
  for (let page = 0; page < pages; page++) {
    const answer = await graph<{ data?: unknown; paging?: { cursors?: { after?: string }; next?: string } }>(ctx, { ...request, params: { ...request.params, after } })
    if (!answer.ok) return answer
    const { data, paging } = answer.value, { rows, whole } = rowsOf<T>(data)
    if (!Array.isArray(data)) return { ok: false, error: odd(false) }
    every &&= whole
    items.push(...rows)
    if (!paging?.next || enough(rows)) return { ok: true, value: items, complete: every }
    after = paging.cursors?.after
    if (!after) break
  }
  return { ok: true, value: items, complete: false }
}

/** How far back a list of an account's posts is read when it has to reach a certain time. */
const PAGES_BACK = 10
/** An account's posts, newest first: the newest 100, or every one back to `since`. */
export const graphPostsSince = <T extends { id: string }>(ctx: MetaContext, request: GraphRequest, since: number | null, timeOf: (row: T) => number | null) =>
  graphPages<T>(ctx, { ...request, params: { ...request.params, limit: '100' } }, since === null ? 1 : PAGES_BACK, since === null ? undefined : page => page.some(row => (timeOf(row) ?? since) < since))

/** Meta writes times as 2026-12-22T08:00:00+0000. */
export const metaTime = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN
  return Number.isFinite(at) ? at : null
}

export const metaCount = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
