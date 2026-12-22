import type { MetaComment, MetaError, MetaList } from '../lib/meta/index.ts'
import { claimPart } from './parts.ts'
import type { DueItem, NetworkError, PublishContext } from './types.ts'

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

const same = (a: string, b: string) => a.normalize('NFC').replace(/\s+/g, ' ').trim() === b.normalize('NFC').replace(/\s+/g, ' ').trim()
const unsure = (code: string, message: string): Look => ({ found: null, error: null, unsure: { code, message } })

/** Looks for this item's own post among what the account has published since it was first sent, and takes it once. */
export async function findSent(ctx: PublishContext, item: DueItem, read: ReadSince, sends: Sends): Promise<Look> {
  const since = sends.first - CLOCKS_MS, seen = await read(since)
  if (!seen.ok) return { found: null, error: seen.error, unsure: null }
  const matches = seen.value.filter(post => same(post.text, item.text ?? '') && (post.createdAt === null || post.createdAt >= since))
  for (const post of matches) {
    if (post.own === false) continue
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

/** The post in the list whose address a person gave. */
export function atAddress(posts: Seen[], address: string): Seen | null {
  const key = (value: string) => { const url = URL.parse(value); return url ? `${url.hostname.replace(/^(?:www|m|web)\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search.replace(/[?&](?:utm_\w+|igsh|igshid|mibextid|rdid)=[^&]*/g, '')}` : value }
  return posts.find(post => key(post.url) === key(address)) ?? null
}
