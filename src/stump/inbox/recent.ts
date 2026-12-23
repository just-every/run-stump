import { ToolRefusal } from '../../modules/agent-door/index.ts'
import type { ActionContext } from '../actions/types.ts'
import { NETWORK_NAMES } from '../accounts/apps.ts'
import type { AccountRow } from '../accounts/store.ts'

/** How many of the account's latest posts one read without a chosen post covers. */
const RECENT_POSTS = 20
/** What stops one post's read stops every read after it: the account itself is not readable, or the network asks for a wait. */
const STOPS = ['account_not_connected', 'app_not_set', 'network_refused']

/** Answers to the account's latest posts in one call. A post that could not be read is named, never counted as having no answers. */
export async function pollRecent(ctx: ActionContext, account: AccountRow, read: (entryId: string) => Promise<{ reads: number; added: number; incomplete?: string }>) {
  const { results } = await ctx.db.prepare(`SELECT id,url,posted_at FROM stump_ledger WHERE account_id=? AND network=? AND route='published' AND state='posted'
    AND confirmation='network' AND url IS NOT NULL AND network_id IS NOT NULL ORDER BY posted_at DESC LIMIT ?`).bind(account.id, account.network, RECENT_POSTS + 1).all<{ id: string; url: string; posted_at: number }>()
  const answer = { account_id: account.id, entries: [] as Array<{ entry_id: string; added: number; incomplete?: string }>, not_read: [] as Array<{ entry_id: string; url: string; reason: string }>, reads: 0, charge_usd: 0, added: 0, offered: 0 }
  const posts = results.slice(0, RECENT_POSTS)
  for (const [index, post] of posts.entries()) {
    try {
      const { added, reads, incomplete } = await read(post.id)
      answer.entries.push({ entry_id: post.id, added, ...(incomplete ? { incomplete } : {}) }); answer.reads += reads; answer.added += added
    } catch (error) {
      if (!(error instanceof ToolRefusal) || STOPS.includes(error.code)) throw error
      // A limit covers every read after it too.
      const left = error.code === 'rate_limited' ? posts.slice(index) : [post]
      answer.not_read.push(...left.map(({ id, url }) => ({ entry_id: id, url, reason: error.code })))
      if (left.length > 1) break
    }
  }
  const network = NETWORK_NAMES[account.network]
  return { ...answer, covers: `The latest posts Stump published for this account. Replies to posts sent any other way, imported ones included, are not read: a person finds them in the account's notifications on ${network}.`,
    posts_since: posts.length ? new Date(posts.at(-1)!.posted_at).toISOString() : null, older_posts: results.length > RECENT_POSTS }
}
