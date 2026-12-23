import { metaFor } from '../accounts/clients.ts'
import { graph } from '../lib/meta/http.ts'
import { readCommentReplies, readMediaComment, readPageComments, recentMedia, recentPagePosts, type MetaComment, type MetaContext, type MetaList } from '../lib/meta/index.ts'
import type { MetaCredentials } from '../accounts/store.ts'
import { credentialsRefused } from './held.ts'
import { metaError, targetComment } from './meta-post.ts'
import { recordCall } from './parts.ts'
import type { PublishContext, RemoveEntry, RemoveOutcome } from './types.ts'

const DAY = 86_400_000

/** Every answer under the comment an answer was given to; null when the comment itself cannot be read. */
async function answersBeside(ctx: PublishContext, api: MetaContext, creds: MetaCredentials, url: string): Promise<MetaList<MetaComment> | null> {
  const comment = await targetComment(ctx, { reply_to: { url } })
  if (!comment) return null
  if (!creds.ig_id) return readPageComments(api, comment)
  // Instagram keeps every answer under the thread's first comment.
  const asked = await readMediaComment(api, comment)
  return asked.ok ? readCommentReplies(api, asked.value.parentId ?? comment) : null
}

/**
 * Whether Meta shows that a post is gone. It says the same words of a post that is gone and of one the token may not
 * see, so a complete list without it decides: the account's own, read back past the day it went out, or for an answer
 * the answers under its comment.
 */
async function isGone(ctx: PublishContext, api: MetaContext, creds: MetaCredentials, id: string): Promise<boolean> {
  const row = await ctx.db.prepare(`SELECT MIN(l.posted_at) AS at,MAX(json_extract(i.reply_to,'$.url')) AS answers FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id WHERE l.account_id=? AND l.network_id=?`)
    .bind(ctx.account.id, id).first<{ at: number | null; answers: string | null }>()
  if (row?.answers) {
    const beside = await answersBeside(ctx, api, creds, row.answers)
    return !!beside?.ok && beside.complete && !beside.value.some(answer => answer.id === id)
  }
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
