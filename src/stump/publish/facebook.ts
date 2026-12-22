import { metaFor } from '../accounts/clients.ts'
import {
  answerPageComment, facebookPostUrl, publishPagePhoto, publishPagePost, readPageComment, readPageComments, readPagePost, recentPagePosts, uploadPagePhoto, type MetaOutcome,
} from '../lib/meta/index.ts'
import { answersOf, atAddress, findSent, sendsOf, type ReadSince } from './meta-find.ts'
import { answerTo, metaError, metaFault, sharedProblems, targetComment, type MetaAccount } from './meta-post.ts'
import { metaRemove } from './meta-remove.ts'
import { notReady } from './held.ts'
import { claimPart, postedParts, recordCall, savePart } from './parts.ts'
import type { DueItem, PublishContext, PublishOutcome, Publisher } from './types.ts'

// Posts on the company's own Facebook Page through its Meta app: text, a link
// with Facebook's own preview, one picture or several, and answers to comments
// on them (STUMP-PUBLISH-014, D-4, D-5).

const call = (ctx: PublishContext, item_id: string | null, act: string) => recordCall(ctx, { network: 'facebook', item_id, act })
const answerUrl = (item: DueItem, id: string) => { const url = new URL(item.reply_to!.url); url.searchParams.set('reply_comment_id', id.split('_').at(-1)!); return url.href }

/** What the Page has published: its posts, or its answers under one comment. */
const published = ({ api, creds }: MetaAccount, item: DueItem, commentId: string | null): ReadSince => async since => commentId
  ? answersOf(await readPageComments(api, commentId), row => row.authorId === creds.page_id, id => answerUrl(item, id))
  : recentPagePosts(api, creds.page_id, since)

async function send({ ctx, api, creds }: MetaAccount, item: DueItem, commentId: string | null): Promise<MetaOutcome<string>> {
  const text = item.text ?? ''
  if (commentId) { await call(ctx, item.id, 'post'); return answerPageComment(api, commentId, text) }
  if (item.media.length === 1) { await call(ctx, item.id, 'post'); return publishPagePhoto(api, creds.page_id, text, item.media[0]!) }
  const photoIds: string[] = []
  for (const picture of item.media) {
    await call(ctx, item.id, 'image_upload')
    const kept = await uploadPagePhoto(api, creds.page_id, picture)
    if (!kept.ok) return kept
    photoIds.push(kept.value)
  }
  await call(ctx, item.id, 'post')
  return publishPagePost(api, creds.page_id, { text, ...(item.options.link ? { link: item.options.link.url } : {}), photoIds })
}

export const facebookPublisher: Publisher = {
  async check(item, ctx) {
    const problems = await sharedProblems('facebook', 'Facebook', item, ctx)
    if (item.options.link && item.media.length) problems.push({ code: 'link_with_pictures', message: 'A Facebook post shows a link preview or pictures, not both. Put the address in the text, or leave the pictures out.' })
    if (item.format === 'post' && !item.text?.trim() && !item.media.length && !item.options.link) problems.push({ code: 'empty', message: 'Write the post, or attach a picture.' })
    return problems
  },

  async publish(item, ctx) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return notReady(opened)
    const page: MetaAccount = { ctx, api: opened.client, creds: opened.credentials }
    const target = item.format === 'reply' ? await answerTo(ctx, item) : null
    if (target && 'stop' in target) return target.stop
    const commentId = target?.comment ?? null, read = published(page, item, commentId)
    let id: string | null = (await postedParts(ctx, item))[0]?.network_id ?? null
    // Sent before and not on record: look on the Page before sending anything again.
    const before = id ? null : await sendsOf(ctx, item)
    if (before) {
      const look = await findSent(ctx, item, read, before)
      if (look.error) return metaFault(ctx, item, look.error)
      if (look.unsure) return { state: 'uncertain', error: look.unsure }
      id = look.found?.id ?? null
    }
    if (!id) {
      const at = ctx.now(), sent = await send(page, item, commentId)
      if (sent.ok) {
        id = sent.value
        await savePart(ctx, item, { part: 0, network_id: sent.value, url: commentId ? answerUrl(item, sent.value) : facebookPostUrl(sent.value), ref: null, text: null })
      } else {
        // A lost answer, or Facebook calling it a repeat, may hide this very post.
        const repeat = sent.error.kind === 'duplicate_content'
        if (sent.error.mayHaveApplied || repeat) id = (await findSent(ctx, item, read, { first: before?.first ?? at, last: at, lost: true })).found?.id ?? null
        if (!id) return repeat && before?.lost ? { state: 'uncertain', error: metaError(sent.error) } : metaFault(ctx, item, sent.error)
      }
    }
    return confirm(page, item, id, commentId)
  },

  async find(item, ctx) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const page: MetaAccount = { ctx, api: opened.client, creds: opened.credentials }, commentId = await targetComment(ctx, item)
    const saved = (await postedParts(ctx, item))[0]
    if (saved) return { ok: true, url: saved.url }
    const look = await findSent(ctx, item, published(page, item, commentId), await sendsOf(ctx, item) ?? { first: item.scheduled_at, last: item.scheduled_at, lost: true })
    return look.found ? { ok: true, url: look.found.url } : { ok: false, message: look.error?.message ?? look.unsure?.message ??'The Page\'s recent posts do not show it. If you can see it there, give its address as url.' }
  },

  async readBack(url, ctx, item) {
    const opened = await metaFor(ctx.env, ctx.db, ctx.account)
    if (!opened.ok) return { ok: false, message: opened.message }
    const saved = item && (await postedParts(ctx, item)).find(part => part.url === url)
    if (saved) {
      const back = item.format === 'reply' ? await readPageComment(opened.client, saved.network_id) : await readPagePost(opened.client, saved.network_id)
      return back.ok ? { ok: true, url: 'url' in back.value ? back.value.url : url, network_id: saved.network_id, text: back.value.text } : { ok: false, message: back.error.message }
    }
    const posts = await recentPagePosts(opened.client, opened.credentials.page_id)
    if (!posts.ok) return { ok: false, message: posts.error.message }
    const post = atAddress(posts.value, url)
    if (!post) return { ok: false, message: `${url} is not among the Page's newest 100 posts. Give the address Facebook shows for the post itself.` }
    if (item && !await claimPart(ctx, item, { part: 0, network_id: post.id, url: post.url, ref: null, text: post.text }, [post.id], { network: 'facebook', act: 'found', units: 1, usd_micro: 0 })) return { ok: false, message: `${url} is already recorded for another item.` }
    return { ok: true, url: post.url, network_id: post.id, text: post.text }
  },

  remove: metaRemove,
}

/** Posted only once Facebook shows it back, published, with its own address. */
async function confirm({ ctx, api }: MetaAccount, item: DueItem, id: string, commentId: string | null): Promise<PublishOutcome> {
  await call(ctx, item.id, 'read')
  if (commentId) {
    const back = await readPageComment(api, id)
    return back.ok ? { state: 'posted', url: answerUrl(item, id), network_id: id, posted_at: ctx.now(), text: back.value.text } : unread(back.error)
  }
  const back = await readPagePost(api, id)
  if (!back.ok) return unread(back.error)
  await savePart(ctx, item, { part: 0, network_id: id, url: back.value.url, ref: null, text: null })
  return { state: 'posted', url: back.value.url, network_id: id, posted_at: ctx.now(), text: back.value.text }
}
const unread = (error: Parameters<typeof metaError>[0]): PublishOutcome => ({ state: 'uncertain', error: { code: 'readback_failed', message: metaError(error).message } })
