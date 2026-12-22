import { classifyMetaAnswer, metaUnanswered } from './errors.ts'
import { GRAPH_ORIGIN, GRAPH_VERSION, type MetaContext, type MetaList, type MetaOutcome } from './types.ts'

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

/**
 * Reads a paged list to its end, to the page `enough` accepts, or to `pages` pages. `complete` says whether it got
 * there. A later page that fails fails the read: a part is never passed off as the whole.
 */
export async function graphPages<T>(ctx: MetaContext, request: GraphRequest, pages: number, enough: (page: T[]) => boolean = () => false): Promise<MetaList<T>> {
  const items: T[] = []
  let after: string | undefined
  for (let page = 0; page < pages; page++) {
    const answer = await graph<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(ctx, { ...request, params: { ...request.params, after } })
    if (!answer.ok) return answer
    const rows = answer.value.data ?? [], { paging } = answer.value
    items.push(...rows)
    if (!paging?.next || enough(rows)) return { ok: true, value: items, complete: true }
    after = paging.cursors?.after
    if (!after) break
  }
  return { ok: true, value: items, complete: false }
}

/** How far back a list of an account's posts is read when it has to reach a certain time. */
const PAGES_BACK = 10
/** An account's posts, newest first: the newest 100, or every one back to `since`. */
export const graphPostsSince = <T>(ctx: MetaContext, request: GraphRequest, since: number | null, timeOf: (row: T) => number | null) =>
  graphPages<T>(ctx, { ...request, params: { ...request.params, limit: '100' } }, since === null ? 1 : PAGES_BACK, since === null ? undefined : page => page.some(row => (timeOf(row) ?? since) < since))

/** Meta writes times as 2026-12-22T08:00:00+0000. */
export const metaTime = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN
  return Number.isFinite(at) ? at : null
}

export const metaCount = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
