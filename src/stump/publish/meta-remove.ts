import { metaFor } from '../accounts/clients.ts'
import { graph } from '../lib/meta/http.ts'
import type { MetaContext } from '../lib/meta/index.ts'
import type { MetaCredentials } from '../accounts/store.ts'
import { credentialsRefused } from './held.ts'
import { metaError } from './meta-post.ts'
import { recordCall } from './parts.ts'
import type { PublishContext, RemoveEntry, RemoveOutcome } from './types.ts'

/**
 * Whether the account itself still answers. Meta says the same words of a post
 * that is gone and of one the token may not see, so a post counts as gone only
 * while the token can read its own account.
 */
export async function accountAnswers(api: MetaContext, creds: MetaCredentials): Promise<boolean> {
  return (await graph(api, { path: creds.ig_id ?? creds.page_id, params: { fields: 'id' } })).ok
}

/** Deletes one of the account's own posts or answers (docs/networks.md: Instagram needs instagram_manage_contents for a post). */
export async function metaRemove(entry: RemoveEntry, ctx: PublishContext): Promise<RemoveOutcome> {
  const opened = await metaFor(ctx.env, ctx.db, ctx.account)
  if (!opened.ok) return { outcome: 'failed', error: opened.message }
  await recordCall(ctx, { network: entry.network, item_id: null, act: 'delete' })
  const gone = await graph(opened.client, { method: 'DELETE', path: entry.network_id })
  if (gone.ok) return { outcome: 'deleted' }
  if (gone.error.kind === 'not_found' && await accountAnswers(opened.client, opened.credentials)) return { outcome: 'not_found' }
  if (gone.error.kind === 'auth_expired' || gone.error.kind === 'auth_revoked') await credentialsRefused(ctx, gone.error.kind === 'auth_expired' ? 'expired' : 'revoked', metaError(gone.error))
  return { outcome: 'failed', error: gone.error.message }
}
