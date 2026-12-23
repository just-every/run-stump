import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { AccountRow } from '../accounts/store.ts'
import { erasedAuthors } from '../data/tombstones.ts'
import { isRecordCid, parseAtUri, parsePostValue, webUrlFor } from '../lib/bluesky/post.ts'
import { rateLimitRetryAt } from '../lib/discovery/http.ts'
import { stripControls } from '../lib/discovery/text.ts'
import { publicFetch } from '../net/fetch.ts'
import { engagementOf } from './engagement.ts'
import type { InboxRow } from './store.ts'

const POST = 'app.bsky.feed.post'
const THREAD = 'app.bsky.feed.defs#threadViewPost'
const APP_VIEW = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread'

interface OwnPost { id: string; ledger_uri: string; cid: string | null; root_cid: string | null; network_id: string; url: string; text: string | null; venue_id: string | null }
interface PostView {
  uri: string; cid: string; author: { did: string; handle: string; displayName?: string }
  record: unknown; indexedAt: string; viewer?: { replyDisabled?: boolean }
}
interface ThreadView { $type: string; post?: PostView; replies?: ThreadView[] }
interface ThreadResponse {
  thread?: ThreadView
  threadgate?: { record?: { allow?: unknown[]; hiddenReplies?: string[] } }
}

/** One network-confirmed ledger entry owns all its thread parts. Require the
 * recorded root on this account before accepting a non-root parent. */
async function sources(db: D1Database, account: AccountRow, key: { entryId: string } | { uri: string }) {
  // An imported post can carry only its web address. Where that names this account, the account's own id completes the post's.
  if ('entryId' in key && account.network_user_id) {
    const prefix = `https://bsky.app/profile/${account.handle}/post/`
    await db.prepare(`UPDATE stump_ledger SET network_id=?||substr(url,?) WHERE id=? AND account_id=? AND network='bluesky' AND item_id IS NULL AND network_id IS NULL AND substr(url,1,?)=? AND instr(substr(url,?),'/')=0`)
      .bind(`at://${account.network_user_id}/${POST}/`, prefix.length + 1, key.entryId, account.id, prefix.length, prefix, prefix.length + 1).run()
  }
  const { results } = await db.prepare(`SELECT l.id,l.network_id AS ledger_uri,l.venue_id,
      COALESCE(p.network_id,l.network_id) AS network_id,COALESCE(p.url,l.url) AS url,COALESCE(p.text,l.text) AS text,
      json_extract(p.ref,'$.cid') AS cid,json_extract(root.ref,'$.cid') AS root_cid
    FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id AND i.format='thread' AND i.revision=l.revision
    LEFT JOIN stump_item_parts root ON root.item_id=i.id AND root.account_id=l.account_id AND root.part=0 AND root.network_id=l.network_id
    LEFT JOIN stump_item_parts p ON p.item_id=root.item_id AND p.account_id=root.account_id
    WHERE l.account_id=? AND l.network='bluesky' AND l.route='published' AND l.state='posted' AND l.confirmation='network'
      AND l.url IS NOT NULL AND l.network_id IS NOT NULL AND ${'entryId' in key ? 'l.id' : 'COALESCE(p.network_id,l.network_id)'}=?
      AND NOT EXISTS(SELECT 1 FROM stump_ledger_versions v WHERE v.entry_id=l.id AND v.kind='correction'
        AND json_extract(v.fields,'$.network_id') IS NOT NULL)
    ORDER BY p.part`).bind(account.id, 'entryId' in key ? key.entryId : key.uri).all<OwnPost>()
  const own = (uri: string) => {
    const at = parseAtUri(uri)
    return at?.collection === POST && at.repo === account.network_user_id
  }
  if (!results.length || ('uri' in key && results.length !== 1) || results.some(row => !own(row.network_id) || !own(row.ledger_uri)
    || (row.network_id !== row.ledger_uri && (!row.cid || !row.root_cid))))
    await refuseSource(db, account, key)
  return results
}

/** Says why a post's replies cannot be read: it is ours but not confirmed yet, or it is no post of this account. */
async function refuseSource(db: D1Database, account: AccountRow, key: { entryId: string } | { uri: string }): Promise<never> {
  const entry = 'entryId' in key ? await db.prepare("SELECT item_id FROM stump_ledger WHERE id=? AND account_id=? AND network='bluesky' AND state='uncertain'")
    .bind(key.entryId, account.id).first<{ item_id: string | null }>() : null
  if (entry) refuse('outcome_unconfirmed', { ...(entry.item_id ? { item_id: entry.item_id } : {}), account_id: account.id, reason: 'Replies can be read once Bluesky confirms the post.' })
  return refuse('not_found', { ...('entryId' in key ? { entry_id: key.entryId } : {}), account_id: account.id, reason: 'The inbox reads replies to a network-confirmed Bluesky post on this account.' })
}

export async function blueskySource(db: D1Database, account: AccountRow, key: { uri: string }) {
  return (await sources(db, account, key))[0]!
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
  if ((source.cid && source.cid !== parent.post.cid)
    || (source.root_cid && (root.uri !== source.ledger_uri || root.cid !== source.root_cid))) {
    return { error: { status: 409, retry_at: null } } as const
  }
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

/** How many of the account's latest posts one read without a chosen post covers. */
const RECENT_POSTS = 20

/** Replies to the account's latest posts in one call. A post whose thread could not be read is named, never counted as having no replies. */
export async function pollRecentBlueskyReplies(ctx: ActionContext, account: AccountRow) {
  const { results } = await ctx.db.prepare(`SELECT id,url,posted_at FROM stump_ledger WHERE account_id=? AND network='bluesky' AND route='published' AND state='posted'
    AND confirmation='network' AND url IS NOT NULL AND network_id IS NOT NULL ORDER BY posted_at DESC LIMIT ?`).bind(account.id, RECENT_POSTS + 1).all<{ id: string; url: string; posted_at: number }>()
  const answer = { account_id: account.id, entries: [] as Array<{ entry_id: string; added: number }>, not_read: [] as Array<{ entry_id: string; url: string; reason: string }>, reads: 0, charge_usd: 0, added: 0, offered: 0 }
  const posts = results.slice(0, RECENT_POSTS)
  for (const [index, post] of posts.entries()) {
    try {
      const read = await pollBlueskyReplies(ctx, account, post.id)
      answer.entries.push({ entry_id: post.id, added: read.added }); answer.reads += read.reads; answer.added += read.added
    } catch (error) {
      if (!(error instanceof ToolRefusal)) throw error
      // A limit covers every read after it too.
      const left = error.code === 'rate_limited' ? posts.slice(index) : [post]
      answer.not_read.push(...left.map(({ id, url }) => ({ entry_id: id, url, reason: error.code })))
      if (left.length > 1) break
    }
  }
  return { ...answer, covers: 'The latest posts Stump published for this account. Replies to posts sent any other way, imported ones included, are not read: a person finds them in the account\'s notifications on Bluesky.', posts_since: posts.length ? new Date(posts.at(-1)!.posted_at).toISOString() : null, older_posts: results.length > RECENT_POSTS }
}

export async function pollBlueskyReplies(ctx: ActionContext, account: AccountRow, entryId: string) {
  const { db } = ctx, now = ctx.now()
  const posts = await sources(db, account, { entryId })
  const cursor = (reads: number, error: string | null) => db.prepare(`INSERT INTO stump_inbox_cursors(account_id,polled_at,polled_by,reads,charge_micro,last_error)
    VALUES(?,?,?,?,0,?) ON CONFLICT(account_id) DO UPDATE SET polled_at=excluded.polled_at,polled_by=excluded.polled_by,
    reads=excluded.reads,charge_micro=0,last_error=excluded.last_error`).bind(account.id, now, ctx.person.id, reads, error)
  const unique = new Map<string, NonNullable<ReturnType<typeof view>> & { source: OwnPost }>()
  for (const source of posts) {
    const read = await directReplies(ctx, source)
    if (read.error) {
      await cursor(0, JSON.stringify({ ...read.error, message: 'Bluesky did not return the requested thread.' })).run()
      readRefusal(read.error)
    }
    for (const reply of read.replies) unique.set(reply.post.uri, { ...reply, source })
  }
  const replies = [...unique.values()]
  const erased = await erasedAuthors(db, 'bluesky', replies.flatMap(({ post }) => [post.author.did, post.author.handle]))
  const inserts = replies.filter(({ post }) => !erased.has(post.author.did) && !erased.has(post.author.handle)).map(({ post, record, url, source }) =>
    db.prepare(`INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,author_id,author_handle,author_name,conversation_id,
      parent_network_id,parent_url,parent_own,engaged_first,engagement,occurred_at,received_at)
      SELECT ?,?,'bluesky',?,'reply',?,?,?,?,?,?,?,?,1,1,?,?,? WHERE EXISTS(
        SELECT 1 FROM stump_ledger l JOIN stump_accounts a ON a.id=l.account_id WHERE l.id=? AND l.account_id=? AND l.network_id=?
          AND l.state='posted' AND l.confirmation='network' AND a.state='connected' AND a.network_user_id=?)
      ON CONFLICT(account_id,network_id) DO NOTHING`)
      .bind(crypto.randomUUID(), account.id, post.uri, url, stripControls(record.text), post.author.did, post.author.handle,
        typeof post.author.displayName === 'string' ? stripControls(post.author.displayName) : null, record.reply!.root.uri, source.network_id, source.url,
        engagementOf(record.text), Date.parse(post.indexedAt) || now, now, source.id, account.id, source.ledger_uri, account.network_user_id))
  const results = await db.batch([...inserts, cursor(posts.length, null)])
  const added = results.slice(0, -1).reduce((total, result) => total + result.meta.changes, 0)
  if (added) ctx.emit('inbox.received', `stump://inbox/${account.id}`, { added, entry_id: entryId })
  return { account_id: account.id, entry_id: entryId, reads: posts.length, charge_usd: 0, added, offered: 0 }
}
