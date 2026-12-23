import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { metaFor } from '../accounts/clients.ts'
import { needsReconnect, type AccountRow } from '../accounts/store.ts'
import { erasedAuthors } from '../data/tombstones.ts'
import { stripControls } from '../lib/discovery/text.ts'
import { readMediaComments, readPageComments, type MetaComment, type MetaNetwork } from '../lib/meta/index.ts'
import { engagementOf } from './engagement.ts'
import { ownPostIds } from './store.ts'

// Comments on one published Facebook or Instagram post (STUMP-INBOX-001). Whoever
// commented on the account's own post engaged with it first, so the account may
// answer once. Meta may keep a commenter's name back from an app it has not
// reviewed; the comment then arrives without an author.

/** Reading comments needs a permission of its own, which the person may have declined. */
const READS: Record<MetaNetwork, string> = { facebook: 'pages_read_user_content', instagram: 'instagram_manage_comments' }

const commentUrl = (network: MetaNetwork, postUrl: string, id: string) => {
  if (network === 'instagram') return `${postUrl.replace(/\/+$/, '')}/c/${id}/`
  const url = new URL(postUrl)
  url.searchParams.set('comment_id', id.split('_').at(-1)!)
  return url.href
}

export async function pollMetaComments(ctx: ActionContext, account: AccountRow, network: MetaNetwork, entryId: string) {
  const { db } = ctx, now = ctx.now()
  // An address a person corrected may be somebody else's post: its commenters did not engage with this account.
  const entry = await db.prepare(`SELECT id,network_id,url FROM stump_ledger WHERE id=? AND account_id=? AND network=? AND route='published' AND state='posted'
    AND confirmation='network' AND network_id IS NOT NULL AND url IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM stump_ledger_versions v WHERE v.entry_id=stump_ledger.id AND v.kind='correction' AND json_extract(v.fields,'$.network_id') IS NOT NULL)`).bind(entryId, account.id, network).first<{ id: string; network_id: string; url: string }>()
  const open = entry ? null : await db.prepare("SELECT item_id FROM stump_ledger WHERE id=? AND account_id=? AND state='uncertain'").bind(entryId, account.id).first<{ item_id: string | null }>()
  if (open) refuse('outcome_unconfirmed', { ...(open.item_id ? { item_id: open.item_id } : {}), account_id: account.id, entry_id: entryId, reason: 'Its comments can be read once the post is confirmed.' })
  if (!entry) refuse('not_found', { account_id: account.id, entry_id: entryId, reason: 'The inbox reads comments on a post Stump published from this account.' })
  const opened = await metaFor(ctx.env, db, account)
  if (!opened.ok) refuse(opened.code === 'app_not_set' ? 'app_not_set' : 'account_not_connected', { account_id: account.id, network, reason: opened.message })
  if (!opened.credentials.scopes.includes(READS[network])) {
    refuse('network_refused', { network, code: 'permissions_missing', missing: [READS[network]], message: `The sign-in did not allow ${READS[network]}, so comments cannot be read. The account's owner reconnects it and leaves that permission on.` })
  }
  const cursor = (reads: number, error: string | null) => db.prepare(`INSERT INTO stump_inbox_cursors(account_id,polled_at,polled_by,reads,charge_micro,last_error)
    VALUES(?,?,?,?,0,?) ON CONFLICT(account_id) DO UPDATE SET polled_at=excluded.polled_at,polled_by=excluded.polled_by,
    reads=excluded.reads,charge_micro=0,last_error=excluded.last_error`).bind(account.id, now, ctx.person.id, reads, error)
  const read = await (network === 'facebook' ? readPageComments : readMediaComments)(opened.client, entry.network_id)
  if (!read.ok) {
    const { kind, message, retryAt } = read.error
    await cursor(0, JSON.stringify({ kind, message, retry_at: retryAt })).run()
    if (kind === 'auth_expired' || kind === 'auth_revoked') {
      await needsReconnect(db, ctx.env, account, kind === 'auth_expired' ? 'expired' : 'revoked', now)
      refuse('account_not_connected', { account_id: account.id, reason: message })
    }
    if (kind === 'not_found') refuse('post_not_found', { account_id: account.id, entry_id: entry.id, network, url: entry.url, reason: 'Meta does not show the post to this account. It may have been removed, or this access may no longer see it. Open its address to find out.' })
    refuse(kind === 'rate_limited' ? 'rate_limited' : 'network_error', { network, status: null, retry_at: retryAt, message })
  }
  const comments = await strangers(ctx, account, network, read.value)
  const inserts = comments.map(row => db.prepare(`INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,author_id,author_handle,author_name,conversation_id,
      parent_network_id,parent_url,parent_own,engaged_first,engagement,occurred_at,received_at)
      SELECT ?,?,?,?,'reply',?,?,?,?,?,?,?,?,1,1,?,?,? WHERE EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND state='connected')
      ON CONFLICT(account_id,network_id) DO NOTHING`)
    .bind(crypto.randomUUID(), account.id, network, row.id, commentUrl(network, entry.url, row.id), row.text, row.authorId, row.authorName, row.authorName, entry.network_id,
      entry.network_id, entry.url, engagementOf(row.text), row.createdAt ?? now, now, account.id))
  const results = await db.batch([...inserts, cursor(1, null)])
  const added = results.slice(0, -1).reduce((total, result) => total + result.meta.changes, 0)
  if (added) ctx.emit('inbox.received', `stump://inbox/${account.id}`, { added, entry_id: entryId })
  return { account_id: account.id, entry_id: entryId, reads: 1, charge_usd: 0, added, offered: 0,
    ...(read.complete ? {} : { incomplete: 'Not every comment came back: the post has more comments than one read takes, or Meta gave some that Stump could not read. Look for the others at its address.' }) }
}

/** The comments other people wrote, without characters nobody can see and without anyone erased from Stump. */
async function strangers({ db }: ActionContext, account: AccountRow, network: MetaNetwork, read: MetaComment[]) {
  // Cleaned before the names are compared: the inbox and an erasure know a person by the name as it is kept.
  const comments = read.map(row => ({ ...row, text: stripControls(row.text), authorName: row.authorName === null ? null : stripControls(row.authorName) || null }))
  const own = await ownPostIds(db, account.id, comments.map(row => row.id)), handle = account.handle.toLowerCase()
  const others = comments.filter(row => row.text.trim() && !own.has(row.id) && row.authorId !== account.network_user_id && !(network === 'instagram' && row.authorName?.toLowerCase() === handle))
  const erased = await erasedAuthors(db, network, others.flatMap(row => [row.authorId, row.authorName]))
  return others.filter(row => !erased.has(row.authorId ?? '') && !erased.has(row.authorName ?? ''))
}
