import { xFor } from '../accounts/clients.ts'
import { shownHandle } from '../accounts/handle.ts'
import { deleteXPost, findOwnXPostByText, getXPost, publishXThread, quoteXPost, quoteXThread, uploadXMedia, validateXPost, type XContext, type XError, type XPostInput } from '../lib/x/index.ts'
import { credentialsRefused, notReady, partsToRemove, removeEach } from './held.ts'
import { postedParts, recordCall, savePart, textsOf } from './parts.ts'
import type { DueItem, PublishContext, PublishOutcome, Publisher } from './types.ts'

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

/**
 * One part of this item that landed although its answer was lost, read from the account's own timeline (D-5). It is
 * saved with the charge X made for it, which the lost answer left unrecorded.
 */
async function landed(client: XContext, userId: string, item: Pick<DueItem, 'id'>, part: number, sent: string, since: number, ctx: PublishContext) {
  const found = await findOwnXPostByText(client, { userId, text: sent, since: new Date(since - 60_000).toISOString() }, ctx.prices)
  if (!found.ok) return found
  await recordCall(ctx, { network: 'x', item_id: item.id, act: found.value.charge.act, units: found.value.charge.units, usd_micro: found.value.charge.usd_micro })
  if (!found.value.match) return { ok: true as const, post: null }
  const { id, url, text } = found.value.match
  const holder = await ctx.db.prepare('SELECT item_id FROM stump_item_parts WHERE network_id=? ORDER BY item_id=? LIMIT 1').bind(id, item.id).first<string>('item_id')
  // A post another item already holds is not this one: X refused this one as its duplicate.
  if (holder && holder !== item.id) return { ok: true as const, post: null }
  if (!holder) {
    const charge = quoteXPost(sent, ctx.prices)
    await recordCall(ctx, { network: 'x', item_id: item.id, act: charge.act, units: charge.units, usd_micro: charge.usd_micro })
    await savePart(ctx, item, { part, network_id: id, url, ref: null, text })
  }
  return { ok: true as const, post: { id, url } }
}

/** When this item was first sent, if X ever left one of its sends unanswered. */
const unansweredSince = (item: Pick<DueItem, 'id'>, ctx: PublishContext) => ctx.db.prepare(`SELECT MIN(at) AS at FROM stump_item_history WHERE item_id=?1 AND to_state='posting'
  AND EXISTS(SELECT 1 FROM stump_item_history WHERE item_id=?1 AND to_state='uncertain')`).bind(item.id).first<number>('at')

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
    const mediaIds: string[] = []
    for (const media of item.media) {
      const uploaded = await uploadXMedia(x, { bytes: media.bytes, mediaType: media.type, ...(media.alt ? { altText: media.alt } : {}) })
      await recordCall(ctx, { network: 'x', item_id: item.id, act: 'media_upload' })
      if (!uploaded.ok) return fault(ctx, uploaded.error, 0, null)
      mediaIds.push(uploaded.value.mediaId)
    }
    const parts = inputs(item, ctx.account.post_limit ?? 280, mediaIds)
    const replyTo = item.reply_to ? replyId(item.reply_to.url) ?? undefined : undefined
    let posted = (await postedParts(ctx, item)).map(part => ({ id: part.network_id, url: part.url }))
    // An earlier send X never answered may be up: X's timeline says so before anything is sent again.
    const first = posted.length ? null : await unansweredSince(item, ctx)
    if (first !== null) {
      const earlier = await landed(x, userId, item, 0, parts[0]!.text, first, ctx)
      if (!earlier.ok) return { state: 'uncertain', error: error(earlier.error) }
      if (earlier.post) posted = [earlier.post]
    }
    /** The account's own post holding part index's text. */
    const lookUp = async (index: number) => {
      const found = await landed(x, userId, item, index, parts[index]!.text, first ?? item.scheduled_at, ctx)
      return found.ok ? found.post : null
    }
    // Resuming: the part that stopped may have landed after all, so X is read before it is sent again.
    while (posted.length && posted.length < parts.length) {
      const found = await lookUp(posted.length)
      if (!found) break
      posted = [...posted, found]
    }
    while (posted.length < parts.length) {
      const result = await publishXThread(x, {
        parts, ...(replyTo ? { replyToId: replyTo } : {}), posted,
        onPosted: async (part, charge) => {
          await recordCall(ctx, { network: 'x', item_id: item.id, act: charge.act, units: charge.units, usd_micro: charge.usd_micro })
          await savePart(ctx, item, { part: part.index, network_id: part.id, url: part.url, ref: null, text: part.text })
        },
      }, ctx.prices)
      posted = result.posts.map(part => ({ id: part.id, url: part.url }))
      if (result.status === 'complete') break
      const e = result.error!, index = result.failedIndex ?? posted.length
      if (e.kind === 'unknown_outcome' || e.kind === 'duplicate_content') {
        // A lost answer, or X calling it a duplicate, may hide this very post: read the timeline first (D-5).
        const found = await lookUp(index)
        if (found) { posted = [...posted, found]; continue }
        // A lost first post is uncertain; a lost later part leaves the earlier ones up, partly posted,
        // and resuming reads X again before it sends that part (STUMP-PUBLISH-004.4).
        if (e.kind === 'unknown_outcome' && !posted.length) return { state: 'uncertain', error: error(e) }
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
    }
    return { state: 'posted', url: posted[0]!.url, network_id: posted[0]!.id, posted_at: ctx.now(), text: texts.join('\n\n'), followers }
  },

  async find(item, ctx) {
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const since = await unansweredSince(item, ctx)
    const found = await landed(opened.client, opened.credentials.network === 'x' ? opened.credentials.user_id : '', item, 0, item.text, since ?? ctx.now(), ctx)
    if (!found.ok) return { ok: false, message: `X could not be read: ${found.error.message}.` }
    return found.post ? { ok: true, url: found.post.url } : { ok: false, message: 'The account’s recent posts on X do not show it. If you can see it there, give its address as url.' }
  },

  async readBack(url, ctx) {
    const id = replyId(url)
    if (!id) return { ok: false, message: `${url} is not an X post address.` }
    const opened = await xFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const back = await getXPost(opened.client, id, ctx.prices, { owned: true })
    if (!back.ok) return { ok: false, message: back.error.message }
    await recordCall(ctx, { network: 'x', item_id: null, act: back.value.charge.act, units: back.value.charge.units, usd_micro: back.value.charge.usd_micro })
    if (opened.credentials.network === 'x' && back.value.authorId && back.value.authorId !== opened.credentials.user_id) return { ok: false, message: `${url} is not a post of ${shownHandle(ctx.account)}.` }
    return { ok: true, url: back.value.url, network_id: back.value.id, text: back.value.text, followers: back.value.authorFollowers }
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
  if (e.kind === 'duplicate_content') return { state: 'failed', error: { code: 'duplicate_content', message: e.message } }
  if (postedCount > 0 && first) return { state: 'partly_posted', ...first, posted_parts: postedCount, error: error(e) }
  return { state: 'failed', error: error(e) }
}
