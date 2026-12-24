import { mastodonFor } from '../accounts/clients.ts'
import { shownHandle } from '../accounts/handle.ts'
import { htmlToText, statusIdIn, type MastodonClient, type NetworkError as MastodonError, type Result, type StatusDraft, type ThreadItem, type ThreadPosted, type Visibility } from '../lib/mastodon/index.ts'
import { credentialsRefused, notReady, partsToRemove, removeEach } from './held.ts'
import { claimPart, isLaterPart, laterPart, partKey, postedParts, recordCall, savePart, textsOf, upSince } from './parts.ts'
import { unseen, type DueItem, type NetworkError, type Problem, type PublishContext, type PublishOutcome, type Publisher } from './types.ts'

// Mastodon: statuses on the account's own instance at that instance's limits,
// with content warnings, visibility, polls, media with alt text and threads
// as reply chains, each sent with an Idempotency-Key (STUMP-PUBLISH-003).

/** Everyone, as the approval says, unless the draft chose otherwise: left unsaid, each server applies a default of its own, and some hide the post from visitors. */
const visibility = (item: DueItem): Visibility => {
  const value = item.options.visibility ?? 'public'
  return value === 'followers' ? 'private' : value
}

function drafts(item: DueItem): Array<Omit<StatusDraft, 'inReplyToId'>> {
  const poll = item.options.poll
  return textsOf(item).map((text, index) => ({
    text,
    ...(index === 0 && item.options.content_warning ? { spoilerText: item.options.content_warning } : {}),
    visibility: visibility(item),
    ...(index === 0 && poll ? { poll: { options: poll.options, expiresInSeconds: poll.expires_in ?? (poll.duration_minutes ?? 1440) * 60, ...(poll.multiple ? { multiple: true } : {}) } } : {}),
    ...(index === 0 && item.media.length ? { mediaIds: item.media.map(media => media.id), mediaDescriptions: item.media.map(media => media.alt) } : {}),
  }))
}

/** The status at an address: on this instance by the id it ends with, otherwise through the instance's search (with the client's timeout). */
async function replyTarget(client: MastodonClient, url: string): Promise<Result<string | null>> {
  const target = new URL(url), here = target.origin === client.origin ? statusIdIn(target) : null
  if (here) return { ok: true, value: here }
  const found = await client.searchStatus(url)
  if (found.ok || found.error.kind !== 'forbidden') return found
  return { ok: false, error: { ...found.error, code: 'reply_lookup_not_allowed', message: `${client.origin} does not let Stump look up posts on other servers for this account, so it cannot answer ${url}. Reconnect the account, then send the answer again.` } }
}

const error = (e: MastodonError) => ({ code: e.code ?? e.kind, message: e.message })

/** How long after a lost answer a look that finds nothing still proves nothing: the server may still be working on the request. */
const SETTLES_MS = 5 * 60_000
/** A look that could not say. Its reason in the item's history is not another lost answer. */
const UNREAD = 'mastodon_not_read', UNSHOWN = 'mastodon_not_shown'

interface Sends { first: number; lost: number | null; unsettled: boolean }

/** When this item was first sent, and when the instance last left a send of it unanswered. */
async function sendsOf(item: Pick<DueItem, 'id' | 'scheduled_at'>, ctx: PublishContext): Promise<Sends> {
  const row = await ctx.db.prepare(`SELECT MIN(CASE WHEN to_state='posting' THEN at END) AS first,
    MAX(CASE WHEN to_state IN ('uncertain','partly_posted') AND reason IN ('server_error','timeout','network','unreadable_answer','not_a_status','publisher_error') THEN at END) AS lost,
    COALESCE(MAX(to_state='uncertain'),0) AS unsettled FROM stump_item_history WHERE item_id=?`)
    .bind(item.id).first<{ first: number | null; lost: number | null; unsettled: number }>()
  return { first: row?.first ?? item.scheduled_at, lost: row?.lost ?? null, unsettled: row?.unsettled === 1 }
}

/** post: it is up, and saved as this item's. unknown: the instance could not say. Neither: it was read and does not hold it. */
interface Look { post: { id: string; url: string; uri: string } | null; unknown: NetworkError | null }

/**
 * Looks for one part of this item among the account's own statuses, when the instance never answered its send (D-5): the
 * oldest with its text, under the one it answers, that no other item holds. A look that could not see everything says so.
 */
async function lookFor(client: MastodonClient, accountId: string, item: DueItem, part: { index: number; draft: Omit<StatusDraft, 'inReplyToId'>; under: string | null; known?: string[] }, sends: Sends, ctx: PublishContext): Promise<Look> {
  const unknown = (code: string, message: string): Look => ({ post: null, unknown: { code, message } })
  const found = await client.findPostedStatuses({ accountId, text: part.draft.text, spoilerText: part.draft.spoilerText ?? '', inReplyToId: part.under, sinceMs: sends.first - 60_000, known: part.known })
  await recordCall(ctx, { network: 'mastodon', item_id: item.id, act: 'read' })
  if (!found.ok) return unknown(UNREAD, `${client.origin} could not be read, so nothing was sent again: ${found.error.message}`)
  for (const { id, url, uri } of found.value.matches) {
    if (await claimPart(ctx, item, { part: part.index, network_id: id, url, ref: { uri }, text: null }, [id], { network: 'mastodon', act: 'post', units: 1, usd_micro: 0 })) return { post: { id, url, uri }, unknown: null }
  }
  if (!found.value.complete) return unknown(UNSHOWN, `The account has posted a lot, edited a post or posted much the same words around the time this one was sent, so its server cannot show for sure whether it is up. Look at the account there, then ${part.index ? 'post what is missing by hand.' : 'settle it with its address, or as not posted and draft it again.'}`)
  const again = sends.lost === null ? 0 : sends.lost + SETTLES_MS
  if (ctx.now() < again) return unknown(UNSHOWN, `${client.origin} does not show it yet, and may still be working on it. Nothing was sent again. Ask again after ${new Date(again).toISOString()}, or give its address if you can see it there.`)
  return { post: null, unknown: null }
}

export const mastodonPublisher: Publisher = {
  async check(item, ctx) {
    if (item.format === 'pitch') return [{ code: 'format_unsupported', message: 'A pitch goes to its recipient, not to Mastodon.' }]
    const opened = await mastodonFor(ctx.env, ctx.account)
    if (!opened.ok) return [{ code: 'account_not_ready', message: opened.message }]
    const problems: Problem[] = []
    for (const [index, draft] of drafts(item).entries()) {
      const checked = await opened.client.check(draft)
      if (!checked.ok) problems.push(...(checked.error.problems ?? [error(checked.error)]).map(problem => ({ ...problem, ...(item.format === 'thread' ? { path: `parts[${index}]` } : {}) })))
    }
    return problems
  },

  async publish(item, ctx) {
    const opened = await mastodonFor(ctx.env, ctx.account)
    if (!opened.ok) return notReady(opened)
    const { client } = opened
    const prior = await postedParts(ctx, item), sends = await sendsOf(item, ctx)
    let done: ThreadPosted[] = prior.map(part => ({ key: partKey(item, part.part), status: { id: part.network_id, url: part.url, uri: String(part.ref?.uri ?? part.url) } }))
    const first = () => done[0] ? { url: done[0].status.url, network_id: done[0].status.id } : null
    const stop = (error: NetworkError): PublishOutcome => { const up = first(); return up ? { state: 'partly_posted', ...up, posted_parts: done.length, error } : { state: 'uncertain', error } }
    /** A request before this try's send failed. That says nothing about an earlier send the instance never answered. */
    const before = async (e: MastodonError) => {
      const outcome = await fault(ctx, e, done.length, first())
      return (outcome.state === 'failed' || outcome.state === 'held') && sends.unsettled ? stop({ code: UNREAD, message: `${client.origin} could not be read, so nothing was sent again: ${e.message}` }) : outcome
    }
    const account = await client.account()
    if (!account.ok) return before(account.error)
    const sent = drafts(item)
    if (item.media.length) {
      const ids: string[] = []
      for (const media of item.media) {
        const uploaded = await client.uploadMedia({ bytes: media.bytes, mimeType: media.type, filename: media.name, ...(media.alt ? { description: media.alt } : {}) })
        await recordCall(ctx, { network: 'mastodon', item_id: item.id, act: 'media_upload' })
        if (!uploaded.ok) return before(uploaded.error)
        ids.push(uploaded.value.id)
      }
      sent[0] = { ...sent[0]!, mediaIds: ids, mediaDescriptions: item.media.map(media => media.alt) }
    }
    let parent: string | null = null
    if (item.reply_to) {
      const found = await replyTarget(client, item.reply_to.url)
      if (!found.ok) return before(found.error)
      parent = found.value
      const missing = { code: 'reply_target_not_found', message: `${client.origin} could not find ${item.reply_to.url}.` }
      if (!parent) return sends.unsettled ? stop(missing) : { state: 'failed', error: missing }
    }
    const threadItems: ThreadItem[] = sent.map((draft, index) => ({ key: partKey(item, index), draft: index === 0 && parent ? { ...draft, inReplyToId: parent } as StatusDraft : draft }))
    const look = async () => {
      const index = done.length, seen = await lookFor(client, account.value.id, item, { index, draft: sent[index]!, under: index === 0 ? parent : done[index - 1]!.status.id, known: done.map(posted => posted.status.id) }, sends, ctx)
      if (seen.post) done = [...done, { key: threadItems[index]!.key, status: seen.post }]
      return seen
    }
    // An earlier send the instance never answered may be up, and so may the part a thread stopped at then: its own statuses say so before anything is sent again. A part it refused is up only where a person posted it since, so a look that cannot say stops nothing.
    const unanswered = sends.lost !== null || sends.unsettled
    while ((done.length || unanswered) && done.length < threadItems.length) {
      const seen = await look()
      if (seen.unknown && unanswered) return stop(seen.unknown)
      if (!seen.post) break
    }
    let sentNow = false, wentUp: number | null = null
    while (done.length < threadItems.length) {
      sentNow = true
      const outcome = await client.publishThread(threadItems, done)
      for (const posted of outcome.posted.slice(done.length)) {
        await recordCall(ctx, { network: 'mastodon', item_id: item.id, act: 'post' })
        // An answer about somebody else's status says nothing about this one.
        if (posted.status.accountId && posted.status.accountId !== account.value.id) return stop({ code: 'not_a_status', message: `${client.origin} answered with a post of another account.` })
        await savePart(ctx, item, { part: done.length, network_id: posted.status.id, url: posted.status.url, ref: { uri: posted.status.uri }, text: null })
        done = [...done, posted]
      }
      if (!outcome.failure) break
      const failure = outcome.failure
      if (failure.error.outcomeUnknown) {
        // The answer was lost: look for the status by its exact text before deciding anything (D-5).
        if ((await look()).post) continue
        // A lost first status is uncertain; a lost later part leaves the earlier ones up, partly posted (STUMP-PUBLISH-004.4).
        return stop(error(failure.error))
      }
      return fault(ctx, failure.error, done.length, first())
    }
    // Posted only once every part reads back from the instance with its own id and URL.
    const texts: string[] = []
    let followers: number | null = null, note: string | undefined
    for (const posted of done) {
      const back = await client.readBack(posted.status.id)
      await recordCall(ctx, { network: 'mastodon', item_id: item.id, act: 'read' })
      if (!back.ok) return { state: 'uncertain', error: { code: 'readback_failed', message: back.error.message } }
      texts.push(back.value.sourceText ?? back.value.plainText)
      followers ??= back.value.accountFollowers
      wentUp ??= upSince(back.value.createdAt, ctx)
      // A server can narrow or widen who sees a post, as Mastodon does for an account its moderators limited.
      const shown = back.value.visibility, asked = visibility(item)
      if (shown && shown !== asked) note ??= `${client.origin} published it as "${shown}", not "${asked}" as asked, so other people can see it than the draft said.`
    }
    return { state: 'posted', ...first()!, posted_at: sentNow ? ctx.now() : wentUp ?? ctx.now(), text: texts.join('\n\n'), followers, ...(sentNow ? {} : { found: true }), ...(note ? { note } : {}) }
  },

  async find(item, ctx) {
    const [saved] = await postedParts(ctx, item)
    if (saved) return { ok: true, url: saved.url }
    const opened = await mastodonFor(ctx.env, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const { client } = opened, unread = (e: MastodonError) => ({ ok: false as const, message: `${client.origin} could not be read: ${e.message}` })
    const account = await client.account()
    if (!account.ok) return unread(account.error)
    const target: Result<string | null> = item.reply_to ? await replyTarget(client, item.reply_to.url) : { ok: true, value: null }
    if (!target.ok) return unread(target.error)
    if (item.reply_to && !target.value) return { ok: false, message: `${client.origin} could not find ${item.reply_to.url}, so it cannot show whether the answer to it is up. If you can see it there, give its address as url.` }
    const seen = await lookFor(client, account.value.id, item, { index: 0, draft: drafts(item)[0]!, under: target.value }, await sendsOf(item, ctx), ctx)
    if (seen.post) return { ok: true, url: seen.post.url }
    return { ok: false, absent: !seen.unknown, message: seen.unknown?.message ?? `The account’s recent posts on ${client.origin} do not show it. If you can see it there, give its address as url.` }
  },

  async recent(since, ctx) {
    const opened = await mastodonFor(ctx.env, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const { client } = opened, account = await client.account(), seen = account.ok ? await client.recentStatuses(account.value.id, since) : account
    if (!seen.ok) return { ok: false, message: `${client.origin} could not be read: ${seen.error.message}` }
    return { ok: true, posts: seen.value.statuses.map(status => ({ id: status.id, url: status.url, text: htmlToText(status.contentHtml), at: Date.parse(status.createdAt) })), complete: seen.value.complete }
  },

  async readBack(url, ctx, item) {
    const back = await mastodonReadBack(url, ctx)
    if (back.ok && item && isLaterPart(item, back.text)) return { ok: false, message: laterPart(url) }
    // Settled by its address, it is this item's post.
    if (back.ok && item && !await claimPart(ctx, item, { part: 0, network_id: back.network_id, url: back.url, ref: { uri: back.uri }, text: null }, [back.network_id], { network: 'mastodon', act: 'post', units: 1, usd_micro: 0 })) {
      return { ok: false, message: `${url} is already recorded for another item.` }
    }
    return back
  },

  async remove(entry, ctx) {
    const opened = await mastodonFor(ctx.env, ctx.account)
    if (!opened.ok) return { outcome: 'failed', error: opened.message }
    return removeEach(await partsToRemove(ctx, ctx.account.id, entry.network_id), async id => {
      const gone = await opened.client.deleteStatus(id)
      if (gone.ok) return { outcome: gone.value.alreadyGone ? 'not_found' : 'deleted' }
      if (gone.error.kind === 'not_found') return { outcome: 'not_found' }
      if (gone.error.kind === 'auth_revoked' || gone.error.kind === 'client_invalid') await credentialsRefused(ctx, 'revoked', error(gone.error))
      return { outcome: 'failed', error: gone.error.message }
    })
  },
}

export async function mastodonReadBack(url: string, ctx: PublishContext) {
  const opened = await mastodonFor(ctx.env, ctx.account)
  if (!opened.ok) return { ok: false as const, message: opened.message }
  const found = await replyTarget(opened.client, url)
  if (!found.ok) return unseen(found.error)
  const id = found.value
  if (!id) return { ok: false as const, message: `${opened.client.origin} could not find ${url}.` }
  const back = await opened.client.readBack(id)
  if (!back.ok) return unseen(back.error)
  if (back.value.accountId && opened.credentials.network === 'mastodon') {
    const me = await opened.client.account()
    if (!me.ok) return unseen(me.error)
    if (me.value.id !== back.value.accountId) return { ok: false as const, message: `${url} is not a post of ${shownHandle(ctx.account)}.` }
  }
  return { ok: true as const, url: back.value.url, uri: back.value.uri, network_id: back.value.id, text: back.value.sourceText ?? back.value.plainText, posted_at: upSince(back.value.createdAt, ctx), followers: back.value.accountFollowers }
}

async function fault(ctx: PublishContext, e: MastodonError, postedCount: number, first: { url: string; network_id: string } | null = null): Promise<PublishOutcome> {
  // A 401: the instance refused the token (revoked by the person, or the app removed).
  if (e.kind === 'auth_revoked' || e.kind === 'client_invalid') return credentialsRefused(ctx, 'revoked', error(e))
  if (e.kind === 'rate_limited') return { state: 'held', kind: 'rate_limit', next_attempt_at: e.retryAtMs ?? null, error: error(e) }
  if (postedCount > 0 && first) return { state: 'partly_posted', ...first, posted_parts: postedCount, error: error(e) }
  if (e.outcomeUnknown) return { state: 'uncertain', error: error(e) }
  return { state: 'failed', error: error(e) }
}
