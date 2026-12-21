import { checkPrices, xPrices } from '../accounts/apps.ts'
import { openCredentials, readAccount, type AccountRow, type Credentials } from '../accounts/store.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { pauseFor } from '../items/state.ts'
import { linkedInDayWindow, linkedInPersonUrn } from '../lib/linkedin/index.ts'
import { quoteXRead, xTokenNeedsRefresh } from '../lib/x/index.ts'
import { MEMBER_REQUESTS } from './engagement-provider.ts'

interface Receipt {
  entry_id: string; account_id: string; network: 'x' | 'linkedin'; network_id: string; item_id: string
  posted_at: number; updated_at: number; intact: number; unambiguous: number; sequence: number; app_revision: number | null
}

// A second publisher receipt for this ID leaves the attribution uncertain,
// even when the two accounts have the same display name.
export const uniquePost = `NOT EXISTS(SELECT 1 FROM stump_item_parts other
  JOIN stump_accounts a2 ON a2.id=other.account_id
  WHERE other.network_id=p.network_id AND a2.network=l.network
    AND (other.item_id<>p.item_id OR other.account_id<>p.account_id OR other.part<>0))`

export const requiredScopes = { x: ['tweet.read', 'users.read'], linkedin: ['r_member_postAnalytics'] }

export function accessProblem(account: AccountRow, creds: Credentials | null, now: number) {
  if (account.state !== 'connected' || !creds) return 'account_not_connected'
  const author = account.network_user_id
  if (!author || creds.network !== account.network || (creds.network !== 'x' && creds.network !== 'linkedin')
    || (creds.network === 'x' ? creds.user_id !== author : creds.urn !== linkedInPersonUrn(author))) return 'ambiguous_identity'
  const { tokens } = creds
  if (!Array.isArray(tokens.scopes) || !requiredScopes[creds.network].every(scope => tokens.scopes.includes(scope))) return 'missing_scope'
  if (!tokens.accessToken || !Number.isFinite(Date.parse(tokens.expiresAt))) return 'access_expired'
  const refresh = creds.network === 'x' ? xTokenNeedsRefresh(tokens, now) : Date.parse(tokens.expiresAt) <= now
  if (refresh && (!tokens.refreshToken || (creds.network === 'x' ? !tokens.scopes.includes('offline.access')
    : !!creds.tokens.refreshTokenExpiresAt && Date.parse(creds.tokens.refreshTokenExpiresAt) <= now))) return 'access_expired'
  return null
}

// Anchor the observation in the publisher's first part. A ledger correction,
// import, hand-off or manually resolved URL cannot designate a provider resource.
export async function receipt(ctx: ActionContext, args: Args) {
  const post = await ctx.db.prepare(`SELECT l.id AS entry_id,l.account_id,l.item_id,l.network,p.network_id,l.posted_at,l.updated_at,
    (l.state='posted' AND l.network_id=p.network_id AND l.url=p.url AND NOT EXISTS (
      SELECT 1 FROM stump_ledger_versions WHERE entry_id=l.id AND kind='correction'
        AND (json_extract(fields,'$.network_id') IS NOT NULL OR json_extract(fields,'$.url') IS NOT NULL))) AS intact,
    ${uniquePost} AS unambiguous,
    COALESCE((SELECT MAX(sequence) FROM stump_post_engagement WHERE entry_id=l.id),0) AS sequence,
    (SELECT revision FROM stump_network_apps WHERE network=l.network AND client_secret IS NOT NULL) AS app_revision
    FROM stump_ledger l JOIN stump_item_parts p ON p.item_id=l.item_id AND p.account_id=l.account_id AND p.part=0
    WHERE l.id=? AND l.account_id=? AND l.network IN ('x','linkedin') AND l.route='published'
      AND l.confirmation='network' AND l.posted_at IS NOT NULL AND l.state IN ('posted','removed','deleted')`)
    .bind(args.entry_id, args.account_id).first<Receipt>()
  if (!post) refuse('not_found', { entry_id: args.entry_id })
  const account = await readAccount(ctx.db, post.account_id)
  if (!account || account.network !== post.network) refuse('not_found', { account_id: post.account_id })
  if (account.owner_kind === 'person' && account.owner_person_id !== ctx.person.id) refuse('not_account_owner', { account_id: account.id })
  return { post, account }
}

async function availability(ctx: ActionContext, post: Receipt, account: AccountRow) {
  const now = ctx.now()
  if (!post.intact) return 'receipt_changed'
  if (!post.unambiguous) return 'ambiguous_identity'
  if (post.network === 'x' ? !/^[1-9]\d{0,18}$/.test(post.network_id) : !/^urn:li:(share|ugcPost):[1-9]\d{0,18}$/.test(post.network_id)) return 'ambiguous_identity'
  if (!post.app_revision) return 'app_not_set'
  const problem = accessProblem(account, await openCredentials(ctx.env, account).catch(() => null), now)
  if (problem) return problem
  if (await pauseFor(ctx.db, account.id)) return 'publishing_paused'
  const last = await ctx.db.prepare(`SELECT status,retry_at FROM stump_post_engagement WHERE account_id=?
    AND (read_at IS NULL OR retry_at>? OR (account_revision=? AND status IN ('access_denied','access_expired')))
    ORDER BY retry_at DESC LIMIT 1`).bind(account.id, now, account.revision).first<{ status: string; retry_at: number | null }>()
  if (last) return last
  if (post.network === 'linkedin') {
    // Respect the Community Management Development tier even when a higher tier may be available.
    const day = linkedInDayWindow(now)
    const used = await ctx.db.prepare(`SELECT SUM(units) AS app,SUM(CASE WHEN account_id=? THEN units ELSE 0 END) AS member
      FROM stump_network_calls WHERE network='linkedin' AND at>=?`).bind(account.id, Date.parse(day.startsAt)).first<{ app: number; member: number }>()
    if ((used?.member ?? 0) + MEMBER_REQUESTS > 100 || (used?.app ?? 0) + MEMBER_REQUESTS > 500)
      return { status: 'daily_limit', retry_at: Date.parse(day.resetsAt) }
  }
  return null
}

export async function engagementPlan(ctx: ActionContext, args: Args) {
  const { post, account } = await receipt(ctx, args)
  let price = 0
  if (post.network === 'x') {
    // A retained table can predate intake validation. Never authorize a
    // selection by rounding its current price back to the approved price.
    const checked = checkPrices(await xPrices(ctx.db))
    if (!checked.ok) refuse('conflict', { field: checked.field, reason: checked.error })
    price = quoteXRead(1, checked.table).usd_micro
  }
  const problem = await availability(ctx, post, account)
  const blocked = typeof problem === 'string' ? { status: problem, retry_at: null } : problem
  const state = JSON.stringify([post, account.revision, account.network_user_id, account.token_expires_at, price, ctx.person.id, ctx.agent?.id, ctx.consent])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))
  const selection_id = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
  const { entry_id, account_id, network_id } = post
  const collect = { action: 'collect', entry_id, account_id, network_id, selection_id }
  return { account, post, blocked, price, collect }
}

export async function checkedPlan(ctx: ActionContext, args: Args) {
  const plan = await engagementPlan(ctx, args)
  const { blocked, post, collect } = plan
  if (post.network_id !== args.network_id || collect.selection_id !== args.selection_id) refuse('revision_conflict', { entry_id: post.entry_id })
  if (blocked) refuse('conflict', { entry_id: post.entry_id, reason: blocked.status })
  return plan
}
