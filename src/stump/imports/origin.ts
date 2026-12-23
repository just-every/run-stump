// Where an imported post came from: the tool as its owner knows it, the id the
// post has there, and the records Stump keeps for it. Buffer's own files and a
// posts file (any other tool, under the name the file gives) both answer here,
// so the hold, the clearance and "already sent there" work alike and name the
// right tool.
import { draftTargetId, queuedTargetId, sentTargetId } from '../lib/imports/buffer.ts'
import { postKey, postsDraftId, postsQueuedId, postsSentId } from '../lib/imports/posts.ts'
import { bufferId, postsId } from './social-targets.ts'

export interface Origin {
  tool: string
  /** The post's id in that tool, or the one its file gave it. */
  id: string
  /** The items it would be as a queued post and as a draft, and the ledger entry it is once that tool sent it. */
  queued: string; draft: string; sent: string
}
interface Options { imported_from?: unknown; buffer_update_id?: unknown; source_post?: { from?: unknown; id?: unknown } }

export const bufferOrigin = (id: string): Origin => ({ tool: 'Buffer', id, queued: bufferId(queuedTargetId(id)), draft: bufferId(draftTargetId(id)), sent: bufferId(sentTargetId(id)) })
export function postsOrigin(from: string, id: string): Origin {
  const key = postKey(from, id)
  return { tool: from, id, queued: postsId(postsQueuedId(key)), draft: postsId(postsDraftId(key)), sent: postsId(postsSentId(key)) }
}

/** The tool an item was imported from, or null for one written here. */
export function originOf(options: unknown): Origin | null {
  const { imported_from, buffer_update_id, source_post } = (options ?? {}) as Options
  if (imported_from === 'buffer' && typeof buffer_update_id === 'string' && buffer_update_id) return bufferOrigin(buffer_update_id)
  if (imported_from === 'posts' && typeof source_post?.from === 'string' && typeof source_post.id === 'string') return postsOrigin(source_post.from, source_post.id)
  return null
}
