import { metaFor } from '../accounts/clients.ts'
import { needsReconnect, readAccount } from '../accounts/store.ts'
import type { StumpEnv } from '../env.ts'
import { readMediaCommentCounts, readMediaCounts, readPageCommentCounts, readPageCounts, type MetaCounts, type MetaOutcome } from '../lib/meta/index.ts'

const POST = { facebook: readPageCounts, instagram: readMediaCounts }, ANSWER = { facebook: readPageCommentCounts, instagram: readMediaCommentCounts }

/**
 * What a Facebook or Instagram post, or an answer to a comment, drew, read with the account's own access.
 * A count Meta does not give, a post that is gone and an account that is not
 * connected all leave the figure unknown, never zero.
 */
export async function metaCounts(env: StumpEnv, post: { network: 'facebook' | 'instagram'; network_id: string; account_id: string | null; answer: number }, now: number): Promise<MetaOutcome<MetaCounts> | null> {
  const account = post.account_id ? await readAccount(env.DB, post.account_id) : null
  if (!account || account.state !== 'connected') return null
  const opened = await metaFor(env, env.DB, account)
  if (!opened.ok) return null
  const read = await (post.answer ? ANSWER : POST)[post.network](opened.client, post.network_id)
  if (!read.ok && (read.error.kind === 'auth_expired' || read.error.kind === 'auth_revoked')) await needsReconnect(env.DB, env, account, read.error.kind === 'auth_expired' ? 'expired' : 'revoked', now)
  return read
}
