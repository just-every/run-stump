import { xFor } from '../accounts/clients.ts'
import { shownHandle } from '../accounts/handle.ts'
import { deleteXPost, findOwnXPosts, getXPost, publishXThread, quoteXPost, quoteXRead, quoteXThread, sameXText, uploadXMedia, validateXPost, X_FIND_POSTS, type XContext, type XError, type XPostInput, type XPriceTable } from '../lib/x/index.ts'
import { credentialsRefused, notReady, partsToRemove, removeEach } from './held.ts'
import { claimPart, HELD_ELSEWHERE, isLaterPart, laterPart, postedParts, recordCall, savePart, textsOf, upSince } from './parts.ts'
import { unseen, type DueItem, type NetworkError, type PublishContext, type PublishOutcome, type Publisher } from './types.ts'

// X: posts, threads as reply chains, replies, polls and media with alt text
// through the company's own X app, each call charged from the company's price
// table. X takes no idempotency key, so a lost answer is looked up by text
// before anything else happens (STUMP-PUBLISH-004, STUMP-SURFACE-004).

const replyId = (url: string) => /\/status(?:es)?\/(\d{1,19})/.exec(url)?.[1] ?? null

function inputs(item: DueItem, limit: number, mediaIds: string[] = []): XPostInput[] {
  const poll = item.options.poll
  return textsOf(item).map((text, index) => ({
    text, weightedLimit: limit,
    ...(index === 0 && mediaIds.length ? { mediaIds } : {}),
    ...(index === 0 && poll ? { poll: { options: poll.options, durationMinutes: poll.duration_minutes ?? Math.round((poll.expires_in ?? 86_400) / 60) } } : {}),
  }))
}

const error = (e: XError) => ({ code: e.code ?? e.kind, message: e.message })

/** How long after a lost answer an empty timeline still proves nothing: X may not list the post yet. */
const SETTLES_MS = 5 * 60_000
/** How many edited posts one look opens to compare the text they went out with. */
const EDITED_READS = 5

/** What looking for a post whose answer was lost may cost at most: two looks at the timeline and the edited posts it opens. */
export const lookUpCeiling = (prices: XPriceTable) => quoteXRead(2 * X_FIND_POSTS + EDITED_READS, prices, true).usd_micro

interface Sends { first: number; lost: number | null; unsettled: boolean }

/** When this item was first sent, and when X last left a send of it unanswered. */
async function sendsOf(item: Pick<DueItem, 'id' | 'scheduled_at'>, ctx: PublishContext): Promise<Sends> {
  const row = await ctx.db.prepare(`SELECT MIN(CASE WHEN to_state='posting' THEN at END) AS first,
    MAX(CASE WHEN to_state IN ('uncertain','partly_posted') AND reason IN ('unknown_outcome','no_id','publisher_error') THEN at END) AS lost,
    COALESCE(MAX(to_state='uncertain'),0) AS unsettled FROM stump_item_history WHERE item_id=?`)
    .bind(item.id).first<{ first: number | null; lost: number | null; unsettled: number }>()
  return { first: row?.first ?? item.scheduled_at, lost: row?.lost ?? null, unsettled: row?.unsettled === 1 }
}

type Post = { id: string; url: string }
/** post: it is up, and saved as this item's. unknown: X could not say. elsewhere: only posts another item holds show this text. */
type Look = { post: Post } | { post: null; elsewhere: boolean; unknown: NetworkError | null }

/**
 * Looks for one part of this item among the account's own posts, when X never answered its send (D-5): the oldest
 * post with its text, under the post it answers, that no other item holds. A look that could not see everything says so.
 */
async function lookFor(client: XContext, userId: string, item: DueItem, part: { index: number; text: string; under: string | null }, sends: Sends, ctx: PublishContext): Promise<Look> {
  const unknown = (code: string, message: string): Look => ({ post: null, elsewhere: false, unknown: { code, message } })
  const charged = (charge: { act: string; units: number; usd_micro: number }) => recordCall(ctx, { network: 'x', item_id: item.id, act: charge.act, units: charge.units, usd_micro: charge.usd_micro })
  const since = sends.first - 60_000
  let elsewhere = false
  // The second look, only when the account has posted more than one look returns, reads the time its sends went out in.
  for (const until of [undefined, sends.lost === null ? null : sends.lost + 60_000]) {
    if (until === null) break
    const found = await findOwnXPosts(client, { userId, text: part.text, inReplyToId: part.under, since: new Date(since).toISOString(),
      ...(until === undefined ? {} : { until: new Date(until).toISOString() }) }, ctx.prices)
    if (!found.ok) return unknown('x_not_read', `X could not be read, so nothing was sent again: ${found.error.message}`)
    await charged(found.value.charge)
    for (const match of found.value.matches) {
      if (await claimPart(ctx, item, { part: part.index, network_id: match.id, url: match.url, ref: null, text: match.text }, match.versions, { network: 'x', ...quoteXPost(part.text, ctx.prices) })) return { post: { id: match.id, url: match.url } }
      elsewhere = true
    }
    // An edited post shows its new text; the one it went out with is its first version's.
    const held = new Set((await ctx.db.prepare(`SELECT j.key AS n FROM json_each(?1) j WHERE ${HELD_ELSEWHERE('j.value', '?2', '?3', '?4')}`)
      .bind(JSON.stringify(found.value.edited.map(post => post.versions)), ctx.account.id, item.id, part.index).all<{ n: number }>()).results.map(row => row.n))
    const edited = found.value.edited.filter((_post, index) => !held.has(index))
    for (const post of edited.slice(0, EDITED_READS)) {
      const first = await getXPost(client, post.versions[0]!, ctx.prices, { owned: true })
      if (!first.ok) return unknown('x_not_read', `X could not show how ${post.url} read before it was edited, so nothing was sent again: ${first.error.message}`)
      await charged(first.value.charge)
      if (sameXText(part.text, first.value.text, part.under !== null)
        && await claimPart(ctx, item, { part: part.index, network_id: post.id, url: post.url, ref: null, text: post.text }, post.versions, { network: 'x', ...quoteXPost(part.text, ctx.prices) })) return { post: { id: post.id, url: post.url } }
    }
    if (edited.length > EDITED_READS) return unknown('x_not_shown', 'The account has edited many posts since this one was sent, so X cannot show whether it is up. Look at the account on X, then settle it with its address, or as not posted and draft it again.')
    if (found.value.complete) {
      const again = sends.lost === null ? 0 : sends.lost + SETTLES_MS
      return ctx.now() < again
        ? unknown('x_not_shown', `X does not show it yet, and may still list it. Nothing was sent again. Ask again after ${new Date(again).toISOString()}, or give its address if you can see it on X.`)
        : { post: null, elsewhere, unknown: null }
    }
  }
  return unknown('x_not_shown', `The account has posted more than ${X_FIND_POSTS} times since this one was sent, so X cannot show whether it is up. Look at the account on X, then settle it with its address, or as not posted and draft it again.`)
}

export const xPublisher: Publisher = {
  async check(item, ctx) {
    if (item.format === 'pitch') return [{ code: 'format_unsupported', message: 'A pitch goes to its recipient, not to X.' }]
    if (item.reply_to && !replyId(item.reply_to.url)) return [{ code: 'reply_target_invalid', message: `${item.reply_to.url} is not an X post address.` }]
    const placeholderMedia = item.media.map((_media, index) => String(index + 1))
    return inputs(item, ctx.account.post_limit ?? 280, placeholderMedia).flatMap((input, index) => {
      const bad = validateXPost(input)
      return bad ? [{ code: bad.code ?? bad.kind, message: bad.message, ...(item.format === 'thread' ? { path: `parts[${index}]` } : {}) }] : []
    })
  },

  quote(item, prices) { return quoteXThread(textsOf(item), prices).usd_micro },

  async publish(item, ctx) {
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return notReady(opened)
    const x = opened.client, userId = opened.credentials.network === 'x' ? opened.credentials.user_id : ''
    const limit = ctx.account.post_limit ?? 280
    let parts = inputs(item, limit)
    const replyTo = item.reply_to ? replyId(item.reply_to.url) : null
    let posted: Post[] = (await postedParts(ctx, item)).map(part => ({ id: part.network_id, url: part.url }))
    let sentNow = false, wentUp: number | null = null
    const sends = await sendsOf(item, ctx)
    const look = () => lookFor(x, userId, item, { index: posted.length, text: parts[posted.length]!.text, under: posted.at(-1)?.id ?? replyTo }, sends, ctx)
    const stop = (error: NetworkError): PublishOutcome => posted[0]
      ? { state: 'partly_posted', url: posted[0].url, network_id: posted[0].id, posted_parts: posted.length, error } : { state: 'uncertain', error }
    // An earlier send X never answered may be up, and so may the part a thread stopped at: X's timeline says so before anything is sent again.
    while ((posted.length || sends.unsettled) && posted.length < parts.length) {
      const seen = await look()
      if (seen.post) { posted = [...posted, seen.post]; continue }
      if (seen.unknown) return stop(seen.unknown)
      break
    }
    // The pictures go with the first post, so they are uploaded only while that one is still to be sent.
    if (!posted.length && item.media.length) {
      const mediaIds: string[] = []
      for (const media of item.media) {
        const uploaded = await uploadXMedia(x, { bytes: media.bytes, mediaType: media.type, ...(media.alt ? { altText: media.alt } : {}) })
        await recordCall(ctx, { network: 'x', item_id: item.id, act: 'media_upload' })
        if (!uploaded.ok) return fault(ctx, uploaded.error, 0, null)
        mediaIds.push(uploaded.value.mediaId)
      }
      parts = inputs(item, limit, mediaIds)
    }
    while (posted.length < parts.length) {
      const result = await publishXThread(x, {
        parts, ...(replyTo ? { replyToId: replyTo } : {}), posted,
        onPosted: async (part, charge) => {
          sentNow = true
          await recordCall(ctx, { network: 'x', item_id: item.id, act: charge.act, units: charge.units, usd_micro: charge.usd_micro })
          await savePart(ctx, item, { part: part.index, network_id: part.id, url: part.url, ref: null, text: part.text })
        },
      }, ctx.prices)
      posted = result.posts.map(part => ({ id: part.id, url: part.url }))
      if (result.status === 'complete') break
      const e = result.error!
      if (e.kind === 'unknown_outcome' || e.kind === 'duplicate_content') {
        // A lost answer, or X calling it a duplicate, may hide this very post: read the timeline first (D-5).
        const seen = await look()
        if (seen.post) { posted = [...posted, seen.post]; sentNow ||= e.kind === 'unknown_outcome'; continue }
        // A lost first post is uncertain, and so is one X calls a duplicate after losing its answer; a lost later part leaves
        // the earlier ones up, partly posted, and resuming reads X again before it sends that part (STUMP-PUBLISH-004.4).
        if (e.kind === 'unknown_outcome' || (sends.unsettled && !seen.elsewhere)) return stop(error(e))
      }
      return fault(ctx, e, posted.length, posted[0] ? { url: posted[0].url, network_id: posted[0].id } : null)
    }
    // Posted only once every part reads back from X with its id and URL (D-5); each read is an owned read.
    const texts: string[] = []
    let followers: number | null = null
    for (const part of posted) {
      const back = await getXPost(x, part.id, ctx.prices, { owned: true })
      if (back.ok) await recordCall(ctx, { network: 'x', item_id: item.id, act: back.value.charge.act, units: back.value.charge.units, usd_micro: back.value.charge.usd_micro })
      if (!back.ok) return { state: 'uncertain', error: { code: 'readback_failed', message: back.error.message } }
      texts.push(back.value.text)
      followers ??= back.value.authorFollowers
      wentUp ??= upSince(back.value.createdAt, ctx)
    }
    return { state: 'posted', url: posted[0]!.url, network_id: posted[0]!.id, posted_at: sentNow ? ctx.now() : wentUp ?? ctx.now(), text: texts.join('\n\n'), followers, ...(sentNow ? {} : { found: true }) }
  },

  async find(item, ctx) {
    const [saved] = await postedParts(ctx, item)
    if (saved) return { ok: true, url: saved.url }
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const seen = await lookFor(opened.client, opened.credentials.network === 'x' ? opened.credentials.user_id : '', item,
      { index: 0, text: textsOf(item)[0]!, under: item.reply_to ? replyId(item.reply_to.url) : null }, await sendsOf(item, ctx), ctx)
    if (seen.post) return { ok: true, url: seen.post.url }
    return { ok: false, absent: !seen.unknown, message: seen.unknown?.message ?? 'The account’s recent posts on X do not show it. If you can see it there, give its address as url.' }
  },

  async readBack(url, ctx, item) {
    const id = replyId(url)
    if (!id) return { ok: false, message: `${url} is not an X post address.` }
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const back = await getXPost(opened.client, id, ctx.prices, { owned: true })
    if (!back.ok) return unseen(back.error)
    await recordCall(ctx, { network: 'x', item_id: item?.id ?? null, act: back.value.charge.act, units: back.value.charge.units, usd_micro: back.value.charge.usd_micro })
    if (opened.credentials.network === 'x' && back.value.authorId && back.value.authorId !== opened.credentials.user_id) return { ok: false, message: `${url} is not a post of ${shownHandle(ctx.account)}.` }
    if (item && isLaterPart(item, back.value.text)) return { ok: false, message: laterPart(url) }
    // Settled by its address, it is this item's post, with the charge X made for it when its answer was lost.
    if (item && !await claimPart(ctx, item, { part: 0, network_id: back.value.id, url: back.value.url, ref: null, text: back.value.text }, back.value.versions, { network: 'x', ...quoteXPost(textsOf(item)[0]!, ctx.prices) })) {
      return { ok: false, message: `${url} is already recorded for another item.` }
    }
    return { ok: true, url: back.value.url, network_id: back.value.id, text: back.value.text, followers: back.value.authorFollowers, posted_at: upSince(back.value.createdAt, ctx) }
  },

  async remove(entry, ctx) {
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { outcome: 'failed', error: opened.message }
    return removeEach(await partsToRemove(ctx, ctx.account.id, entry.network_id), async id => {
      const gone = await deleteXPost(opened.client, id)
      if (gone.ok) return { outcome: 'deleted' }
      if (gone.error.kind === 'not_found') return { outcome: 'not_found' }
      if (gone.error.kind === 'auth_revoked') await credentialsRefused(ctx, /expired/i.test(gone.error.message) ? 'expired' : 'revoked', error(gone.error))
      return { outcome: 'failed', error: gone.error.message }
    })
  },
}

async function fault(ctx: PublishContext, e: XError, postedCount: number, first: { url: string; network_id: string } | null): Promise<PublishOutcome> {
  // A 401: X refused the account's access token, revoked (or expired, when X says so).
  if (e.kind === 'auth_revoked') return credentialsRefused(ctx, /expired/i.test(e.message) ? 'expired' : 'revoked', error(e))
  // Exhausted credits wait for a person to add them; a rate limit waits for its window, never a blind retry.
  if (e.kind === 'credits_exhausted') return { state: 'held', kind: 'credits', next_attempt_at: null, error: { code: 'credits_exhausted', message: e.message } }
  if (e.kind === 'rate_limited') return { state: 'held', kind: 'rate_limit', next_attempt_at: e.resetAt ? Date.parse(e.resetAt) : null, error: error(e) }
  if (postedCount > 0 && first) return { state: 'partly_posted', ...first, posted_parts: postedCount, error: error(e) }
  return { state: 'failed', error: error(e) }
}
