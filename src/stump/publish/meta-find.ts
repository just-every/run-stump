import { shownHandle } from '../accounts/handle.ts'
import type { MetaComment, MetaError, MetaList, MetaOutcome } from '../lib/meta/index.ts'
import { sameXText } from '../lib/x/index.ts'
import { claimPart, postedParts } from './parts.ts'
import type { DueItem, NetworkError, PublishContext, Publisher, ReadBack, Unseen } from './types.ts'

// How a Facebook or Instagram post whose answer was lost is found again instead
// of being sent twice (D-5). Only a complete list, read once the network has had
// time to show the post, proves that it did not go out.

/** Meta's clock and this one may differ by a little. */
const CLOCKS_MS = 5 * 60_000
/** Meta may list a new post late: an empty look proves nothing until this long after the send. */
const SETTLES_MS = 5 * 60_000

/** One of the account's posts or answers. `own` is false when Meta did not say who wrote it. */
export interface Seen { id: string; url: string; text: string; createdAt: number | null; own?: boolean }
export type ReadSince = (since: number) => Promise<MetaList<Seen>>
/** found: it is out, and recorded as this item's. unsure: it may be out, and is not sent again. All null: it did not go out. */
export interface Look { found: Seen | null; error: MetaError | null; unsure: NetworkError | null }

export interface Sends { first: number; last: number; lost: boolean }

/** When this item was sent to the network, and whether the outcome of a send was ever left open; null when it never was sent. */
export async function sendsOf(ctx: PublishContext, item: DueItem): Promise<Sends | null> {
  const row = await ctx.db.prepare(`SELECT MIN(at) AS first,MAX(at) AS last,EXISTS(SELECT 1 FROM stump_item_history WHERE item_id=? AND to_state='uncertain') AS lost
    FROM stump_network_calls WHERE item_id=? AND account_id=? AND act='post'`).bind(item.id, item.id, ctx.account.id).first<{ first: number | null; last: number | null; lost: number }>()
  return row?.first == null || row.last === null ? null : { first: row.first, last: row.last, lost: row.lost === 1 }
}

/** What the account shows as posted, for a look at posts put up by hand. */
export const recentOf = (read: MetaList<Seen>): Awaited<ReturnType<NonNullable<Publisher['recent']>>> => read.ok
  ? { ok: true, posts: read.value.map(post => ({ id: post.id, url: post.url, text: post.text, at: post.createdAt })), complete: read.complete } : { ok: false, message: read.error.message }

/** The company's link tags may have changed since the send, so links compare by where they lead, as they do on X. */
const same = (a: string, b: string) => sameXText(a, b)
const unsure = (code: string, message: string): Look => ({ found: null, error: null, unsure: { code, message } })

/** Looks for this item's own post among what the account has published since it was first sent, and takes it once. */
export async function findSent(ctx: PublishContext, item: DueItem, read: ReadSince, sends: Sends): Promise<Look> {
  const since = sends.first - CLOCKS_MS, seen = await read(since)
  if (!seen.ok) return { found: null, error: seen.error, unsure: null }
  const matches = seen.value.filter(post => same(post.text, item.text ?? '') && (post.createdAt === null || post.createdAt >= since))
  // A picture without words has nothing to know it by: another post without words is not taken for it.
  const wordless = !item.text?.trim()
  if (wordless && sends.lost && matches.length) return unsure('no_words', 'Meta\'s answer was lost, and the account has a post without words that may be this one. If it is, record it as posted with its address; if not, give this one some words before you send it again.')
  for (const post of matches) {
    if (wordless || post.own === false) continue
    if (await claimPart(ctx, item, { part: 0, network_id: post.id, url: post.url, ref: null, text: null }, [post.id], { network: item.network, act: 'found', units: 1, usd_micro: 0 })) return { found: post, error: null, unsure: null }
  }
  if (!sends.lost) return { found: null, error: null, unsure: null }
  if (matches.some(post => post.own === false)) return unsure('author_unknown', 'An answer with these words is under the comment, and Meta does not say who wrote it. If it is yours, record it as posted; if not, change the wording before you send it again.')
  if (!seen.complete) return unsure('list_incomplete', 'Meta did not list far enough back to show whether this went out. Look for it on the account, then say whether it is there.')
  if (ctx.now() < sends.last + SETTLES_MS) return unsure('not_shown_yet', 'Meta\'s answer was lost and it does not list the post yet. It can take a few minutes: look again after five minutes. Nothing was sent again.')
  return { found: null, error: null, unsure: null }
}

/** The list of answers under a comment, as posts of the account: `own` says whether Meta named the account, someone else, or nobody. */
export const answersOf = (read: MetaList<MetaComment>, own: (row: MetaComment) => boolean, url: (id: string) => string): MetaList<Seen> => read.ok
  ? { ...read, value: read.value.flatMap(row => own(row) || row.authorId === null && row.authorName === null ? [{ id: row.id, url: url(row.id), text: row.text, createdAt: row.createdAt, own: own(row) }] : []) }
  : read

/**
 * What an address calls the post or answer it leads to, since one post has several addresses: Instagram's short code,
 * Facebook's number, or an answer's own number. Null for an address that says neither, such as a share link.
 */
function named(address: string): string | null {
  const url = URL.parse(address), host = url?.hostname.replace(/^(?:www|m|web)\./, ''), number = (value: string | null) => value && /^\d+$/.test(value) ? value : null
  if (!url) return null
  if (host === 'instagram.com') return /\/r\/(\d+)\/?$/.exec(url.pathname)?.[1] ?? /^\/(?:[\w.]+\/)?(?:p|reel|tv)\/([\w-]+)/.exec(url.pathname)?.[1] ?? null
  if (host !== 'facebook.com') return null
  if (url.searchParams.has('reply_comment_id')) return number(url.searchParams.get('reply_comment_id'))
  return /\/posts\/(?:[^/]+\/)?(\d+)\/?$/.exec(url.pathname)?.[1] ?? /^\/\d+_(\d+)\/?$/.exec(url.pathname)?.[1] ?? number(url.searchParams.get('story_fbid'))
}

/** The post in the list whose address a person gave. */
export function atAddress(posts: Seen[], address: string): Seen | null {
  const key = (value: string) => { const url = URL.parse(value); return url ? `${url.hostname.replace(/^(?:www|m|web)\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search.replace(/[?&](?:utm_\w+|igsh|igshid|mibextid|rdid)=[^&]*/g, '')}` : value }
  const name = named(address)
  return posts.find(post => key(post.url) === key(address)) ?? posts.find(post => name !== null && (named(post.url) === name || post.id.split('_').at(-1) === name)) ?? null
}

export const metaUnread = (message: string): Unseen => ({ ok: false, message, unread: true })

/**
 * The post at an address a person gave, or the one on record there. Meta says the same words of a post that is gone and
 * of one this access may not see, and may list a new one late, so only the account's own complete list, read after that,
 * says a post is not there. Every other answer leaves its outcome open.
 */
export async function readBackAt(ctx: PublishContext, url: string, item: DueItem | undefined, read: ReadSince, one: (id: string) => Promise<MetaOutcome<{ text: string; url?: string; createdAt: number | null }>>): Promise<ReadBack> {
  const saved = item && (await postedParts(ctx, item)).find(part => part.url === url)
  if (saved) {
    const back = await one(saved.network_id)
    if (back.ok) return { ok: true, url: back.value.url || url, network_id: saved.network_id, text: back.value.text, posted_at: back.value.createdAt }
    if (back.error.kind !== 'not_found') return metaUnread(back.error.message)
  }
  const sends = item ? await sendsOf(ctx, item) ?? { first: item.scheduled_at, last: item.scheduled_at, lost: true } : null
  const seen = await read((sends?.first ?? ctx.now()) - CLOCKS_MS)
  if (!seen.ok) return metaUnread(seen.error.message)
  const post = saved ? seen.value.find(row => row.id === saved.network_id) ?? null : atAddress(seen.value, url)
  if (!post) {
    if (!seen.complete) return metaUnread('Meta did not list far enough back to show whether it is there.')
    if (sends && ctx.now() < sends.last + SETTLES_MS) return metaUnread('Meta does not list it yet. It can take a few minutes: look again after five minutes.')
    if (!saved && named(url) === null) return metaUnread(`${url} does not say which post it leads to. Open it, and give the address the network shows for the post itself.`)
    return { ok: false, message: `${url} is not among what ${shownHandle(ctx.account)} has published since it was sent. Give the address the network shows for the post itself.` }
  }
  // Meta names nobody as its author: the address says which one is meant, and its words have to be the item's.
  if (post.own === false && !same(post.text, item?.text ?? '')) return { ok: false, message: `${url} has other words than this item, and Meta does not say who wrote it.` }
  if (!saved && item && !await claimPart(ctx, item, { part: 0, network_id: post.id, url: post.url, ref: null, text: post.text }, [post.id], { network: item.network, act: 'found', units: 1, usd_micro: 0 })) return { ok: false, message: `${url} is already recorded for another item.` }
  return { ok: true, url: post.url, network_id: post.id, text: post.text, posted_at: post.createdAt }
}
