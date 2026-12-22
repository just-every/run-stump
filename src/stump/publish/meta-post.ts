import type { MetaCredentials } from '../accounts/store.ts'
import { pictureProblems, type MetaContext, type MetaError, type MetaNetwork, type MetaOutcome, type PostProblem } from '../lib/meta/index.ts'
import { countText } from '../lib/text/index.ts'
import { credentialsRefused } from './held.ts'
import { claimPart } from './parts.ts'
import type { DueItem, NetworkError, Problem, PublishContext, PublishOutcome } from './types.ts'

// What the Facebook and Instagram publishers share: what stops a post before
// its day, what each refusal means for the item, and how a post whose answer
// was lost is found again instead of being sent twice (D-5).

export interface MetaAccount { ctx: PublishContext; api: MetaContext; creds: MetaCredentials }
export interface Found { id: string; url: string; text: string }
interface Seen extends Found { createdAt: number | null }

const HOUR = 3_600_000, DAY = 24 * HOUR
/** Meta's clock and this one may differ by a little. */
const CLOCKS_MS = 5 * 60_000
const RETRY_MS = 5 * 60_000

export const metaError = (error: MetaError): NetworkError =>
  ({ code: error.code === null ? error.kind : `meta_${error.code}${error.subcode === null ? '' : `_${error.subcode}`}`, message: error.message })

/** The inbox comment an answer goes to: Stump answers only what its own inbox holds. */
export const targetComment = (ctx: Pick<PublishContext, 'db' | 'account'>, item: Pick<DueItem, 'reply_to'>) => item.reply_to
  ? ctx.db.prepare("SELECT network_id FROM stump_inbox_items WHERE account_id=? AND url=? AND kind='reply'").bind(ctx.account.id, item.reply_to.url).first<{ network_id: string }>().then(row => row?.network_id ?? null)
  : Promise.resolve(null)

/** What either network refuses in an item, known before it is scheduled. */
export async function sharedProblems(network: MetaNetwork, name: string, item: DueItem, ctx: PublishContext): Promise<Problem[]> {
  if (item.format !== 'post' && item.format !== 'reply') return [{ code: 'format_unsupported', message: `${name} takes single posts and answers to comments, not a ${item.format}.` }]
  const count = countText({ network }, item.text ?? '')
  const problems: Problem[] = []
  if (count.over) problems.push({ code: 'text_too_long', message: `The text is ${count.count} characters; ${name} takes ${count.limit}.` })
  if (item.options.poll) problems.push({ code: 'poll_unsupported', message: `${name} takes no polls from an app.` })
  if (item.format === 'reply') {
    if (!await targetComment(ctx, item)) problems.push({ code: 'reply_target', message: `Stump answers ${name} comments its inbox holds. Read them with stump.inbox.read poll, then answer with stump.inbox.reply.` })
    if (item.media.length) problems.push({ code: 'reply_media', message: `An answer to a ${name} comment is text only.` })
    if (!item.text?.trim()) problems.push({ code: 'empty', message: 'Write the answer.' })
    return problems
  }
  return [...problems, ...pictureProblems(network, item.media).map(({ code, message, media_id }: PostProblem) => ({ code, message, ...(media_id ? { path: `media.${media_id}` } : {}) }))]
}

/** When Stump first sent this item's post to the network, or null when it never did. */
export async function firstSent(ctx: PublishContext, item: DueItem): Promise<number | null> {
  return (await ctx.db.prepare("SELECT MIN(at) AS at FROM stump_network_calls WHERE item_id=? AND account_id=? AND act='post'").bind(item.id, ctx.account.id).first<{ at: number | null }>())?.at ?? null
}

const same = (a: string, b: string) => a.normalize('NFC').replace(/\s+/g, ' ').trim() === b.normalize('NFC').replace(/\s+/g, ' ').trim()

/** Looks for this item's own post among what the account has published since it was first sent, and takes it once. */
export async function findSent(ctx: PublishContext, item: DueItem, read: () => Promise<MetaOutcome<Seen[]>>, since: number): Promise<{ ref: Found | null; error: MetaError | null }> {
  const seen = await read()
  if (!seen.ok) return { ref: null, error: seen.error }
  for (const post of seen.value) {
    if (!same(post.text, item.text ?? '') || post.createdAt !== null && post.createdAt < since - CLOCKS_MS) continue
    if (await claimPart(ctx, item, { part: 0, network_id: post.id, url: post.url, ref: null, text: null }, [post.id], { network: item.network, act: 'found', units: 1, usd_micro: 0 })) return { ref: post, error: null }
  }
  return { ref: null, error: null }
}

/** What a refusal does to the item. Nothing is public after any of these but an open outcome, which is uncertain. */
export async function metaFault(ctx: PublishContext, item: DueItem, error: MetaError): Promise<PublishOutcome> {
  const said = metaError(error)
  if (error.mayHaveApplied) return { state: 'uncertain', error: said }
  if (error.kind === 'auth_expired' || error.kind === 'auth_revoked' || error.kind === 'permission_denied') return credentialsRefused(ctx, error.kind === 'auth_expired' ? 'expired' : 'revoked', said)
  if (error.kind === 'rate_limited') return { state: 'held', kind: 'rate_limit', next_attempt_at: error.retryAt ?? ctx.now() + HOUR, error: said }
  // The day limit is counted over the last 24 hours, so room comes back through the day.
  if (error.kind === 'day_limit') return { state: 'held', kind: 'day_limit', next_attempt_at: ctx.now() + HOUR, error: said }
  if (error.kind === 'blocked') return { state: 'held', kind: 'rule', next_attempt_at: null, error: said }
  if (error.kind === 'server_error' || error.kind === 'network_error' || error.kind === 'not_ready') {
    const first = (await ctx.db.prepare('SELECT MIN(at) AS at FROM stump_network_calls WHERE item_id=? AND account_id=?').bind(item.id, ctx.account.id).first<{ at: number | null }>())?.at
    if (first == null || first > ctx.now() - DAY) return { state: 'held', kind: 'rate_limit', next_attempt_at: ctx.now() + RETRY_MS, error: said }
  }
  return { state: 'failed', error: said }
}

/** The post in the list whose address a person gave. */
export function atAddress(posts: Seen[], address: string): Seen | null {
  const key = (value: string) => { const url = URL.parse(value); return url ? `${url.hostname.replace(/^(?:www|m|web)\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search.replace(/[?&](?:utm_\w+|igsh|igshid|mibextid|rdid)=[^&]*/g, '')}` : value }
  return posts.find(post => key(post.url) === key(address)) ?? null
}
