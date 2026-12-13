import type { StumpEnv } from '../../env.ts'
import { publicFetch } from '../../net/fetch.ts'
import { isRecordCid, parseAtUri, parsePostValue } from './post.ts'
import type { StrongRef } from './types.ts'

const APP_VIEW = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread'
const POST = 'app.bsky.feed.post'

/** A reply on somebody else's PDS must be resolved at the public AppView. */
export async function publicReplyTarget(env: StumpEnv, uri: string): Promise<{ root: StrongRef; parent: StrongRef } | null> {
  const at = parseAtUri(uri)
  if (!at?.repo.startsWith('did:') || at.collection !== POST) return null
  const url = new URL(APP_VIEW)
  url.search = new URLSearchParams({ uri, depth: '0', parentHeight: '0' }).toString()
  try {
    const response = await publicFetch(env, fetch, { maxBytes: 512 * 1024 })(url, {
      redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) { await response.body?.cancel(); return null }
    const payload = await response.json() as {
      thread?: { $type?: string; post?: { uri?: string; author?: { did?: string }; cid?: string; record?: unknown; viewer?: { replyDisabled?: boolean } } }
      threadgate?: { record?: { allow?: unknown } }
    }
    const post = payload.thread?.post
    if (payload.thread?.$type !== 'app.bsky.feed.defs#threadViewPost' || post?.uri !== uri || post.author?.did !== at.repo
      || typeof post.cid !== 'string' || !isRecordCid(post.cid) || post.viewer?.replyDisabled || payload.threadgate?.record?.allow !== undefined) return null
    const record = parsePostValue(post.record)
    if (!record) return null
    const parent = { uri, cid: post.cid }
    return { root: record.reply?.root ?? parent, parent }
  } catch { return null }
}
