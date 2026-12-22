import { metaFor } from '../accounts/clients.ts'
import {
  answerMediaComment, captionProblems, INSTAGRAM_ALT_MAX, INSTAGRAM_PICTURES_MAX, publishContainer, readCommentReplies, readMedia, readMediaComment, readPublishingLimit, recentMedia, type MetaError, type MetaOutcome,
} from '../lib/meta/index.ts'
import { shownHandle } from '../accounts/handle.ts'
import { notReady } from './held.ts'
import { keptContainer, prepareContainer } from './instagram-container.ts'
import { answersOf, atAddress, findSent, sendsOf, type ReadSince } from './meta-find.ts'
import { answerTo, metaError, metaFault, sharedProblems, targetComment, type MetaAccount } from './meta-post.ts'
import { metaRemove } from './meta-remove.ts'
import { claimPart, postedParts, recordCall, savePart } from './parts.ts'
import type { DueItem, PublishContext, PublishOutcome, Publisher } from './types.ts'

// Posts on the company's own Instagram professional account through its Meta
// app: one picture or several with a caption, and answers to comments on them
// (STUMP-PUBLISH-014, D-4, D-5). Instagram has no text-only post.

const HOUR = 3_600_000
const call = (ctx: PublishContext, item_id: string | null, act: string) => recordCall(ctx, { network: 'instagram', item_id, act })
const answerUrl = (item: DueItem, id: string) => `${item.reply_to!.url.replace(/\/+$/, '')}/r/${id}/`
const unread = (error: MetaError): PublishOutcome => ({ state: 'uncertain', error: { code: 'readback_failed', message: metaError(error).message } })

export const instagramPublisher: Publisher = {
  async check(item, ctx) {
    const problems = await sharedProblems('instagram', 'Instagram', item, ctx)
    problems.push(...captionProblems(item.text ?? ''))
    if (item.format !== 'post') return problems
    if (!item.media.length) problems.push({ code: 'picture_required', message: 'Instagram takes no post without a picture. Attach a JPEG with stump.items.media.' })
    if (item.media.length > INSTAGRAM_PICTURES_MAX) problems.push({ code: 'pictures_too_many', message: `The post has ${item.media.length} pictures; Instagram takes ${INSTAGRAM_PICTURES_MAX}.` })
    if (item.media.some(picture => (picture.alt?.length ?? 0) > INSTAGRAM_ALT_MAX)) problems.push({ code: 'alt_text_long', message: `Instagram takes ${INSTAGRAM_ALT_MAX} characters of alt text for each picture.` })
    if (item.options.link) problems.push({ code: 'link_unsupported', message: 'Instagram shows no link preview, and an address in a caption cannot be tapped. Leave the link out, or point to the link in the profile.' })
    // Meta's servers fetch the picture from here.
    if (ctx.env.AUTH_LOCAL === 'true') problems.push({ code: 'pictures_unreachable', message: 'Instagram fetches each picture from Stump over the public web, and this installation runs on your own computer. Publish from a deployed installation, or give the post to a person with stump.handoffs.prepare.' })
    return problems
  },

  async publish(item, ctx) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return notReady(opened)
    const account: MetaAccount = { ctx, api: opened.client, creds: opened.credentials }
    return item.format === 'reply' ? answerComment(account, item) : publishPost(account, item)
  },

  async find(item, ctx) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const saved = (await postedParts(ctx, item))[0]
    if (saved?.url) return { ok: true, url: saved.url }
    const account: MetaAccount = { ctx, api: opened.client, creds: opened.credentials }, comment = await targetComment(ctx, item), thread = comment ? await threadOf(account, comment) : null
    if (thread && !thread.ok) return { ok: false, message: thread.error.message }
    const read = thread ? ownAnswers(account, item, thread.value) : ownPosts(account)
    const look = await findSent(ctx, item, read, await sendsOf(ctx, item) ?? { first: item.scheduled_at, last: item.scheduled_at, lost: true })
    return look.found ? { ok: true, url: look.found.url } : { ok: false, message: look.error?.message ?? look.unsure?.message ??'The account\'s recent posts do not show it. If you can see it there, give its address as url.' }
  },

  async readBack(url, ctx, item) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const saved = item && (await postedParts(ctx, item)).find(part => part.url === url)
    if (saved) {
      const back = item.format === 'reply' ? await readMediaComment(opened.client, saved.network_id) : await readMedia(opened.client, saved.network_id)
      return back.ok ? { ok: true, url, network_id: saved.network_id, text: back.value.text } : { ok: false, message: back.error.message }
    }
    const posts = await recentMedia(opened.client, opened.credentials.ig_id!)
    if (!posts.ok) return { ok: false, message: posts.error.message }
    const post = atAddress(posts.value, url)
    if (!post) return { ok: false, message: `${url} is not among the newest 100 posts of ${shownHandle(ctx.account)}.` }
    if (item && !await claimPart(ctx, item, { part: 0, network_id: post.id, url: post.url, ref: null, text: post.text }, [post.id], { network: 'instagram', act: 'found', units: 1, usd_micro: 0 })) return { ok: false, message: `${url} is already recorded for another item.` }
    return { ok: true, url: post.url, network_id: post.id, text: post.text }
  },

  remove: metaRemove,
}

async function publishPost(account: MetaAccount, item: DueItem): Promise<PublishOutcome> {
  const { ctx, api, creds } = account, igId = creds.ig_id!
  const saved = (await postedParts(ctx, item))[0]
  if (saved) return confirmPost(account, item, saved.network_id)
  const kept = await keptContainer(account, item)
  if (!kept.ok) return metaFault(ctx, item, kept.error)
  const before = await sendsOf(ctx, item)
  if (before && kept.value?.status !== 'FINISHED') {
    // Its container was published, or is gone and cannot say: the account's own posts decide.
    const look = await findSent(ctx, item, ownPosts(account), before)
    if (look.error) return metaFault(ctx, item, look.error)
    if (look.found) return confirmPost(account, item, look.found.id)
    if (look.unsure) return { state: 'uncertain', error: look.unsure }
    if (kept.value?.status === 'PUBLISHED') return { state: 'uncertain', error: { code: 'published_not_listed', message: 'Instagram says the post was published and does not list it yet.' } }
  }
  const quota = await readPublishingLimit(api, igId)
  if (!quota.ok) return metaFault(ctx, item, quota.error)
  if (quota.value.used !== null && quota.value.total !== null && quota.value.used >= quota.value.total) {
    return { state: 'held', kind: 'day_limit', next_attempt_at: ctx.now() + HOUR, error: { code: 'daily_limit', message: `Instagram has taken ${quota.value.used} posts from this account through apps in the last 24 hours, its limit of ${quota.value.total}.` } }
  }
  const usable = kept.value?.current && (kept.value.status === 'FINISHED' || kept.value.status === 'IN_PROGRESS') ? kept.value : null
  const ready = await prepareContainer(account, item, usable)
  if (!ready.ok) return metaFault(ctx, item, ready.error)
  const at = ctx.now()
  await call(ctx, item.id, 'post')
  const sent = await publishContainer(api, igId, ready.value.id)
  if (sent.ok) {
    await savePart(ctx, item, { part: 0, network_id: sent.value, url: '', ref: null, text: null })
    return confirmPost(account, item, sent.value)
  }
  if (!sent.error.mayHaveApplied) return metaFault(ctx, item, sent.error)
  const { found } = await findSent(ctx, item, ownPosts(account), { first: before?.first ?? at, last: at, lost: true })
  if (found) return confirmPost(account, item, found.id)
  // The container itself says it has not been published: the same one is asked again at the next look, and publishes at most once.
  const now = await keptContainer(account, item)
  if (now.ok && now.value?.status === 'FINISHED') return { state: 'held', kind: 'rate_limit', next_attempt_at: ctx.now() + 5 * 60_000, error: { code: 'not_published_yet', message: 'Instagram\'s answer was lost, and it says the post is not published. Stump looks again before it asks once more.' } }
  return { state: 'uncertain', error: metaError(sent.error) }
}

/** Posted only once Instagram shows it back with its own address. */
async function confirmPost({ ctx, api }: MetaAccount, item: DueItem, id: string): Promise<PublishOutcome> {
  await call(ctx, item.id, 'read')
  const back = await readMedia(api, id)
  if (!back.ok) return unread(back.error)
  if (!back.value.url) return { state: 'uncertain', error: { code: 'readback_failed', message: 'Instagram has the post and gave no address for it yet.' } }
  await savePart(ctx, item, { part: 0, network_id: id, url: back.value.url, ref: null, text: null })
  return { state: 'posted', url: back.value.url, network_id: id, posted_at: ctx.now(), text: back.value.text }
}

/** What the account has published. */
const ownPosts = ({ api, creds }: MetaAccount): ReadSince => since => recentMedia(api, creds.ig_id!, since)
/** The answers this account itself gave in a thread of comments. */
const ownAnswers = ({ ctx, api, creds }: MetaAccount, item: DueItem, threadId: string): ReadSince => async () =>
  answersOf(await readCommentReplies(api, threadId), row => row.authorId === creds.ig_id || row.authorName?.toLowerCase() === ctx.account.handle.toLowerCase(), id => answerUrl(item, id))
/** The top comment of a thread: Instagram keeps every answer there, also one given to an answer. */
async function threadOf({ api }: MetaAccount, commentId: string): Promise<MetaOutcome<string>> {
  const comment = await readMediaComment(api, commentId)
  return comment.ok ? { ok: true, value: comment.value.parentId ?? commentId } : comment
}

async function answerComment(account: MetaAccount, item: DueItem): Promise<PublishOutcome> {
  const { ctx, api } = account, target = await answerTo(ctx, item)
  if ('stop' in target) return target.stop
  let id: string | null = (await postedParts(ctx, item))[0]?.network_id ?? null
  if (!id) {
    const thread = await threadOf(account, target.comment)
    if (!thread.ok) return metaFault(ctx, item, thread.error)
    const answers = ownAnswers(account, item, thread.value), before = await sendsOf(ctx, item)
    if (before) {
      const look = await findSent(ctx, item, answers, before)
      if (look.error) return metaFault(ctx, item, look.error)
      if (look.unsure) return { state: 'uncertain', error: look.unsure }
      id = look.found?.id ?? null
    }
    if (!id) {
      const at = ctx.now()
      await call(ctx, item.id, 'post')
      const sent = await answerMediaComment(api, thread.value, item.text ?? '')
      if (sent.ok) await savePart(ctx, item, { part: 0, network_id: sent.value, url: answerUrl(item, sent.value), ref: null, text: null })
      id = sent.ok ? sent.value : sent.error.mayHaveApplied ? (await findSent(ctx, item, answers, { first: before?.first ?? at, last: at, lost: true })).found?.id ?? null : null
      if (!id) return sent.ok ? { state: 'uncertain', error: { code: 'no_id', message: 'Instagram gave no id for the answer.' } } : metaFault(ctx, item, sent.error)
    }
  }
  await call(ctx, item.id, 'read')
  const back = await readMediaComment(api, id)
  return back.ok ? { state: 'posted', url: answerUrl(item, id), network_id: id, posted_at: ctx.now(), text: back.value.text } : unread(back.error)
}
