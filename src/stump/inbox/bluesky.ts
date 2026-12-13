import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { AccountRow } from '../accounts/store.ts'
import { erasedAuthors } from '../data/tombstones.ts'
import { isRecordCid, parseAtUri, parsePostValue, webUrlFor } from '../lib/bluesky/post.ts'
import { rateLimitRetryAt } from '../lib/discovery/http.ts'
import { publicFetch } from '../net/fetch.ts'
import { engagementOf } from './engagement.ts'
import type { InboxRow } from './store.ts'

const POST = 'app.bsky.feed.post'
const THREAD = 'app.bsky.feed.defs#threadViewPost'
const APP_VIEW = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread'

interface OwnPost { id: string; network_id: string; url: string; text: string | null; venue_id: string | null }
interface PostView {
  uri: string; cid: string; author: { did: string; handle: string; displayName?: string }
  record: unknown; indexedAt: string; viewer?: { replyDisabled?: boolean }
}
interface ThreadView { $type: string; post?: PostView; replies?: ThreadView[] }
interface ThreadResponse {
  thread?: ThreadView
  threadgate?: { record?: { allow?: unknown[]; hiddenReplies?: string[] } }
}

/** Only an account's network-confirmed ledger entry can supply this inbox thread. */
export async function blueskySource(db: D1Database, account: AccountRow, key: { entryId: string } | { uri: string }) {
  const source = await db.prepare(`SELECT l.id,l.network_id,l.url,l.text,l.venue_id FROM stump_ledger l
    WHERE l.account_id=? AND l.network='bluesky' AND l.route='published' AND l.state='posted' AND l.confirmation='network'
      AND l.url IS NOT NULL AND l.network_id IS NOT NULL AND ${'entryId' in key ? 'l.id' : 'l.network_id'}=?
      AND NOT EXISTS(SELECT 1 FROM stump_ledger_versions v WHERE v.entry_id=l.id AND v.kind='correction'
        AND json_extract(v.fields,'$.network_id') IS NOT NULL)
    LIMIT 1`).bind(account.id, 'entryId' in key ? key.entryId : key.uri).first<OwnPost>()
  const at = source && parseAtUri(source.network_id)
  if (!source || !at || !account.network_user_id || at.collection !== POST || at.repo !== account.network_user_id)
    refuse('not_found', { account_id: account.id, ...('entryId' in key ? { entry_id: key.entryId } : {}), reason: 'The inbox reads replies to a network-confirmed Bluesky post on this account.' })
  return source
}

function view(node: ThreadView | undefined) {
  const post = node?.$type === THREAD ? node.post : undefined
  const at = typeof post?.uri === 'string' ? parseAtUri(post.uri) : null
  if (!post || !at || !at.repo.startsWith('did:') || at.collection !== POST || at.repo !== post.author?.did
    || typeof post.author.handle !== 'string' || typeof post.cid !== 'string' || !isRecordCid(post.cid)) return null
  const record = parsePostValue(post.record)
  return record ? { post, at, record, url: webUrlFor(at.repo, at.rkey) } : null
}

async function directReplies(ctx: ActionContext, source: OwnPost) {
  const url = new URL(APP_VIEW)
  url.search = new URLSearchParams({ uri: source.network_id, depth: '1', parentHeight: '0' }).toString()
  let body: ThreadResponse
  try {
    const response = await publicFetch(ctx.env, fetch, { maxBytes: 512 * 1024 })(url, {
      headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return { error: { status: response.status, retry_at: rateLimitRetryAt(response.headers, ctx.now()) } } as const
    }
    body = await response.json() as ThreadResponse
  } catch {
    return { error: { status: null, retry_at: null } } as const
  }
  const parent = view(body?.thread)
  if (!parent || parent.post.uri !== source.network_id) return { error: { status: 404, retry_at: null } } as const
  const root = parent.record.reply?.root ?? { uri: parent.post.uri, cid: parent.post.cid }
  const gate = body.threadgate?.record
  const hidden = Array.isArray(gate?.hiddenReplies) ? new Set(gate.hiddenReplies) : new Set<string>()
  const replies = (Array.isArray(body.thread?.replies) ? body.thread.replies : []).flatMap(node => {
    const child = view(node)
    const reply = child?.record.reply
    if (!child || !reply || child.at.repo === parent.at.repo || hidden.has(child.post.uri)
      || reply.parent.uri !== parent.post.uri || reply.parent.cid !== parent.post.cid
      || reply.root.uri !== root.uri || reply.root.cid !== root.cid) return []
    return [child]
  })
  return { replies, restricted: gate?.allow !== undefined } as const
}

function readRefusal(error: { status: number | null; retry_at: number | null }): never {
  refuse(error.status === 429 ? 'rate_limited' : 'network_error', { network: 'bluesky', ...error, message: 'Bluesky did not return the requested thread.' })
}

/** Check the recorded interaction again before sending, including a newly added thread restriction. */
export async function blueskyReplyAvailability(ctx: ActionContext, source: OwnPost, inbox: InboxRow) {
  const read = await directReplies(ctx, source)
  if (read.error) readRefusal(read.error)
  const reply = read.replies.find(({ post, record }) => post.uri === inbox.network_id && post.author.did === inbox.author_id
    && record.reply?.root.uri === inbox.conversation_id)
  if (!reply) refuse('reply_target_not_found', { inbox_item_id: inbox.id, entry_id: source.id, reason: 'Bluesky no longer shows this reply in the thread.' })
  const erased = await erasedAuthors(ctx.db, 'bluesky', [reply.post.author.did, reply.post.author.handle])
  if (erased.size) refuse('not_found', { inbox_item_id: inbox.id })
  return {
    restricted: read.restricted || reply.post.viewer?.replyDisabled === true,
    target: { root: reply.record.reply!.root, parent: { uri: reply.post.uri, cid: reply.post.cid } },
  }
}

export async function pollBlueskyReplies(ctx: ActionContext, account: AccountRow, entryId: string) {
  const { db } = ctx, now = ctx.now()
  const source = await blueskySource(db, account, { entryId })
  const read = await directReplies(ctx, source)
  const cursor = (reads: number, error: string | null) => db.prepare(`INSERT INTO stump_inbox_cursors(account_id,polled_at,polled_by,reads,charge_micro,last_error)
    VALUES(?,?,?,?,0,?) ON CONFLICT(account_id) DO UPDATE SET polled_at=excluded.polled_at,polled_by=excluded.polled_by,
    reads=excluded.reads,charge_micro=0,last_error=excluded.last_error`).bind(account.id, now, ctx.person.id, reads, error)
  if (read.error) {
    await cursor(0, JSON.stringify({ ...read.error, message: 'Bluesky did not return the requested thread.' })).run()
    readRefusal(read.error)
  }
  const erased = await erasedAuthors(db, 'bluesky', read.replies.flatMap(({ post }) => [post.author.did, post.author.handle]))
  const unique = new Map(read.replies.map(reply => [reply.post.uri, reply]))
  const inserts = [...unique.values()].filter(({ post }) => !erased.has(post.author.did) && !erased.has(post.author.handle)).map(({ post, record, url }) =>
    db.prepare(`INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,author_id,author_handle,author_name,conversation_id,
      parent_network_id,parent_url,parent_own,engaged_first,engagement,occurred_at,received_at)
      SELECT ?,?,'bluesky',?,'reply',?,?,?,?,?,?,?,?,1,1,?,?,? WHERE EXISTS(
        SELECT 1 FROM stump_ledger l JOIN stump_accounts a ON a.id=l.account_id WHERE l.id=? AND l.account_id=? AND l.network_id=?
          AND l.state='posted' AND l.confirmation='network' AND a.state='connected' AND a.network_user_id=?)
      ON CONFLICT(account_id,network_id) DO NOTHING`)
      .bind(crypto.randomUUID(), account.id, post.uri, url, record.text, post.author.did, post.author.handle,
        typeof post.author.displayName === 'string' ? post.author.displayName : null, record.reply!.root.uri, source.network_id, source.url,
        engagementOf(record.text), Date.parse(post.indexedAt) || now, now, source.id, account.id, source.network_id, account.network_user_id))
  const results = await db.batch([...inserts, cursor(1, null)])
  const added = results.slice(0, -1).reduce((total, result) => total + result.meta.changes, 0)
  if (added) ctx.emit('inbox.received', `stump://inbox/${account.id}`, { added, entry_id: source.id })
  return { account_id: account.id, entry_id: source.id, reads: 1, charge_usd: 0, added, offered: 0 }
}
