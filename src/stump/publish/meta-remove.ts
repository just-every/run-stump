import { metaFor } from '../accounts/clients.ts'
import { graph } from '../lib/meta/http.ts'
import { recentMedia, recentPagePosts, type MetaContext } from '../lib/meta/index.ts'
import type { MetaCredentials } from '../accounts/store.ts'
import { credentialsRefused } from './held.ts'
import { metaError } from './meta-post.ts'
import { recordCall } from './parts.ts'
import type { PublishContext, RemoveEntry, RemoveOutcome } from './types.ts'

const DAY = 86_400_000

/**
 * Whether Meta shows that a post is gone. It says the same words of a post that is gone and of one the token may not
 * see, so the account's own list decides: read back past the day it went out, and without it. An answer to a comment
 * is on no such list, so there the account itself has to answer.
 */
async function isGone(ctx: PublishContext, api: MetaContext, creds: MetaCredentials, id: string): Promise<boolean> {
  const row = await ctx.db.prepare(`SELECT MIN(l.posted_at) AS at,MAX(i.reply_to IS NOT NULL) AS answer FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id WHERE l.account_id=? AND l.network_id=?`)
    .bind(ctx.account.id, id).first<{ at: number | null; answer: number | null }>()
  if (row?.answer === 1) return (await graph(api, { path: creds.ig_id ?? creds.page_id, params: { fields: 'id' } })).ok
  if (row?.at == null) return false
  const posts = creds.ig_id ? await recentMedia(api, creds.ig_id, row.at - DAY) : await recentPagePosts(api, creds.page_id, row.at - DAY)
  return posts.ok && posts.complete && !posts.value.some(post => post.id === id)
}

/** Deletes one of the account's own posts or answers (docs/networks.md: Instagram needs instagram_manage_contents for a post). */
export async function metaRemove(entry: RemoveEntry, ctx: PublishContext): Promise<RemoveOutcome> {
  const opened = await metaFor(ctx.env, ctx.db, ctx.account)
  if (!opened.ok) return { outcome: 'failed', error: opened.message }
  await recordCall(ctx, { network: entry.network, item_id: null, act: 'delete' })
  const gone = await graph(opened.client, { method: 'DELETE', path: entry.network_id })
  if (gone.ok) return { outcome: 'deleted' }
  if (gone.error.kind === 'not_found' && await isGone(ctx, opened.client, opened.credentials, entry.network_id)) return { outcome: 'not_found' }
  if (gone.error.kind === 'auth_expired' || gone.error.kind === 'auth_revoked') await credentialsRefused(ctx, gone.error.kind === 'auth_expired' ? 'expired' : 'revoked', metaError(gone.error))
  return { outcome: 'failed', error: gone.error.message }
}
