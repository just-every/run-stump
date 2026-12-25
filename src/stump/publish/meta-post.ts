import type { MetaCredentials } from '../accounts/store.ts'
import { metaFor } from '../accounts/clients.ts'
import { pictureProblems, type MetaContext, type MetaError, type MetaNetwork, type PostProblem } from '../lib/meta/index.ts'
import { countText } from '../lib/text/index.ts'
import { credentialsRefused, LATE } from './held.ts'
import { withBytes } from './pictures.ts'
import type { DueItem, NetworkError, Problem, PublishContext, PublishOutcome } from './types.ts'

// What the Facebook and Instagram publishers share: what stops a post before
// its day, what each refusal means for the item, and which comment is answered.

export interface MetaAccount { ctx: PublishContext; api: MetaContext; creds: MetaCredentials }

const HOUR = 3_600_000
const RETRY_MS = 5 * 60_000
/** Answering a comment needs a permission of its own, which the person may have declined. */
const ANSWERS: Record<MetaNetwork, string> = { facebook: 'pages_manage_engagement', instagram: 'instagram_manage_comments' }

export const metaError = (error: MetaError): NetworkError =>
  ({ code: error.code === null ? error.kind : `meta_${error.code}${error.subcode === null ? '' : `_${error.subcode}`}`, message: error.message })

/** The inbox comment an answer goes to: Stump answers only what its own inbox holds. */
export const targetComment = (ctx: Pick<PublishContext, 'db' | 'account'>, item: Pick<DueItem, 'reply_to'>) => item.reply_to
  ? ctx.db.prepare("SELECT network_id FROM stump_inbox_items WHERE account_id=? AND url=? AND kind='reply'").bind(ctx.account.id, item.reply_to.url).first<{ network_id: string }>().then(row => row?.network_id ?? null)
  : Promise.resolve(null)

const SENT = ['posting', 'posted', 'partly_posted', 'uncertain']
/**
 * Another answer from this account to the same comment. `planned` also counts one that is still to go out: scheduled,
 * waiting out a Pause, or held until a limit lifts, which Stump sends by itself (D-4).
 */
export const otherAnswer = (db: D1Database, item: { id: string; account_id: string; url: string }, planned: boolean) =>
  db.prepare(`SELECT id,url FROM stump_items WHERE account_id=? AND id<>? AND json_extract(reply_to,'$.url')=?
    AND (state IN (SELECT value FROM json_each(?)) OR ? AND state='held' AND json_extract(hold,'$.kind') IN ('rate_limit','day_limit')) LIMIT 1`)
    .bind(item.account_id, item.id, item.url, JSON.stringify(planned ? [...SENT, 'scheduled', 'paused'] : SENT), planned ? 1 : 0).first<{ id: string; url: string | null }>()

/** The comment an answer goes to, or why it cannot go out now. */
export async function answerTo(ctx: PublishContext, item: DueItem): Promise<{ comment: string } | { stop: PublishOutcome }> {
  const comment = await targetComment(ctx, item)
  if (!comment) return { stop: { state: 'failed', error: { code: 'reply_target', message: 'The comment this answers is no longer in the inbox.' } } }
  const other = await otherAnswer(ctx.db, { id: item.id, account_id: ctx.account.id, url: item.reply_to!.url }, false)
  return other ? { stop: { state: 'failed', error: { code: 'already_answered', message: `This comment already has the account's answer (item ${other.id}). A comment is answered once.` } } } : { comment }
}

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
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (opened.ok && !opened.credentials.scopes.includes(ANSWERS[network])) problems.push({ code: 'permissions_missing', message: `The sign-in did not allow ${ANSWERS[network]}, so Stump cannot answer comments. The account's owner reconnects it and leaves that permission on, or a person answers on ${name}.` })
    return problems
  }
  return [...problems, ...pictureProblems(network, (await withBytes(ctx.db, item)).media).map(({ code, message, media_id }: PostProblem) => ({ code, message, ...(media_id ? { path: `media.${media_id}` } : {}) }))]
}

/** What a refusal does to the item. Nothing is public after any of these but an open outcome, which is uncertain. */
export async function metaFault(ctx: PublishContext, item: DueItem, error: MetaError): Promise<PublishOutcome> {
  const said = metaError(error)
  if (error.mayHaveApplied) return { state: 'uncertain', error: said }
  // Answering comments is a permission of its own: without it the account still posts, so only this answer stops.
  if (error.kind === 'permission_denied' && item.format === 'reply') return { state: 'failed', error: said }
  if (error.kind === 'auth_expired' || error.kind === 'auth_revoked' || error.kind === 'permission_denied') return credentialsRefused(ctx, error.kind === 'auth_expired' ? 'expired' : 'revoked', said)
  if (error.kind === 'rate_limited') return { state: 'held', kind: 'rate_limit', next_attempt_at: error.retryAt ?? ctx.now() + HOUR, error: said }
  // The day limit is counted over the last 24 hours, so room comes back through the day.
  if (error.kind === 'day_limit') return { state: 'held', kind: 'day_limit', next_attempt_at: ctx.now() + HOUR, error: said }
  if (error.kind === 'blocked') return { state: 'held', kind: 'rule', next_attempt_at: null, error: said }
  if (error.kind === 'server_error' || error.kind === 'network_error' || error.kind === 'not_ready') return soon(ctx, item, said)
  return { state: 'failed', error: said }
}

/**
 * A moment's trouble at Meta: Stump looks again in five minutes. The post keeps its own time meanwhile, so a long outage
 * ends like every other missed time: past three hours it waits for a person instead of going out by itself.
 */
export const soon = (ctx: PublishContext, item: DueItem, error: NetworkError): PublishOutcome => ctx.now() + 2 * RETRY_MS - item.scheduled_at <= LATE
  ? { state: 'held', kind: 'rate_limit', keeps_time: true, next_attempt_at: ctx.now() + RETRY_MS, error }
  : { state: 'held', kind: 'overdue', next_attempt_at: null, error, reason: `Meta did not take it within three hours of its time (${error.message}). Reschedule or drop it.` }
