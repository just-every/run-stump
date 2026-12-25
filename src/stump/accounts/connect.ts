import branding from '../../branding.json'
import { shownHandle } from './handle.ts'
import { completeOAuth, createBlueskyClient, createSession, discoverOAuth, resolveIdentity, resolveIdentityAtServer, startOAuth, type BlueskyAuth, type PendingOAuth } from '../lib/bluesky/index.ts'
import { buildLinkedInAuthorizeUrl, exchangeLinkedInCode, getLinkedInMember } from '../lib/linkedin/index.ts'
import { buildAuthorizeUrl, createMastodonClient, DEFAULT_SCOPES, createPkce, exchangeCode, normalizeInstance, randomToken, registerApp, revokeToken, type RegisteredApp } from '../lib/mastodon/index.ts'
import { buildXAuthorizeUrl, createPkcePair, exchangeXCode, getXMe, revokeXToken } from '../lib/x/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { assertPublic, NotPublicError, stumpFetch } from '../net/fetch.ts'
import { IMPORT_HOLD_SQL, moveItem, type ItemState, type Mover } from '../items/state.ts'
import { appKeys, callbackUrl, NETWORK_NAMES, type Network } from './apps.ts'
import { blueskyOAuthClient } from './clients.ts'
import { chooseMeta, isMeta, isMetaPending, metaConnected, metaPostLimit, revokeMeta, startMeta, type MetaPending } from './meta.ts'
import { canOpen, digest, seal, unseal } from './seal.ts'
import { accountView, openCredentials, readAccount, sealCredentials, type AccountRow, type Credentials } from './store.ts'

// Connecting an account through the network's own consent screen (or a
// Bluesky app password where the server offers no consent screen). A consent
// is bound to the person who asked for it, and an account has one owner
// (STUMP-PUBLISH-001, STUMP-CONNECT-001, D-1).

const CONSENT_MINUTES = 15
const DEFAULT_BLUESKY_SERVICE = 'https://bsky.social'

const loopback = (hostname: string) => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
}
const originOf = (url: string) => { try { return new URL(url).origin } catch { return null } }

/**
 * Refuses, as the person's own input, an address that is not on the public web (net/address.ts),
 * before Stump sends it anything. Only a local runtime lets through a loopback service, and only
 * the one the person named (`named`).
 */
async function requirePublic(ctx: ActionContext, network: Network, value: string, field: string, what: (host: string) => string, named: string | null): Promise<void> {
  let url: URL
  try { url = new URL(value) } catch { return refuse('invalid_arguments', { field, reason: `${what(value)}, which is not a web address.` }) }
  if (named && ctx.env.AUTH_LOCAL === 'true' && loopback(url.hostname) && originOf(named) === url.origin) return
  try {
    await assertPublic(ctx.env, url)
  } catch (error) {
    if (error instanceof NotPublicError) refuse('invalid_arguments', { field, reason: `${what(url.host)}, which is not on the public web.` })
    networkError(network, { code: 'dns', message: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * The fetch one connection step uses: stumpFetch's public-address rule on every address,
 * with only the loopback service the person named let through in a local runtime. It keeps
 * the first address it refused, so the step is refused as the person's input.
 */
function connectionFetch(ctx: ActionContext, named: string | null) {
  const send = stumpFetch(ctx.env, undefined, { named: [named] })
  let refused: string | null = null
  const guarded: typeof fetch = async (input, init) => {
    try { return await send(input, init) } catch (error) { if (error instanceof NotPublicError) refused ??= error.host; throw error }
  }
  return { fetch: guarded, refused: () => refused }
}

/** A failed connection step: refused as input when it reached for an address off the public web, else as the network's answer. */
function stepFailed(net: ReturnType<typeof connectionFetch>, network: Network, field: string, error: { message: string; code?: string | null; kind?: string }): never {
  const refused = net.refused()
  if (refused) refuse('invalid_arguments', { field, reason: `The account's record names ${refused}, which is not on the public web.` })
  return networkError(network, error)
}

/** A Bluesky server a person names: an https origin on the public web, or an http one on this machine in a local runtime. */
async function namedServer(ctx: ActionContext, value: string): Promise<string> {
  let url: URL | null = null
  try { url = new URL(value.trim()) } catch { /* refused below */ }
  const local = !!url && ctx.env.AUTH_LOCAL === 'true' && loopback(url.hostname)
  if (!url || !(url.protocol === 'https:' || (local && url.protocol === 'http:')) || url.pathname.replace(/\/+$/, '') !== '' || url.search || url.hash || url.username || url.password) {
    refuse('invalid_arguments', { field: 'service', reason: 'Name the Bluesky server by its https address, such as https://bsky.social.' })
  }
  await requirePublic(ctx, 'bluesky', url.origin, 'service', host => `You named the Bluesky server ${host}`, url.origin)
  return url.origin
}

/**
 * Who a Bluesky handle or DID is, from the public record: the handle resolved and named
 * back by its DID document, which comes from the PLC directory (did:plc) or its own
 * domain (did:web). A named server is only checked against that record. Only a local
 * runtime asks a server on this machine, a development PDS with its own PLC, to answer
 * for its own accounts.
 */
async function blueskyIdentity(ctx: ActionContext, identifier: string, service: string | null, stored: string | null) {
  const hint = service ?? stored, hintOrigin = hint ? originOf(hint) : null
  const local = !!hintOrigin && ctx.env.AUTH_LOCAL === 'true' && loopback(new URL(hintOrigin).hostname)
  // A did:web host, the PLC directory and the handle resolver are all checked before they are asked.
  const net = connectionFetch(ctx, local ? hintOrigin : null)
  const identity = local
    ? await resolveIdentityAtServer({ fetch: net.fetch }, hintOrigin!, identifier)
    : await resolveIdentity({ fetch: net.fetch }, identifier, { handleResolverUrl: DEFAULT_BLUESKY_SERVICE })
  if (!identity.ok) stepFailed(net, 'bluesky', 'handle', identity.error)
  if (service && originOf(identity.value.pdsUrl) !== service) {
    networkError('bluesky', { kind: 'validation', code: 'pds_mismatch', message: `${identity.value.did} keeps its records on ${identity.value.pdsUrl}, not ${service}.` })
  }
  // The server the account's DID document names: on the public web, or the one on this machine the person named.
  await requirePublic(ctx, 'bluesky', identity.value.pdsUrl, 'handle', host => `${identity.value.did} keeps its records on ${host}`, local ? hintOrigin : null)
  return { ...identity.value, local }
}

type Pending =
  | { network: 'mastodon'; origin: string; redirect_uri: string; verifier: string }
  | { network: 'bluesky'; method: 'oauth'; oauth: PendingOAuth }
  | { network: 'bluesky'; method: 'app_password'; did: string; handle: string | null; pds_url: string }
  | { network: 'x'; verifier: string; redirect_uri: string }
  | { network: 'linkedin'; redirect_uri: string }
  | MetaPending

interface ConnectionRow { id: string; network: Network; owner_kind: 'person' | 'company'; person_id: string; account_id: string | null; method: 'oauth' | 'app_password'; pending: string; expires_at: number; completed_at: number | null }

const isAdmin = (ctx: ActionContext) => ctx.person.role === 'owner' || ctx.person.role === 'admin'
function companyNeedsAdmin(ctx: ActionContext) {
  if (!isAdmin(ctx)) refuse('forbidden', { reason: 'company_accounts_need_admin', role: ctx.person.role })
}

/** Who may act on an account: its owner, or for a company account the owner and admins. */
export function mayManage(ctx: ActionContext, row: AccountRow): boolean {
  return row.owner_kind === 'company' ? isAdmin(ctx) : row.owner_person_id === ctx.person.id
}

async function ownerName(db: D1Database, row: Pick<AccountRow, 'owner_kind' | 'owner_person_id'>) {
  if (row.owner_kind === 'company') return 'the company'
  return (await db.prepare('SELECT display_name FROM stump_people WHERE id=?').bind(row.owner_person_id).first<{ display_name: string }>())?.display_name ?? 'someone else'
}

function networkError(network: Network, error: { message: string; code?: string | null; kind?: string }): never {
  return refuse('network_refused', { network, code: error.code ?? error.kind ?? 'error', message: error.message })
}

/** An instance's registration of Stump: the scopes it was made for, and the ones before it, whose tokens only they can revoke. */
type StoredApp = RegisteredApp & { asked?: string; earlier?: RegisteredApp[] }

/** Stump's app on an instance, registered on first use. An instance grants a consent only the scopes its app was registered with, so a new consent that needs more (`renew`) registers again. */
async function mastodonApp(ctx: ActionContext, origin: string, redirectUri: string, renew = false): Promise<StoredApp> {
  const stored = await ctx.db.prepare('SELECT registration FROM stump_mastodon_apps WHERE origin=? AND redirect_uri=?').bind(origin, redirectUri).first<{ registration: string }>()
  // A registration sealed with an installation key that is gone is made again; otherwise no account there could ever reconnect.
  const held = stored && await canOpen(ctx.env, stored.registration) ? await unseal<StoredApp>(ctx.env, `mastodon-app:${origin}`, stored.registration) : null
  if (held && !(renew && held.asked !== DEFAULT_SCOPES)) return held
  const registered = await registerApp({ fetch: stumpFetch(ctx.env, undefined, { named: [origin] }) }, origin, { clientName: branding.name, redirectUris: [redirectUri], website: ctx.env.AUTH_ORIGIN })
  if (!registered.ok) networkError('mastodon', registered.error)
  const { earlier = [], ...last } = held ?? { earlier: [] }
  const app: StoredApp = { ...registered.value, asked: DEFAULT_SCOPES, earlier: held ? [last as RegisteredApp, ...earlier] : [] }
  await ctx.db.prepare('INSERT INTO stump_mastodon_apps(origin,redirect_uri,registration,created_at) VALUES(?,?,?,?) ON CONFLICT(origin,redirect_uri) DO UPDATE SET registration=excluded.registration WHERE stump_mastodon_apps.registration IS ?')
    .bind(origin, redirectUri, await seal(ctx.env, `mastodon-app:${origin}`, app), ctx.now(), stored?.registration ?? null).run()
  return app
}

/**
 * The Mastodon instance a person names, as its origin: an https instance on the public web, by the same address
 * rules as every read a person chooses (net/address.ts), checked before Stump sends it anything. Only a local
 * runtime may name an instance on this machine.
 */
async function mastodonInstance(ctx: ActionContext, value: string): Promise<string> {
  const instance = normalizeInstance(value)
  if (!instance.ok) refuse('invalid_arguments', { field: 'instance', reason: instance.message })
  await requirePublic(ctx, 'mastodon', instance.origin, 'instance', host => `You named the Mastodon instance ${host}`, instance.origin)
  return instance.origin
}

export interface StartInput { network: Network; owner: 'me' | 'company'; instance?: string; service?: string; handle?: string; account?: AccountRow }

/**
 * One network account has one owner (STUMP-PUBLISH-001.3): connecting an account
 * Stump already holds for someone else is refused, naming that owner, and the
 * consent that proved its identity is given back to the network. Not while the
 * account works: a network can answer a second consent with the access it uses.
 */
async function refuseOwnedElsewhere(ctx: ActionContext, network: Network, networkUserId: string, owner: { kind: 'person' | 'company'; person_id: string | null }, revoke?: () => Promise<void>) {
  const existing = await ctx.db.prepare('SELECT * FROM stump_accounts WHERE network=? AND network_user_id=?').bind(network, networkUserId).first<AccountRow>()
  if (!existing || (existing.owner_kind === owner.kind && existing.owner_person_id === owner.person_id)) return existing
  if (existing.state !== 'connected') await revoke?.()
  refuse('account_owned', { network, handle: existing.handle, owner: { kind: existing.owner_kind, person_id: existing.owner_person_id, name: await ownerName(ctx.db, existing) } })
}

/** Begins a connection; answers the consent URL, or the app-password step where a PDS has no consent screen. */
export async function startConnection(ctx: ActionContext, input: StartInput) {
  const { network } = input
  if (input.owner === 'company') companyNeedsAdmin(ctx)
  const state = randomToken(32), id = crypto.randomUUID()
  let pending: Pending, consentUrl: string | null = null
  if (network === 'mastodon') {
    // A full name (name@server) says where the account is now.
    const origin = await mastodonInstance(ctx, input.instance ?? (input.account && bareName(input.handle ?? '').split('@')[1]) ?? input.account?.instance ?? '')
    const redirectUri = callbackUrl(ctx.env, 'mastodon'), app = await mastodonApp(ctx, origin, redirectUri, true), pkce = await createPkce()
    pending = { network, origin, redirect_uri: redirectUri, verifier: pkce.verifier }
    consentUrl = buildAuthorizeUrl(origin, { clientId: app.clientId, redirectUri, state, codeChallenge: pkce.challenge })
  } else if (network === 'bluesky') {
    // A reconnect names the account by its own DID; its stored server is only a hint, since an account may move to another server.
    const identifier = (input.account?.network_user_id ?? input.handle ?? input.account?.handle ?? '').trim().replace(/^@/, '')
    if (!identifier) refuse('invalid_arguments', { field: 'handle' })
    const identity = await blueskyIdentity(ctx, identifier, input.service === undefined ? null : await namedServer(ctx, input.service), input.account?.instance ?? null)
    // The handle already names its DID, so an account someone else owns is refused here, before any consent screen.
    await refuseOwnedElsewhere(ctx, 'bluesky', identity.did, { kind: input.owner === 'company' ? 'company' : 'person', person_id: input.owner === 'company' ? null : ctx.person.id })
    // The authorization server the PDS names, and every endpoint its metadata names, are checked before they are asked.
    const net = connectionFetch(ctx, identity.local ? identity.pdsUrl : null)
    const offered = await discoverOAuth({ fetch: net.fetch }, identity.pdsUrl)
    if (!offered.ok) stepFailed(net, 'bluesky', 'handle', offered.error)
    if (offered.value === null) {
      pending = { network, method: 'app_password', did: identity.did, handle: identity.handle, pds_url: identity.pdsUrl }
    } else {
      const started = await startOAuth({ fetch: net.fetch }, blueskyOAuthClient(ctx.env), { identifier: identity.did, handleResolverUrl: identity.local ? identity.pdsUrl : DEFAULT_BLUESKY_SERVICE, identity })
      if (!started.ok) stepFailed(net, 'bluesky', 'handle', started.error)
      // The library made its own state; Stump's binds the consent to this person.
      pending = { network, method: 'oauth', oauth: started.value.pending }
      consentUrl = started.value.authorizeUrl
      await insert(ctx, id, await digest(started.value.pending.state), input, 'oauth', pending)
      return { connection_id: id, network, consent_url: consentUrl, expires_at: new Date(ctx.now() + CONSENT_MINUTES * 60_000).toISOString() }
    }
  } else if (network === 'x') {
    const keys = await appKeys(ctx.db, ctx.env, 'x')
    if (!keys) refuse('app_not_set', { network })
    const pkce = await createPkcePair(), redirectUri = callbackUrl(ctx.env, 'x')
    pending = { network, verifier: pkce.verifier, redirect_uri: redirectUri }
    consentUrl = buildXAuthorizeUrl({ clientId: keys.clientId, redirectUri, state, codeChallenge: pkce.challenge })
  } else if (isMeta(network)) {
    ({ pending, consentUrl } = await startMeta(ctx, { network, handle: input.handle, account: input.account }, state))
  } else {
    const keys = await appKeys(ctx.db, ctx.env, 'linkedin')
    if (!keys) refuse('app_not_set', { network })
    const redirectUri = callbackUrl(ctx.env, 'linkedin')
    pending = { network, redirect_uri: redirectUri }
    consentUrl = buildLinkedInAuthorizeUrl({ clientId: keys.clientId, redirectUri, state })
  }
  const method = pending.network === 'bluesky' && pending.method === 'app_password' ? 'app_password' : 'oauth'
  await insert(ctx, id, await digest(state), input, method, pending)
  const expires_at = new Date(ctx.now() + CONSENT_MINUTES * 60_000).toISOString()
  return method === 'app_password'
    ? { connection_id: id, network, needs: 'app_password' as const, handle: pending.network === 'bluesky' && pending.method === 'app_password' ? pending.handle : null, expires_at }
    : { connection_id: id, network, consent_url: consentUrl, expires_at }
}

async function insert(ctx: ActionContext, id: string, stateHash: string, input: StartInput, method: 'oauth' | 'app_password', pending: Pending) {
  await ctx.db.prepare(`INSERT INTO stump_connections(id,state_hash,network,owner_kind,person_id,agent_id,account_id,method,pending,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(id, stateHash, input.network, input.owner === 'company' ? 'company' : 'person', ctx.person.id, ctx.agent?.id ?? null,
      input.account?.id ?? null, method, await seal(ctx.env, `connection:${id}`, input.account && input.handle ? { ...pending, renamed: input.handle } : pending), ctx.now(), ctx.now() + CONSENT_MINUTES * 60_000).run()
}

export interface CompleteInput { state?: string; connection_id?: string; code?: string; iss?: string; error?: string; app_password?: string; page_id?: string }

interface Connected { networkUserId: string; handle: string; displayName: string | null; instance: string | null; credentials: Credentials; expiresAt: number | null
  /** The follower count the network reports at connect; null where it reports none (a LinkedIn member). */
  followers: number | null
  bot?: boolean; botRules?: Array<{ id: string; text: string }>; postLimit?: number | null; revoke(): Promise<void>
  /** What else the finished connection records, in the same write. */
  finish?(accountId: string, now: number): D1PreparedStatement[] }

const bareName = (handle: string) => handle.trim().replace(/^@/, '').toLowerCase()
const nameWords = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean)
const fullName = (name: string) => nameWords(name).join(' ')
/** One name for the same person: a middle name, an accent or the ending of a profile's address may be there in only one of them. */
function samePerson(one: string, other: string): boolean {
  const [short, long] = [nameWords(one), nameWords(other)].sort((a, b) => a.length - b.length) as [string[], string[]]
  return short.length > 0 && (short.every(word => long.includes(word)) || short.join('') === long.join(''))
}
/** Whether a handle is the one an account without a network id carries. LinkedIn members have names, not handles; a Mastodon name without its server matches on any; a Facebook Page goes by its name or its username. */
function sameName(row: Pick<AccountRow, 'network' | 'handle'>, { handle, displayName }: Pick<Connected, 'handle' | 'displayName'>): boolean {
  if (row.network === 'linkedin') return samePerson(row.handle, handle)
  const held = bareName(row.handle), given = bareName(handle)
  if (row.network === 'facebook' && displayName && bareName(displayName) === held) return true
  return held === given || row.network === 'mastodon' && !held.includes('@') && held === given.split('@')[0]
}

/** LinkedIn numbers a member anew for each app: once the company has another app, the id on record says nothing. A new secret of the same app changes no number. */
async function newKeys(ctx: ActionContext, held: AccountRow): Promise<boolean> {
  if (held.network !== 'linkedin') return false
  const creds = await openCredentials(ctx.env, held).catch(() => null)
  if (creds?.network === 'linkedin' && creds.app) return creds.app !== (await appKeys(ctx.db, ctx.env, 'linkedin'))?.clientId
  return !!await ctx.db.prepare("SELECT 1 FROM stump_network_apps WHERE network='linkedin' AND updated_at>?").bind(held.connected_at ?? 0).first()
}
/** An account goes by its name while its network id is not known, as after an import, or means nothing any more. */
const byName = async (ctx: ActionContext, held: AccountRow) => !held.network_user_id || await newKeys(ctx, held)

/** Finishes a connection the same person started, and answers the account. */
export async function completeConnection(ctx: ActionContext, input: CompleteInput) {
  const connection = input.state
    ? await ctx.db.prepare('SELECT * FROM stump_connections WHERE state_hash=?').bind(await digest(input.state)).first<ConnectionRow>()
    : input.connection_id ? await ctx.db.prepare('SELECT * FROM stump_connections WHERE id=?').bind(input.connection_id).first<ConnectionRow>() : null
  if (!connection) refuse('not_found', { connection: input.connection_id ?? 'state' })
  // A consent belongs to the person who asked for it, and cannot connect an account for anyone else.
  if (connection.person_id !== ctx.person.id) refuse('consent_not_yours', { connection_id: connection.id })
  // Their role may have changed while the consent screen was open.
  if (connection.owner_kind === 'company') companyNeedsAdmin(ctx)
  if (connection.completed_at !== null) refuse('consent_used', { connection_id: connection.id })
  if (connection.expires_at < ctx.now()) refuse('consent_expired', { connection_id: connection.id })
  if (input.error) refuse('consent_declined', { network: connection.network, error: input.error })
  const pending = await unseal<Pending & { renamed?: string }>(ctx.env, `connection:${connection.id}`, connection.pending)
  const connected = await exchange(ctx, connection, pending, input)
  const reconnecting = connection.account_id ? await readAccount(ctx.db, connection.account_id) : null
  const ownerKind = connection.owner_kind, ownerId = ownerKind === 'person' ? connection.person_id : null
  // Mastodon, X and LinkedIn first name the account here, once the consent is done; Bluesky was checked at start too.
  const existing = await refuseOwnedElsewhere(ctx, connection.network, connected.networkUserId, { kind: ownerKind, person_id: ownerId }, () => connected.revoke())
  // The posts an account held wait for the one it was, and a yes names it, so another one never takes its place. One that goes
  // by its name has that name, unless its owner named the handle it has now when they started.
  const known = reconnecting?.network_user_id === connected.networkUserId, named = reconnecting !== null && !known && await byName(ctx, reconnecting)
  const same = !reconnecting || known || named && (sameName(reconnecting, connected) || !!pending.renamed && sameName({ network: reconnecting.network, handle: pending.renamed }, connected))
  if (reconnecting && (!same || existing && existing.id !== reconnecting.id)) {
    // Mastodon gives a member the same token each time, so giving it back would end the access of an account that works.
    if (existing?.state !== 'connected') await connected.revoke()
    refuse('different_account', { account_id: reconnecting.id, expected: reconnecting.handle, handle: connected.handle,
      ...(existing && existing.id !== reconnecting.id ? { connected_as: existing.id } : named ? { may_name_handle: true } : {}) })
  }
  // Connected as a new account, it is still the one an import holds under this name, or the one from before the app keys changed: its waiting posts go with it.
  // Two Pages or two people can share a name, and then neither is taken: the owner connects each from its own Reconnect link. Nobody said
  // here which account they mean, so one that works is never taken, and a LinkedIn name has to be the same in full.
  const underName: AccountRow[] = []
  if (!existing && !reconnecting) for (const row of (await ctx.db.prepare("SELECT * FROM stump_accounts WHERE network=? AND state<>'connected' AND (network_user_id IS NOT NULL OR state='expired') AND owner_kind=? AND owner_person_id IS ?")
    .bind(connection.network, ownerKind, ownerId).all<AccountRow>()).results) if ((row.network === 'linkedin' ? fullName(row.handle) === fullName(connected.handle) : sameName(row, connected)) && await byName(ctx, row)) underName.push(row)
  if (!existing && !reconnecting && underName.length !== 1) {
    // An imported name can be this member's in a longer or shorter form, or somebody else's, or two accounts can have it. Taking one could send one person's posts from
    // another's profile, and an account beside it would leave that one without its sign-in: whoever knows says so with Sign in there. An import files every account
    // under the company, so a personal one is looked up there too, and only an owner or admin may sign that one in.
    const like = (await ctx.db.prepare("SELECT * FROM stump_accounts WHERE network=? AND state='expired' AND network_user_id IS NULL AND (owner_kind=? AND owner_person_id IS ? OR owner_kind='company') ORDER BY handle,id")
      .bind(connection.network, ownerKind, ownerId).all<AccountRow>()).results.find(row => (row.network === 'linkedin' || row.owner_kind !== ownerKind) && sameName(row, connected))
    if (like) {
      const mine = like.owner_kind === 'person' || isAdmin(ctx)
      await connected.revoke()
      refuse('conflict', { account_id: like.id, reason: `${like.handle} came with an import and waits for its first sign-in, and ${NETWORK_NAMES[connection.network]} is signed in as ${connected.handle}. If that is the same account, ${mine ? `press Sign in beside ${like.handle} in Accounts` : `ask an owner or admin to press Sign in beside ${like.handle} in Accounts, and sign in at ${NETWORK_NAMES[connection.network]} yourself in their browser`}, and its posts stay with it. If it is somebody else, let ${like.handle} sign in first, or ${mine ? 'disconnect that account' : 'have that account disconnected'}, and connect this one after that.` })
    }
  }
  if (!existing && !reconnecting && connection.network === 'linkedin') {
    // After another app LinkedIn gives the same member another number. A second account for them would leave their posts on the first, which then could not come back.
    for (const row of (await ctx.db.prepare("SELECT * FROM stump_accounts WHERE network='linkedin' AND state='connected' AND network_user_id IS NOT NULL AND owner_kind=? AND owner_person_id IS ?").bind(ownerKind, ownerId).all<AccountRow>()).results)
      if (fullName(row.handle) === fullName(connected.handle) && await newKeys(ctx, row)) {
        await connected.revoke()
        refuse('conflict', { account_id: row.id, reason: `Stump already has ${row.handle} on LinkedIn, connected before the company changed its LinkedIn app. Reconnect that account in Accounts, and its posts stay with it. Somebody else of the same name connects after that.` })
      }
  }
  const kept = existing ?? reconnecting ?? (underName.length === 1 || !['facebook', 'linkedin'].includes(connection.network) ? underName[0] : undefined), now = ctx.now(), id = kept?.id ?? crypto.randomUUID()
  const sealed = await sealCredentials(ctx.env, id, connected.credentials as Credentials)
  const fields = [connected.handle, connected.displayName, connected.instance, sealed, connected.networkUserId, connected.bot ? 1 : 0, JSON.stringify(connected.botRules ?? []), connected.postLimit ?? null, connected.expiresAt,
    connected.followers ?? null]
  const finish = connected.finish?.(id, now) ?? []
  if (kept) {
    await ctx.db.batch([
      ctx.db.prepare(`UPDATE stump_accounts SET handle=?,display_name=?,instance=?,credentials=?,network_user_id=?,bot=?,bot_rules=?,post_limit=?,token_expires_at=?,follower_count=COALESCE(?,follower_count),
        state='connected',state_reason=NULL,reconnect_url=NULL,connected_by=?,connected_at=?,disconnected_at=NULL,disconnected_by=NULL,updated_at=?,revision=revision+1 WHERE id=?`).bind(...fields, ctx.person.id, now, now, id),
      ctx.db.prepare('UPDATE stump_connections SET completed_at=?,account_id=? WHERE id=?').bind(now, id, connection.id),
      // What the ended access held stays held, and no longer asks for a reconnect that has happened.
      ctx.db.prepare("UPDATE stump_items SET hold=json_set(hold,'$.reason',?) WHERE account_id=? AND state='held' AND json_extract(hold,'$.kind')='reconnect'")
        .bind(`${shownHandle({ network: connection.network, handle: connected.handle })} is connected again. Schedule this post again, publish it now, or put back on Today every post it held. If somebody put it up by hand meanwhile, discard it.`, id),
      ...finish,
    ])
  } else {
    await ctx.db.batch([
      ctx.db.prepare(`INSERT INTO stump_accounts(id,network,handle,display_name,instance,credentials,network_user_id,bot,bot_rules,post_limit,token_expires_at,follower_count,owner_kind,owner_person_id,
        connected_by,connected_at,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'connected',?,?)`).bind(id, connection.network, ...fields, ownerKind, ownerId, ctx.person.id, now, now, now),
      ctx.db.prepare('UPDATE stump_connections SET completed_at=?,account_id=? WHERE id=?').bind(now, id, connection.id),
      ...finish,
    ])
  }
  ctx.emit('account.connected', `stump://accounts/${id}`, { network: connection.network })
  // Reconnecting sends nothing by itself: what waited on it is named here, for a person to put back (stump.items.schedule put_back) or schedule again.
  const waiting = kept ? (await ctx.db.prepare("SELECT id,scheduled_at FROM stump_items WHERE account_id=? AND state='held' AND json_extract(hold,'$.kind')='reconnect' ORDER BY scheduled_at,id")
    .bind(id).all<{ id: string; scheduled_at: number | null }>()).results : []
  return { account: accountView((await readAccount(ctx.db, id))!), still_held: waiting.map(item => ({ item_id: item.id, scheduled_at: item.scheduled_at === null ? null : new Date(item.scheduled_at).toISOString() })) }
}

async function exchange(ctx: ActionContext, connection: ConnectionRow, pending: Pending, input: CompleteInput): Promise<Connected> {
  // The service checked when the connection started: the instance or server the person named, or the one the account's record names.
  const service = pending.network === 'mastodon' ? pending.origin : pending.network === 'bluesky' ? pending.method === 'oauth' ? pending.oauth.pdsUrl : pending.pds_url : null
  const fetch = stumpFetch(ctx.env, undefined, { named: [service] }), now = ctx.now
  if (pending.network === 'bluesky' && pending.method === 'app_password') {
    if (!input.app_password) refuse('invalid_arguments', { field: 'app_password' })
    const session = await createSession({ fetch }, pending.pds_url, { identifier: pending.did, password: input.app_password })
    if (!session.ok) networkError('bluesky', session.error)
    // The account stays on the server its public record names, whatever the session says.
    return bluesky(ctx, pending.pds_url, session.value.auth, { did: pending.did, handle: pending.handle })
  }
  if (isMetaPending(pending)) {
    const chosen = await chooseMeta(ctx, connection.id, pending, input), creds = chosen.credentials
    return {
      networkUserId: chosen.id, handle: chosen.handle, displayName: chosen.name, instance: null, credentials: creds, expiresAt: chosen.expires_at, followers: chosen.followers, postLimit: metaPostLimit(creds.network),
      revoke: async () => { await revokeMeta(ctx, creds, null) }, finish: (accountId, at) => metaConnected(ctx.db, accountId, connection.id, creds, at),
    }
  }
  if (!input.code) refuse('invalid_arguments', { field: 'code' })
  if (pending.network === 'mastodon') {
    const app = await mastodonApp(ctx, pending.origin, pending.redirect_uri)
    const token = await exchangeCode({ fetch }, pending.origin, { clientId: app.clientId, clientSecret: app.clientSecret, redirectUri: pending.redirect_uri, code: input.code, codeVerifier: pending.verifier })
    if (!token.ok) networkError('mastodon', token.error)
    const client = createMastodonClient({ fetch, instance: pending.origin, accessToken: token.value.accessToken })
    const [account, instance] = [await client.account(), await client.instance()]
    if (!account.ok) networkError('mastodon', account.error)
    if (!instance.ok) networkError('mastodon', instance.error)
    return {
      networkUserId: `${pending.origin}|${account.value.id}`, handle: account.value.handle.replace(/^@/, ''), displayName: account.value.displayName, instance: pending.origin,
      credentials: { network: 'mastodon', origin: pending.origin, redirect_uri: pending.redirect_uri, access_token: token.value.accessToken }, expiresAt: null,
      bot: account.value.bot, botRules: instance.value.botFlagRules, postLimit: instance.value.maxCharacters, followers: account.value.followersCount,
      revoke: async () => { await revokeToken({ fetch }, pending.origin, { clientId: app.clientId, clientSecret: app.clientSecret, token: token.value.accessToken }) },
    }
  }
  if (pending.network === 'bluesky') {
    const auth = await completeOAuth({ fetch }, blueskyOAuthClient(ctx.env), pending.oauth, { code: input.code, state: input.state ?? pending.oauth.state, iss: input.iss ?? null })
    if (!auth.ok) networkError('bluesky', auth.error)
    return bluesky(ctx, pending.oauth.pdsUrl, auth.value, { did: pending.oauth.did, handle: pending.oauth.handle })
  }
  if (pending.network === 'x') {
    const keys = await appKeys(ctx.db, ctx.env, 'x')
    if (!keys) refuse('app_not_set', { network: 'x' })
    const tokens = await exchangeXCode({ fetch, keys, code: input.code, redirectUri: pending.redirect_uri, codeVerifier: pending.verifier, now })
    if (!tokens.ok) networkError('x', tokens.error)
    const me = await getXMe({ fetch, accessToken: tokens.value.accessToken })
    if (!me.ok) networkError('x', me.error)
    return {
      networkUserId: me.value.id, handle: me.value.username, displayName: me.value.name, instance: null, expiresAt: Date.parse(tokens.value.expiresAt), followers: me.value.followers,
      credentials: { network: 'x', tokens: tokens.value, user_id: me.value.id, username: me.value.username },
      // X lets longer posts through only for subscribed accounts; everyone else has the weighted 280.
      postLimit: me.value.verifiedType && me.value.verifiedType !== 'none' ? 25_000 : 280,
      revoke: async () => { await revokeXToken({ fetch, keys, token: tokens.value.accessToken, tokenTypeHint: 'access_token' }) },
    }
  }
  const keys = await appKeys(ctx.db, ctx.env, 'linkedin')
  if (!keys) refuse('app_not_set', { network: 'linkedin' })
  const tokens = await exchangeLinkedInCode({ fetch, keys, code: input.code, redirectUri: pending.redirect_uri, now })
  if (!tokens.ok) networkError('linkedin', tokens.error)
  const member = await getLinkedInMember({ fetch, accessToken: tokens.value.accessToken })
  if (!member.ok) networkError('linkedin', member.error)
  return {
    networkUserId: member.value.sub, handle: member.value.name, displayName: member.value.name, instance: null, expiresAt: Date.parse(tokens.value.expiresAt),
    credentials: { network: 'linkedin', tokens: tokens.value, urn: member.value.urn, app: keys.clientId }, postLimit: 3000,
    // Share on LinkedIn grants no read of a member's followers (docs/networks.md).
    followers: null,
    // LinkedIn's member products offer no token revocation endpoint.
    revoke: async () => {},
  }
}

/**
 * The connected Bluesky account: the identity resolved at start (its DID, handle and server),
 * which the session must be for. A session for any other DID is ended and refused.
 */
async function bluesky(ctx: ActionContext, pdsUrl: string, auth: BlueskyAuth, expected: { did: string; handle: string | null }): Promise<Connected> {
  const fetch = stumpFetch(ctx.env, undefined, { named: [pdsUrl] })
  const client = createBlueskyClient({ fetch, pdsUrl, auth, oauthClient: blueskyOAuthClient(ctx.env), onAuthChange: next => { auth = next } })
  const profile = auth.did === expected.did ? await client.profile() : null
  if (profile && !profile.ok) networkError('bluesky', profile.error)
  if (!profile || profile.value.did !== expected.did) {
    await client.disconnect()
    networkError('bluesky', { kind: 'validation', code: 'did_mismatch', message: `The server signed in as another account, not ${expected.handle ?? expected.did}.` })
  }
  const followers = await client.followers()
  return {
    networkUserId: expected.did, handle: expected.handle ?? profile.value.handle, displayName: profile.value.displayName, instance: pdsUrl,
    get credentials() { return { network: 'bluesky' as const, pds_url: pdsUrl, auth } },
    expiresAt: auth.kind === 'password' ? auth.refreshExpiresAtMs : auth.expiresAtMs, postLimit: 300, followers: followers.ok ? followers.value : null,
    revoke: async () => { await client.disconnect() },
  }
}

/**
 * Stops an account being connected and takes every item queued on it back to draft, answering
 * those items. A person disconnected it, or the network said its owner took the access away.
 */
export async function releaseAccount(mover: Mover, row: Pick<AccountRow, 'id'>, reason = 'account disconnected') {
  // An imported post waiting for the person's release keeps waiting; the release checks the account again.
  const queued = (await mover.db.prepare(`SELECT id,state,scheduled_at FROM stump_items WHERE account_id=? AND state IN ('scheduled','paused','held') AND NOT ${IMPORT_HOLD_SQL} ORDER BY scheduled_at,id`)
    .bind(row.id).all<{ id: string; state: ItemState; scheduled_at: number | null }>()).results, now = mover.now()
  await mover.db.batch([
    mover.db.prepare("UPDATE stump_accounts SET state='disconnected',reconnect_url=NULL,disconnected_at=?,disconnected_by=?,updated_at=?,revision=revision+1 WHERE id=?").bind(now, mover.person?.id ?? null, now, row.id),
    ...queued.flatMap(item => moveItem(mover, item, 'draft', reason, { scheduled_at: null, queued: 0, hold: null })),
  ])
  return queued
}

/**
 * Disconnects an account: revokes its access at the network where the network
 * supports that, and unschedules every item queued on it, listing them for
 * whoever reassigns them (STUMP-PUBLISH-001.5, STUMP-CONNECT-001).
 */
export async function disconnectAccount(ctx: ActionContext, row: AccountRow) {
  let revoked: 'revoked' | 'not_supported' | 'still_in_use' | 'failed' | 'nothing_to_revoke' = 'nothing_to_revoke'
  // First the account stops being connected, so no refresh in flight can keep new credentials on it;
  // then whatever it holds at that moment is revoked at the network and dropped.
  const queued = await releaseAccount({ db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now }, row)
  const held = await readAccount(ctx.db, row.id)
  const creds = held?.credentials ? await openCredentials(ctx.env, held).catch(() => null) : null
  if (creds) revoked = await revokeAtNetwork(ctx, creds, row.id)
  if (isMeta(row.network)) await ctx.db.prepare('DELETE FROM stump_meta_grants WHERE account_id=?').bind(row.id).run()
  if (held?.credentials) await ctx.db.prepare("UPDATE stump_accounts SET credentials=NULL WHERE id=? AND state='disconnected' AND credentials=?").bind(row.id, held.credentials).run()
  ctx.emit('account.disconnected', `stump://accounts/${row.id}`, { network: row.network })
  return {
    account: accountView((await readAccount(ctx.db, row.id))!), revoked,
    unscheduled: queued.map(item => ({ item_id: item.id, state: item.state, scheduled_at: item.scheduled_at === null ? null : new Date(item.scheduled_at).toISOString() })),
  }
}

async function revokeAtNetwork(ctx: ActionContext, creds: Credentials, accountId: string): Promise<'revoked' | 'not_supported' | 'still_in_use' | 'failed'> {
  if (creds.network === 'facebook' || creds.network === 'instagram') return revokeMeta(ctx, creds, accountId)
  const fetch = stumpFetch(ctx.env, undefined, { named: [creds.network === 'mastodon' ? creds.origin : creds.network === 'bluesky' ? creds.pds_url : null] })
  if (creds.network === 'mastodon') {
    const app = await mastodonApp(ctx, creds.origin, creds.redirect_uri)
    for (const { clientId, clientSecret } of [app, ...app.earlier ?? []]) if ((await revokeToken({ fetch }, creds.origin, { clientId, clientSecret, token: creds.access_token })).ok) return 'revoked'
    return 'failed'
  }
  if (creds.network === 'bluesky') {
    const client = createBlueskyClient({ fetch, pdsUrl: creds.pds_url, auth: creds.auth, oauthClient: blueskyOAuthClient(ctx.env) })
    return (await client.disconnect()).ok ? 'revoked' : 'failed'
  }
  if (creds.network === 'x') {
    const keys = await appKeys(ctx.db, ctx.env, 'x')
    if (!keys) return 'failed'
    // Both tokens: revoking the refresh token alone can leave the current access token working until it expires.
    const refresh = creds.tokens.refreshToken ? (await revokeXToken({ fetch, keys, token: creds.tokens.refreshToken, tokenTypeHint: 'refresh_token' })).ok : true
    const access = (await revokeXToken({ fetch, keys, token: creds.tokens.accessToken, tokenTypeHint: 'access_token' })).ok
    return refresh && access ? 'revoked' : 'failed'
  }
  return 'not_supported'
}

export const networkName = (network: Network) => NETWORK_NAMES[network]
