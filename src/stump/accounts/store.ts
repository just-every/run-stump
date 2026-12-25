import type { BlueskyAuth } from '../lib/bluesky/index.ts'
import type { LinkedInTokenSet } from '../lib/linkedin/index.ts'
import type { XTokenSet } from '../lib/x/index.ts'
import type { StumpEnv } from '../env.ts'
import type { Network } from './apps.ts'
import { shownHandle } from './handle.ts'
import { canOpen, seal, unseal } from './seal.ts'

// Connected accounts (STUMP-PUBLISH-001, STUMP-CONNECT-001). Each belongs to one
// person or to the company and never changes owner. Credentials are sealed and
// never part of any answer.

export type AccountState = 'connected' | 'expired' | 'disconnected'

export interface AccountRow {
  id: string; network: Network; handle: string; display_name: string | null; owner_kind: 'person' | 'company'; owner_person_id: string | null
  connected_by: string | null; connected_at: number | null; state: AccountState; state_reason: string | null; reconnect_url: string | null; instance: string | null; credentials: string | null
  follower_count: number | null
  automated_label: number; operator_bio: string | null; operator_named: number; network_user_id: string | null; bot: number; bot_rules: string; post_limit: number | null
  token_expires_at: number | null; disconnected_at: number | null; disconnected_by: string | null; revision: number; created_at: number; updated_at: number
}

export type Credentials =
  | { network: 'mastodon'; origin: string; redirect_uri: string; access_token: string }
  | { network: 'bluesky'; pds_url: string; auth: BlueskyAuth }
  | { network: 'x'; tokens: XTokenSet; user_id: string; username: string }
  /** `app` is the Client ID the member signed in with: LinkedIn numbers a member for each app. Absent from a sign-in before 0.1.63. */
  | { network: 'linkedin'; tokens: LinkedInTokenSet; urn: string; app?: string }
  | MetaCredentials

/** A Page's own token, and whose consent it came from: Meta's id of the person gives the grant back, the digest finds it again. */
export interface MetaCredentials { network: 'facebook' | 'instagram'; page_id: string; page_token: string; ig_id: string | null; user_id: string; user_hash: string; scopes: string[] }

export const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString()

/** The account as every door answers it: never a token, a password or a key. */
export function accountView(row: AccountRow) {
  return {
    id: row.id, network: row.network, handle: row.handle, display_name: row.display_name,
    owner: { kind: row.owner_kind, person_id: row.owner_person_id },
    connected_by: row.connected_by, connected_at: iso(row.connected_at), state: row.state, state_reason: row.state === 'connected' ? null : row.state_reason, reconnect_url: row.reconnect_url,
    followers: row.follower_count,
    instance: row.instance, automated_label: row.automated_label === 1,
    // The bio's text naming the operator, or true when only that fact is recorded.
    operator_bio: row.operator_bio ?? (row.operator_named === 1 ? true : null),
    bot: row.bot === 1, bot_rules: JSON.parse(row.bot_rules) as Array<{ id: string; text: string }>, post_limit: row.post_limit,
    access_expires_at: iso(row.token_expires_at), disconnected_at: iso(row.disconnected_at), revision: row.revision,
  }
}
export type AccountView = ReturnType<typeof accountView>

export const readAccount = (db: D1Database, id: string) => db.prepare('SELECT * FROM stump_accounts WHERE id=?').bind(id).first<AccountRow>()

export async function openCredentials(env: StumpEnv, row: AccountRow): Promise<Credentials | null> {
  return row.credentials ? unseal<Credentials>(env, `account:${row.id}`, row.credentials) : null
}

/** Why a connected account cannot be used: its sign-in was sealed with an installation key this installation no longer has. */
export const unreadableStep = (row: Pick<AccountRow, 'network' | 'handle' | 'display_name'>) =>
  `Reconnect ${shownHandle(row)} in Settings, Accounts: this installation no longer has the key its saved sign-in was locked with. Then schedule this post again: it does not go out by itself.`

/** The account as its owner needs to see it: one whose saved sign-in no longer opens reads expired, with the way back. Nothing stored changes, so the old key brings it back too. */
export async function readableView(env: StumpEnv, row: AccountRow): Promise<AccountView> {
  const view = accountView(row)
  if (row.state !== 'connected' || !row.credentials || await canOpen(env, row.credentials)) return view
  return { ...view, state: 'expired', state_reason: 'This installation no longer has the key its saved sign-in was locked with.', reconnect_url: reconnectUrl(env, row.id) }
}

export const sealCredentials = (env: StumpEnv, accountId: string, credentials: Credentials) => seal(env, `account:${accountId}`, credentials)

/**
 * Keeps refreshed credentials only in place of the ones they replace, on an account that
 * is still connected: a refresh that overlaps a disconnect or a reconnect keeps nothing.
 * Answers the sealed value kept, or null when nothing was kept; the caller then gives the
 * new grant back to the network and sends nothing with it.
 */
export async function saveCredentials(db: D1Database, env: StumpEnv, accountId: string, credentials: Credentials, expiresAt: number | null, now: number, replacing: string | null): Promise<string | null> {
  const sealed = await sealCredentials(env, accountId, credentials)
  const kept = await db.prepare("UPDATE stump_accounts SET credentials=?,token_expires_at=?,updated_at=? WHERE id=? AND state='connected' AND credentials IS ? RETURNING id")
    .bind(sealed, expiresAt, now, accountId, replacing).first()
  return kept ? sealed : null
}

/** Where a person puts this account back. */
export const reconnectUrl = (env: Pick<StumpEnv, 'AUTH_ORIGIN'>, accountId: string) => `${env.AUTH_ORIGIN}/app/settings/accounts?reconnect=${encodeURIComponent(accountId)}`

/**
 * When an account's access ends, or ended, unless its owner reconnects it: LinkedIn gives most apps no way to renew it,
 * and Meta ends an Instagram account's access 90 days after the person last signed in.
 * Null when Stump renews the access itself, the network gave no end, or the saved sign-in no longer opens.
 */
export async function accessEndsAt(env: StumpEnv, row: AccountRow): Promise<number | null> {
  if (row.state === 'disconnected' || row.token_expires_at === null || !['linkedin', 'x', 'facebook', 'instagram'].includes(row.network)) return null
  if (row.credentials && !await canOpen(env, row.credentials)) return null
  const held = await openCredentials(env, row)
  if (held?.network === 'linkedin' && held.tokens.refreshToken) return held.tokens.refreshTokenExpiresAt ? Date.parse(held.tokens.refreshTokenExpiresAt) : null
  if (held?.network === 'x' && held.tokens.refreshToken) return null
  return held ? row.token_expires_at : null
}

/** Marks an account as waiting for its owner to reconnect. A disconnected account stays disconnected. */
const markExpired = (env: StumpEnv, row: AccountRow, stateReason: string, now: number, only = { sql: "state<>'disconnected'", values: [] as unknown[] }) =>
  env.DB.prepare(`UPDATE stump_accounts SET state='expired',state_reason=?,reconnect_url=?,updated_at=?,revision=revision+1 WHERE id=? AND ${only.sql}`)
    .bind(stateReason, reconnectUrl(env, row.id), now, row.id, ...only.values)

const EXPIRED = 'Its access expired at the network.'

/**
 * Accounts whose access has ended by its own date read expired from that minute, not from the first post that fails.
 * Their scheduled posts keep their times: a reconnect before then lets them go out, and otherwise each holds with the reconnect step.
 */
export async function expireLapsedAccounts(env: StumpEnv, now: number): Promise<void> {
  const rows = (await env.DB.prepare("SELECT * FROM stump_accounts WHERE state='connected' AND network IN ('linkedin','x','facebook','instagram') AND token_expires_at<=?").bind(now).all<AccountRow>()).results
  for (const row of rows) {
    const ends = await accessEndsAt(env, row)
    if (ends !== null && ends <= now) await markExpired(env, row, EXPIRED, now, { sql: "state='connected' AND credentials IS ?", values: [row.credentials] }).run()
  }
}

/** Why an account's credentials no longer work: revoked by the person or the network, expired, or made for an app the company replaced. */
export type RefusedBecause = 'revoked' | 'expired' | 'app_replaced'
const ENDED: Record<RefusedBecause, string> = { revoked: 'Its access was revoked at the network.', expired: EXPIRED, app_replaced: 'Its access belonged to the app the company has replaced.' }

/** What a person does to put an account back: the reconnect step, named for every hold it causes. */
export const reconnectStep = (row: Pick<AccountRow, 'network' | 'handle' | 'display_name'>, because: RefusedBecause) =>
  `Reconnect ${shownHandle(row)} in Settings, Accounts: ${ENDED[because].replace('Its', 'its')} Then schedule this post again: it does not go out by itself.`

/** The account's follower count as the network last reported it; an unknown count stays as it was. */
export async function saveFollowers(db: D1Database, accountId: string, followers: number | null | undefined, now: number) {
  if (typeof followers !== 'number' || !Number.isSafeInteger(followers) || followers < 0) return
  await db.prepare('UPDATE stump_accounts SET follower_count=?,updated_at=? WHERE id=?').bind(followers, now, accountId).run()
}

/** What a post's history says when an ended sign-in took it off the schedule; the put-back finds the ones changed since by it (publish/put-back.ts). */
export const LOST_SIGN_IN = 'account needs reconnecting'

/**
 * The network refused the account's credentials (a 401, a revoked or expired
 * token, a refused refresh): the account reads expired, the contract's word,
 * with the reason saying revoked or expired, and waits for its owner to
 * reconnect; every item queued on it holds with the reconnect step as its
 * reason (STUMP-CONNECT-001.4, STUMP-PUBLISH-005.4). Answers that reason.
 */
export async function needsReconnect(db: D1Database, env: StumpEnv, row: AccountRow, because: RefusedBecause, now: number): Promise<string> {
  const owner = row.owner_person_id ?? row.connected_by
  const reason = reconnectStep(row, because)
  const held = (await db.prepare("SELECT id FROM stump_items WHERE account_id=? AND state='scheduled'").bind(row.id).all<{ id: string }>()).results.map(item => item.id)
  await db.batch([
    // A disconnected account stays disconnected, and one its owner reconnected meanwhile stays connected: a refusal of the earlier access changes nothing.
    markExpired(env, row, ENDED[because], now, because === 'app_replaced' ? undefined : { sql: "state<>'disconnected' AND revision=?", values: [row.revision] }),
    ...held.flatMap(id => [
      db.prepare("UPDATE stump_items SET state='held',hold=?,updated_at=? WHERE id=? AND state='scheduled' AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND state<>'connected')")
        .bind(JSON.stringify({ owner_id: owner, reason, next_attempt_at: null, kind: 'reconnect' }), now, id, row.id),
      db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,reason,at) SELECT ?,?,'scheduled','held',?,? WHERE changes()=1").bind(crypto.randomUUID(), id, LOST_SIGN_IN, now),
    ]),
  ])
  return reason
}
