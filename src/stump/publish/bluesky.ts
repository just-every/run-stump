import { blueskyFor } from '../accounts/clients.ts'
import { readAccount } from '../accounts/store.ts'
import { shownHandle } from '../accounts/handle.ts'
import { buildPostRecord, parseAtUri, postRecordDigest, tidFromKey, webUrlFor, type BlobRef, type BlueskyClient, type ImageDraft, type NetworkError as BlueskyError, type PostAttempt, type PostDraft, type ThreadItem, type ThreadPosted } from '../lib/bluesky/index.ts'
import { publicReplyTarget } from '../lib/bluesky/public-thread.ts'
import { credentialsRefused, notReady, partsToRemove, removeEach } from './held.ts'
import { postedParts, partKey, partStatement, recordCall, savePart, textsOf, type PostedPart } from './parts.ts'
import { unseen, type BlueskyReplyTarget, type DueItem, type PublishContext, type PublishOutcome, type Publisher, type ReadBack, type Unseen } from './types.ts'

// Bluesky: posts and threads as reply chains on the account's own PDS, with
// mentions, links and tags as facets, images with alt text and link cards. The
// record key comes from the item's key, so a retry after a lost answer reads
// the same record back instead of posting twice (STUMP-PUBLISH-002).

const placeholder = (type: string, size: number): BlobRef => ({ $type: 'blob', ref: { $link: 'bafkreipending' }, mimeType: type, size })

function drafts(item: DueItem, images: ImageDraft[]): Array<Omit<PostDraft, 'reply'>> {
  const link = item.options.link
  return textsOf(item).map((text, index) => ({
    text,
    ...(index === 0 && images.length ? { images } : {}),
    ...(index === 0 && !images.length && link ? { external: { uri: link.url, title: link.title, description: link.description ?? '' } } : {}),
  }))
}

/** Accept the official Bluesky link or AT record URI and resolve a handle to its DID. */
async function postUri(client: BlueskyClient, url: string): Promise<string | null> {
  let uri = url
  const web = /^https:\/\/bsky\.app\/profile\/([a-zA-Z0-9.:%-]+)\/post\/([A-Za-z0-9._:~-]+)\/?(?:[?#].*)?$/.exec(url)
  if (web) {
    let repo: string
    try { repo = decodeURIComponent(web[1]!) } catch { return null }
    if (!repo.startsWith('did:')) {
      const did = await client.resolveHandle(repo)
      if (!did.ok || !did.value) return null
      repo = did.value
    }
    uri = `at://${repo}/app.bsky.feed.post/${web[2]}`
  }
  return parseAtUri(uri)?.collection === 'app.bsky.feed.post' ? uri : null
}

/** Use the independent AppView for the strong reference on another repository. */
async function replyTarget(client: BlueskyClient, item: DueItem, ctx: PublishContext): Promise<BlueskyReplyTarget | 'not_engaged' | null> {
  const reply = item.reply_to!
  const uri = await postUri(client, reply.url)
  const at = uri && parseAtUri(uri)
  if (!uri || !at) return null
  if (at.repo !== client.auth().did) {
    const expected = reply.bluesky
    if (!expected) return 'not_engaged'
    if (expected.parent.uri !== uri) return null
    const inbound = await ctx.db.prepare(`SELECT 1 FROM stump_inbox_items WHERE reply_item_id=? AND account_id=? AND network_id=?
      AND conversation_id=? AND network='bluesky' AND kind='reply' AND parent_own=1 AND engaged_first=1`)
      .bind(item.id, ctx.account.id, uri, expected.root.uri).first()
    if (!inbound) return null
    const current = await publicReplyTarget(ctx.env, uri)
    if (!current || current.root.uri !== expected.root.uri || current.root.cid !== expected.root.cid || current.parent.cid !== expected.parent.cid) return null
    return expected
  }
  const post = await client.getPost(uri)
  if (!post.ok) return null
  const parent = { uri: post.value.uri, cid: post.value.cid }
  return { root: post.value.reply?.root ?? parent, parent }
}

const error = (e: BlueskyError) => ({ code: e.code ?? e.kind, message: e.message })

export const isSingleBlueskyRecord = (item: { network: string | null; format: DueItem['format'] }) =>
  item.network === 'bluesky' && (item.format === 'reply' || item.format === 'post')

export const canVerifyBluesky = (item: Parameters<typeof isSingleBlueskyRecord>[0]) =>
  isSingleBlueskyRecord(item) || (item.network === 'bluesky' && item.format === 'thread')

/** The saved acknowledgements and, at most, one unacknowledged write must
 * form an exact prefix. Never search by text or promote a lone root URL. */
export async function inspectBlueskyThread(item: DueItem, ctx: PublishContext, attempt?: PostAttempt, url?: string):
Promise<{ ok: true; parts: PostedPart[] } | Unseen> {
  const prior = await postedParts(ctx, item)
  // A restart can also fall just after the acknowledgement was saved.
  const last = prior.at(-1)
  const acknowledged = attempt && last && attempt.uri === last.network_id && attempt.digest === last.ref?.digest
  const count = prior.length + (attempt && !acknowledged ? 1 : 0)
  const mismatch = { ok: false as const, message: 'Bluesky did not confirm the exact thread records and reply chain.' }
  if (!count || count > textsOf(item).length) return mismatch
  const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
  if (!opened.ok) return { ok: false, message: opened.message }
  const { client } = opened
  const did = client.auth().did
  if (did !== ctx.account.network_user_id) return mismatch
  const parts: PostedPart[] = []
  for (let index = 0; index < count; index++) {
    const saved = prior[index]
    const digest = saved ? saved.ref?.digest : attempt?.digest
    const key = await tidFromKey(partKey(item, index), item.scheduled_at + index)
    const uri = `at://${did}/app.bsky.feed.post/${key}`
    if (!digest || (saved ? saved.part !== index || saved.network_id !== uri : attempt?.uri !== uri)) return mismatch
    if (url && index === count - 1 && url !== uri && url !== webUrlFor(did, key)) return mismatch
    const back = await client.getPost(uri)
    await recordCall(ctx, { network: 'bluesky', item_id: item.id, act: 'read' })
    if (!back.ok) return unseen(back.error)
    const post = back.value
    if ((saved && post.cid !== saved.ref?.cid) || await postRecordDigest(post.value) !== digest) return mismatch
    const root = parts[0], parent = parts[index - 1]
    if (root && parent && (post.reply?.root.uri !== root.network_id || post.reply.root.cid !== root.ref?.cid
      || post.reply.parent.uri !== parent.network_id || post.reply.parent.cid !== parent.ref?.cid)) return mismatch
    parts.push({ part: index, network_id: uri, url: post.webUrl, text: post.text, ref: { cid: post.cid, digest } })
  }
  return { ok: true, parts }
}

/** Independently read the one scheduled post or reply. */
export async function inspectBlueskyRecord(item: DueItem, ctx: PublishContext, attempt: PostAttempt | undefined, url: string | undefined, uncertainAt: number):
Promise<(Extract<ReadBack, { ok: true }> & { cid: string }) | Extract<ReadBack, { ok: false }>> {
  const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
  if (!opened.ok) return { ok: false, message: opened.message }
  const { client } = opened
  const did = client.auth().did
  const rkey = await tidFromKey(partKey(item, 0), item.scheduled_at)
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`
  const webUrl = webUrlFor(did, rkey)
  if (did !== ctx.account.network_user_id || (attempt && attempt.uri !== uri)) {
    return { ok: false, message: 'The connected Bluesky account does not match the attempted destination.' }
  }
  if (url && url !== uri && url !== webUrl) {
    const address = /^https:\/\/bsky\.app\/profile\/([a-zA-Z0-9.-]+)\/post\/([a-z0-9]+)$/.exec(url)
    if (!address || address[2] !== rkey) return { ok: false, message: 'The address does not match the scheduled Bluesky record.' }
    const resolved = await client.resolveHandle(address[1]!)
    if (!resolved.ok || resolved.value !== did) return { ok: false, message: 'The address does not belong to the scheduled Bluesky account.' }
  }

  let digest = attempt?.digest
  if (!digest) {
    // Older holds did not store the sent record's fingerprint. Reconstruct only when the
    // original account is still connected and no uploaded blob reference is required.
    if (ctx.account.connected_at === null || ctx.account.connected_at > uncertainAt || item.media.length || item.reply_to !== null) {
      return { ok: false, message: 'The original Bluesky record cannot be reconstructed from this hold.' }
    }
    const draft = drafts(item, [])[0]!
    const facets = await client.buildFacets(draft.text)
    if (!facets.ok) return { ok: false, message: facets.error.message }
    digest = await postRecordDigest(buildPostRecord(draft, facets.value.facets, new Date(item.scheduled_at).toISOString()))
  }
  const back = await client.getPost(uri)
  if (!back.ok) return unseen(back.error)
  const [part] = await postedParts(ctx, item)
  if ((part && (part.network_id !== uri || part.ref?.cid !== back.value.cid)) || await postRecordDigest(back.value.value) !== digest) {
    return { ok: false, message: 'The record at Bluesky does not match the scheduled revision.' }
  }
  return { ok: true, network_id: uri, url: webUrl, cid: back.value.cid, text: back.value.text }
}

export const blueskyPublisher: Publisher = {
  async check(item, ctx) {
    if (item.format === 'pitch') return [{ code: 'format_unsupported', message: 'A pitch goes to its recipient, not to Bluesky.' }]
    const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return [{ code: 'account_not_ready', message: opened.message }]
    const images = item.media.map(media => ({ blob: placeholder(media.type, media.size), alt: media.alt ?? '' }))
    return drafts(item, images).flatMap((draft, index) => opened.client.check(draft).map(problem => ({ ...problem, path: item.format === 'thread' ? `parts[${index}]` : problem.path })))
  },

  async recent(since, ctx) {
    const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const seen = await opened.client.recentPosts(since)
    if (!seen.ok) return { ok: false, message: seen.error.message }
    return { ok: true, posts: seen.value.posts.map(post => ({ id: post.uri, url: post.webUrl, text: post.text, at: post.createdAt === null ? null : Date.parse(post.createdAt) })), complete: seen.value.complete }
  },

  async publish(item, ctx) {
    const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return notReady(opened)
    const { client } = opened
    if (client.auth().did !== ctx.account.network_user_id) {
      return { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'account_mismatch', message: `The Bluesky sign-in is for ${client.auth().did}, but this account is ${ctx.account.network_user_id}. The item stays held until a person reconnects the account with stump.accounts.connect.` } }
    }
    const reply = item.reply_to ? await replyTarget(client, item, ctx) : null
    // Only an inbox reply carries the interaction that lets software answer someone else's post.
    if (reply === 'not_engaged') {
      return { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'reply_not_engaged', message: 'Bluesky asks software to reply only to someone who tagged or replied to the account first. If this author replied to a company post, answer from stump.inbox.reply. Otherwise a person posts it: give this item_id and its venue to stump.handoffs.prepare, or discard it.' } }
    }
    if (item.reply_to && !reply) {
      return { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'reply_target_not_found', message: 'The post this replies to is deleted, private or unreachable on Bluesky. Reply to another post with stump.inbox.reply, or discard this item with stump.drafts.revise.' } }
    }
    const prior = await postedParts(ctx, item)
    const images: ImageDraft[] = []
    // Only the root carries artwork. A confirmed root already owns its blob.
    for (const media of item.format === 'thread' && prior.length ? [] : item.media) {
      const blob = await client.uploadBlob(media.bytes, media.type)
      await recordCall(ctx, { network: 'bluesky', item_id: item.id, act: 'media_upload' })
      if (!blob.ok) return fault(ctx, blob.error, 0, null)
      images.push({ blob: blob.value, alt: media.alt ?? '' })
    }
    const single = isSingleBlueskyRecord(item)
    const attempts: PostAttempt[] = []
    const threadItems: ThreadItem[] = drafts(item, images).map((draft, index) => ({
      key: partKey(item, index), atMs: item.scheduled_at + index,
      async onAttempt(attempt) {
        attempts[index] = attempt
        if (!single) {
          await ctx.checkpoint(attempt)
          await recordCall(ctx, { network: 'bluesky', item_id: item.id, act: 'post' })
        }
      },
      async onPosted(post) {
        if (single) return recordCall(ctx, { network: 'bluesky', item_id: item.id, act: 'post' })
        await ctx.db.batch([ctx.postingGuard(), partStatement(ctx, item, {
          part: index, network_id: post.uri, url: post.webUrl, ref: { cid: post.cid, digest: attempts[index]!.digest }, text: draft.text,
        })])
      },
      draft: index === 0 && reply ? { ...draft, reply } as PostDraft : draft,
    }))
    const done: ThreadPosted[] = prior.map(part => ({ key: partKey(item, part.part), uri: part.network_id, cid: String(part.ref?.cid ?? '') }))
    const outcome = await client.publishThread(threadItems, done)
    const uncertain = (result: PublishOutcome): PublishOutcome => result.state === 'uncertain' && single && attempts[0]
      ? { ...result, bluesky_attempt: attempts[0] } : result
    if (outcome.failure) {
      const { index, error: failure } = outcome.failure
      if (!single && failure.outcomeUnknown) {
        return { state: 'uncertain', error: error(failure), bluesky_attempt: attempts[index] }
      }
      const first = outcome.posted[0]
      return uncertain(await fault(ctx, outcome.failure.error, outcome.posted.length, first ? { network_id: first.uri, url: (await postedParts(ctx, item))[0]!.url } : null))
    }
    // Posted only once every part reads back from the PDS (D-5).
    const texts: string[] = []
    let firstUrl = ''
    for (const [index, posted] of outcome.posted.entries()) {
      const back = await client.getPost(posted.uri)
      await recordCall(ctx, { network: 'bluesky', item_id: item.id, act: 'read' })
      if (!back.ok) return uncertain({ state: 'uncertain', error: { code: 'readback_failed', message: back.error.message } })
      const digest = attempts[index]?.digest ?? prior[index]?.ref?.digest
      if (back.value.cid !== posted.cid || back.value.text !== threadItems[index]!.draft.text
        || (!digest || await postRecordDigest(back.value.value) !== digest)) {
        return uncertain({ state: 'uncertain', error: { code: 'record_mismatch', message: 'The record at Bluesky does not match the post Stump sent.' } })
      }
      if (single) await savePart(ctx, item, { part: index, network_id: posted.uri, url: back.value.webUrl, ref: { cid: back.value.cid }, text: back.value.text })
      texts.push(back.value.text)
      firstUrl ||= back.value.webUrl
    }
    // The PDS holds no follower count; the AppView it proxies answers it, where there is one.
    const followers = await client.followers()
    return { state: 'posted', url: firstUrl, network_id: outcome.posted[0]!.uri, posted_at: ctx.now(), text: texts.join('\n\n'), followers: followers.ok ? followers.value : null }
  },

  async readBack(url, ctx) {
    const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { ok: false, message: opened.message }
    const uri = await postUri(opened.client, url)
    if (!uri) return { ok: false, message: `Bluesky could not find ${url}.` }
    if (parseAtUri(uri)?.repo !== opened.client.auth().did) return { ok: false, message: `${url} is not a post of ${shownHandle(ctx.account)}.` }
    const back = await opened.client.getPost(uri)
    if (!back.ok) return unseen(back.error)
    if (back.value.repo !== opened.client.auth().did) return { ok: false, message: `${url} is not a post of ${shownHandle(ctx.account)}.` }
    const followers = await opened.client.followers()
    return { ok: true, url: back.value.webUrl, network_id: back.value.uri, text: back.value.text, followers: followers.ok ? followers.value : null }
  },

  async remove(entry, ctx) {
    const opened = await blueskyFor(ctx.env, ctx.db, ctx.account, ctx.now)
    if (!opened.ok) return { outcome: 'failed', error: opened.message }
    return removeEach(await partsToRemove(ctx, ctx.account.id, entry.network_id), async uri => {
      const gone = await opened.client.deletePost(uri)
      if (gone.ok) return { outcome: gone.value.alreadyGone ? 'not_found' : 'deleted' }
      if (gone.error.kind === 'not_found') return { outcome: 'not_found' }
      if (gone.error.kind === 'auth_revoked' || gone.error.kind === 'credentials_invalid') await credentialsRefused(ctx, /expired/i.test(gone.error.message) ? 'expired' : 'revoked', error(gone.error))
      return { outcome: 'failed', error: gone.error.message }
    })
  },
}

async function fault(ctx: PublishContext, e: BlueskyError, postedCount: number, first: { url: string; network_id: string } | null): Promise<PublishOutcome> {
  // The PDS refused the session (revoked, or a refresh that expired).
  if (e.kind === 'auth_revoked' || e.kind === 'credentials_invalid') {
    const held = await credentialsRefused(ctx, /expired/i.test(e.message) ? 'expired' : 'revoked', error(e))
    const account = await readAccount(ctx.db, ctx.account.id)
    return { ...held, provider_step: { provider: 'bluesky', step: 'reconnect_account',
      owner_id: ctx.account.owner_person_id ?? ctx.account.connected_by,
      account_id: ctx.account.id, reconnect_url: account?.reconnect_url ?? null } }
  }
  if (e.kind === 'rate_limited') return { state: 'held', kind: 'rate_limit', next_attempt_at: e.retryAtMs ?? null, error: error(e) }
  // Only a definite refusal can leave a prefix directly resumable.
  if (postedCount > 0 && first) return { state: 'partly_posted', ...first, posted_parts: postedCount, error: error(e) }
  // The library already looked under the post's record key; an outcome it still cannot tell stays unknown.
  if (e.outcomeUnknown) return { state: 'uncertain', error: error(e) }
  return { state: 'failed', error: error(e) }
}
