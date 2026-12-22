/**
 * Signing in through the company's own Meta app.
 *
 * Sources, read 22 Dec 2026:
 *   https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow
 *   https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived
 *   https://developers.facebook.com/documentation/facebook-login/auth-vs-data
 *   https://developers.facebook.com/documentation/facebook-login/guides/permissions/request-revoke
 *   https://developers.facebook.com/docs/graph-api/reference/debug_token
 *   https://developers.facebook.com/documentation/development/permissions
 */
import { graph, graphFetch, graphPages, metaCount } from './http.ts'
import { GRAPH_VERSION, type MetaAppKeys, type MetaContext, type MetaOutcome } from './types.ts'

export type MetaNetwork = 'facebook' | 'instagram'

/** What publishing needs, and what else the inbox and removal use where the person grants it. */
export const META_SCOPES: Readonly<Record<MetaNetwork, { needed: string[]; optional: string[] }>> = {
  facebook: { needed: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], optional: ['pages_read_user_content', 'pages_manage_engagement'] },
  instagram: { needed: ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'],
    optional: ['pages_read_user_content', 'instagram_manage_comments', 'instagram_manage_contents'] },
}

export function buildMetaAuthorizeUrl(input: { clientId: string; redirectUri: string; state: string; network: MetaNetwork; reconnect: boolean }): string {
  const { needed, optional } = META_SCOPES[input.network]
  const url = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`)
  url.search = new URLSearchParams({ client_id: input.clientId, redirect_uri: input.redirectUri, state: input.state, response_type: 'code', scope: [...needed, ...optional].join(','),
    // reauthorize renews the 90 days of data access; rerequest asks again for a permission declined before.
    auth_type: input.reconnect ? 'reauthorize' : 'rerequest' }).toString()
  return url.href
}

/** The code for a long-lived user token: Page tokens taken from one carry no end date. */
export async function exchangeMetaCode(fetcher: typeof fetch, keys: MetaAppKeys, input: { code: string; redirectUri: string }): Promise<MetaOutcome<string>> {
  const app = { client_id: keys.clientId, client_secret: keys.clientSecret }
  const short = await graphFetch<{ access_token: string }>(fetcher, { path: 'oauth/access_token', params: { ...app, redirect_uri: input.redirectUri, code: input.code } })
  if (!short.ok) return short
  const long = await graphFetch<{ access_token: string }>(fetcher, { path: 'oauth/access_token', params: { ...app, grant_type: 'fb_exchange_token', fb_exchange_token: short.value.access_token } })
  return long.ok ? { ok: true, value: long.value.access_token } : long
}

export interface MetaTokenFacts { userId: string | null; expiresAt: number | null; dataAccessEndsAt: number | null }

/** What Meta says of a token: whose grant it is, when it ends and when its data access lapses. A zero is no end. */
export async function inspectMetaToken(fetcher: typeof fetch, keys: MetaAppKeys, token: string): Promise<MetaOutcome<MetaTokenFacts>> {
  const answer = await graphFetch<{ data?: { user_id?: string; expires_at?: number; data_access_expires_at?: number } }>(fetcher,
    { path: 'debug_token', params: { input_token: token, access_token: `${keys.clientId}|${keys.clientSecret}` } })
  if (!answer.ok) return answer
  const data = answer.value.data ?? {}, at = (seconds: unknown) => typeof seconds === 'number' && seconds > 0 ? seconds * 1000 : null
  return { ok: true, value: { userId: data.user_id ?? null, expiresAt: at(data.expires_at), dataAccessEndsAt: at(data.data_access_expires_at) } }
}

export async function grantedMetaScopes(user: MetaContext): Promise<MetaOutcome<string[]>> {
  const answer = await graph<{ data?: Array<{ permission: string; status: string }> }>(user, { path: 'me/permissions' })
  return answer.ok ? { ok: true, value: (answer.value.data ?? []).filter(row => row.status === 'granted').map(row => row.permission) } : answer
}

/** One Page the person can publish for, with the Instagram professional account linked to it. */
export interface MetaPage {
  id: string; name: string; username: string | null; token: string; followers: number | null
  instagram: { id: string; username: string; name: string | null; followers: number | null } | null
}

interface PageAnswer { id: string; name: string; username?: string; access_token?: string; tasks?: string[]; followers_count?: number
  instagram_business_account?: { id: string; username?: string; name?: string; followers_count?: number } }

const PUBLISHES = new Set(['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL'])

/** The Pages the person's role lets them publish for. */
export async function publishableMetaPages(user: MetaContext, network: MetaNetwork): Promise<MetaOutcome<MetaPage[]>> {
  const linked = network === 'instagram' ? ',instagram_business_account{id,username,name,followers_count}' : ''
  const answer = await graphPages<PageAnswer>(user, { path: 'me/accounts', params: { fields: `id,name,username,access_token,tasks,followers_count${linked}`, limit: '100' } }, 10)
  if (!answer.ok) return answer
  return { ok: true, value: answer.value.flatMap(page => {
    if (!page.access_token || !page.tasks?.some(task => PUBLISHES.has(task))) return []
    const ig = page.instagram_business_account
    return [{ id: page.id, name: page.name, username: page.username ?? null, token: page.access_token, followers: metaCount(page.followers_count),
      instagram: ig ? { id: ig.id, username: ig.username ?? ig.id, name: ig.name ?? null, followers: metaCount(ig.followers_count) } : null }]
  }) }
}

/**
 * Ends the person's whole grant to the app: every token it gave stops working. The app asks with its own token, so no
 * token of the person is kept for it (https://developers.facebook.com/documentation/facebook-login/guides/permissions/request-revoke).
 */
export async function revokeMetaGrant(fetcher: typeof fetch, keys: MetaAppKeys, userId: string): Promise<boolean> {
  return (await graphFetch(fetcher, { method: 'DELETE', path: `${encodeURIComponent(userId)}/permissions`, params: { access_token: `${keys.clientId}|${keys.clientSecret}` } })).ok
}
