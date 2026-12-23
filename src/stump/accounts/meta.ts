import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { StumpEnv } from '../env.ts'
import {
  buildMetaAuthorizeUrl, exchangeMetaCode, FACEBOOK_TEXT_MAX, grantedMetaScopes, inspectMetaToken, INSTAGRAM_CAPTION_MAX, META_SCOPES, publishableMetaPages, revokeMetaGrant,
  type MetaAppKeys, type MetaContext, type MetaNetwork, type MetaPage,
} from '../lib/meta/index.ts'
import { stumpFetch } from '../net/fetch.ts'
import { callbackUrl } from './apps.ts'
import { metaAppKeys } from './meta-app.ts'
import { digest, seal } from './seal.ts'
import type { AccountRow, MetaCredentials } from './store.ts'

// Connecting a Facebook Page, or the Instagram professional account linked to
// one, through the company's own Meta app. A person who looks after several
// Pages chooses one in a second step: the consent is spent by then, so what it
// opened waits sealed on the connection (STUMP-PUBLISH-001, STUMP-CONNECT-001).

const CHOICE_MINUTES = 15

export type MetaPending =
  | { network: MetaNetwork; redirect_uri: string; wanted: string | null }
  | { network: MetaNetwork; choices: MetaChoice[] }

export interface MetaChoice { id: string; handle: string; name: string | null; followers: number | null; expires_at: number | null; credentials: MetaCredentials }

export const isMeta = (network: string | null | undefined): network is MetaNetwork => network === 'facebook' || network === 'instagram'
export const isMetaPending = (pending: { network: string }): pending is MetaPending => isMeta(pending.network)

export async function startMeta(ctx: ActionContext, input: { network: MetaNetwork; handle?: string; account?: AccountRow }, state: string): Promise<{ pending: MetaPending; consentUrl: string }> {
  const keys = await metaAppKeys(ctx.db, ctx.env)
  if (!keys) refuse('app_not_set', { network: input.network })
  const redirectUri = callbackUrl(ctx.env, input.network)
  return {
    pending: { network: input.network, redirect_uri: redirectUri, wanted: input.account?.network_user_id ?? (input.handle ?? input.account?.handle)?.trim().replace(/^@/, '') ?? null },
    consentUrl: buildMetaAuthorizeUrl({ clientId: keys.clientId, redirectUri, state, network: input.network, reconnect: !!input.account }),
  }
}

const userContext = (env: StumpEnv, keys: MetaAppKeys, token: string): MetaContext => ({ fetch: stumpFetch(env), accessToken: token, appSecret: keys.clientSecret })
const failed = (network: MetaNetwork, error: { message: string; code: number | null; kind: string }): never =>
  refuse('network_refused', { network, code: error.code === null ? error.kind : String(error.code), message: error.message })

/** The accounts this consent opened, each with its own Page token. */
async function openedBy(ctx: ActionContext, network: MetaNetwork, code: string, redirectUri: string): Promise<MetaChoice[]> {
  const keys = await metaAppKeys(ctx.db, ctx.env)
  if (!keys) refuse('app_not_set', { network })
  const fetcher = stumpFetch(ctx.env), token = await exchangeMetaCode(fetcher, keys, { code, redirectUri })
  if (!token.ok) return failed(network, token.error)
  const user = userContext(ctx.env, keys, token.value)
  const [facts, scopes, pages] = await Promise.all([inspectMetaToken(fetcher, keys, token.value), grantedMetaScopes(user), publishableMetaPages(user, network)])
  if (!facts.ok) return failed(network, facts.error)
  if (!scopes.ok) return failed(network, scopes.error)
  const missing = META_SCOPES[network].needed.filter(scope => !scopes.value.includes(scope))
  if (missing.length) refuse('network_refused', { network, code: 'permissions_missing', missing, message: `The sign-in did not allow ${missing.join(', ')}. Connect again and leave every permission on.` })
  if (!pages.ok) return failed(network, pages.error)
  const offered = pages.value.filter(page => network === 'facebook' || page.instagram)
  if (!offered.length) {
    refuse('network_refused', { network, code: 'no_page', message: network === 'facebook'
      ? 'This sign-in opened no Facebook Page. The person needs a role on the Page that lets them create content, and chooses that Page on Meta\'s screen.'
      : 'This sign-in opened no Instagram professional account. The account is a business or creator one, linked to a Facebook Page the person may create content on, and both are chosen on Meta\'s screen.' })
  }
  const { userId } = facts.value
  if (!userId) refuse('network_refused', { network, code: 'no_person', message: 'Meta did not say whose sign-in this is. Connect again.' })
  const userHash = await digest(`meta-user:${userId}`)
  return Promise.all(offered.map(async page => {
    const page_facts = await inspectMetaToken(fetcher, keys, page.token)
    if (!page_facts.ok) return failed(network, page_facts.error)
    // Meta lists the Page permissions among those the 90 days of data access do not end; no Instagram permission is on that list.
    const ends = [page_facts.value.expiresAt, network === 'instagram' ? page_facts.value.dataAccessEndsAt : null].filter((at): at is number => at !== null)
    return choiceOf(network, page, { user_id: userId, user_hash: userHash, scopes: scopes.value }, ends.length ? Math.min(...ends) : null)
  }))
}

function choiceOf(network: MetaNetwork, page: MetaPage, grant: Pick<MetaCredentials, 'user_id' | 'user_hash' | 'scopes'>, expiresAt: number | null): MetaChoice {
  const ig = network === 'instagram' ? page.instagram : null
  return { id: ig?.id ?? page.id, handle: ig?.username ?? page.username ?? page.name, name: ig ? ig.name : page.name, followers: ig ? ig.followers : page.followers, expires_at: expiresAt,
    credentials: { network, page_id: page.id, page_token: page.token, ig_id: ig?.id ?? null, ...grant } }
}

/**
 * The one account a completion names: the only one opened, the one asked for at
 * the start, or the person's choice. Several and no choice yet: they wait sealed
 * on the connection and the refusal lists them.
 */
export async function chooseMeta(ctx: ActionContext, connectionId: string, pending: MetaPending, input: { code?: string; page_id?: string }): Promise<MetaChoice> {
  const { network } = pending
  if ('choices' in pending) {
    const chosen = pending.choices.find(choice => choice.id === input.page_id) ?? askWhich(connectionId, network, pending.choices)
    // One sign-in connects one account: of two choices made at once, the first takes it.
    const [claim] = await ctx.db.batch([
      ctx.db.prepare("UPDATE stump_connections SET completed_at=?,pending='' WHERE id=? AND completed_at IS NULL").bind(ctx.now(), connectionId),
      ctx.db.prepare('DELETE FROM stump_meta_grants WHERE account_id=?').bind(`connection:${connectionId}`),
    ])
    if (claim!.meta.changes !== 1) refuse('consent_used', { connection_id: connectionId })
    return chosen
  }
  if (!input.code) refuse('invalid_arguments', { field: 'code' })
  const choices = await openedBy(ctx, network, input.code, pending.redirect_uri), wanted = pending.wanted?.toLowerCase()
  // An id names one account. Two Pages can share a name, and then the person chooses.
  const byId = choices.find(choice => choice.id === wanted), byName = wanted ? choices.filter(choice => [choice.handle, choice.name].some(value => value?.toLowerCase() === wanted)) : []
  if (byId) return byId
  if (byName.length === 1) return byName[0]!
  if (choices.length === 1) return choices[0]!
  const until = ctx.now() + CHOICE_MINUTES * 60_000
  await ctx.db.batch([
    ctx.db.prepare('UPDATE stump_connections SET pending=?,expires_at=? WHERE id=? AND completed_at IS NULL').bind(await seal(ctx.env, `connection:${connectionId}`, { network, choices } satisfies MetaPending), until, connectionId),
    grantStatement(ctx.db, `connection:${connectionId}`, choices[0]!.credentials.user_hash, ctx.now()),
  ])
  return askWhich(connectionId, network, choices)
}

const askWhich = (connectionId: string, network: MetaNetwork, choices: MetaChoice[]): never =>
  refuse('choose_page', { connection_id: connectionId, network, pages: choices.map(choice => ({ page_id: choice.id, handle: choice.handle, name: choice.name })) })

const grantStatement = (db: D1Database, holder: string, userHash: string, now: number) =>
  db.prepare('INSERT INTO stump_meta_grants(account_id,user_hash,granted_at) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET user_hash=excluded.user_hash,granted_at=excluded.granted_at').bind(holder, userHash, now)

/** What a finished connection leaves on record: whose consent opened the account, and no token on the connection. */
export const metaConnected = (db: D1Database, accountId: string, connectionId: string, creds: MetaCredentials, now: number): D1PreparedStatement[] => [
  grantStatement(db, accountId, creds.user_hash, now),
  db.prepare('DELETE FROM stump_meta_grants WHERE account_id=?').bind(`connection:${connectionId}`),
  db.prepare("UPDATE stump_connections SET pending='',outcome=CASE WHEN outcome IS NULL THEN NULL ELSE ? END WHERE id=?").bind(JSON.stringify({ ok: true, account_id: accountId }), connectionId),
]

export const metaPostLimit = (network: MetaNetwork) => network === 'facebook' ? FACEBOOK_TEXT_MAX : INSTAGRAM_CAPTION_MAX

/**
 * Gives a consent back to Meta. Meta ends the person's whole grant to the app, so
 * it waits while the same consent still holds another connected account.
 */
export async function revokeMeta(ctx: Pick<ActionContext, 'db' | 'env'>, creds: MetaCredentials, accountId: string | null): Promise<'revoked' | 'still_in_use' | 'failed'> {
  const other = await ctx.db.prepare("SELECT 1 FROM stump_meta_grants g JOIN stump_accounts a ON a.id=g.account_id WHERE g.user_hash=? AND a.state<>'disconnected' AND a.id IS NOT ? LIMIT 1")
    .bind(creds.user_hash, accountId).first()
  if (other) return 'still_in_use'
  const keys = await metaAppKeys(ctx.db, ctx.env)
  return keys && await revokeMetaGrant(stumpFetch(ctx.env), keys, creds.user_id) ? 'revoked' : 'failed'
}

/** Drops what an unanswered choice of Page still holds once its time is up. */
export async function dropLapsedChoices(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM stump_meta_grants WHERE account_id IN (SELECT 'connection:'||id FROM stump_connections WHERE network IN ('facebook','instagram') AND completed_at IS NULL AND expires_at<?)").bind(now),
    db.prepare("UPDATE stump_connections SET pending='' WHERE network IN ('facebook','instagram') AND completed_at IS NULL AND expires_at<? AND pending<>''").bind(now),
  ])
}
