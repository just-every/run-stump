import type { DueItem, PublishContext } from './types.ts'

// Each part of an item as it lands at the network, so a thread that stops part
// way resumes with the rest exactly once, and a retry never re-sends a part.

export interface PostedPart { part: number; network_id: string; url: string; ref: Record<string, unknown> | null; text: string | null }

export async function postedParts(ctx: Pick<PublishContext, 'db' | 'account'>, item: Pick<DueItem, 'id'>): Promise<PostedPart[]> {
  const rows = (await ctx.db.prepare('SELECT part,network_id,url,ref,text FROM stump_item_parts WHERE item_id=? AND account_id=? ORDER BY part')
    .bind(item.id, ctx.account.id).all<{ part: number; network_id: string; url: string; ref: string | null; text: string | null }>()).results
  return rows.map(row => ({ ...row, ref: row.ref ? JSON.parse(row.ref) as Record<string, unknown> : null }))
}

export async function threadPartsView(db: D1Database, itemId: string, accountId: string) {
  return (await db.prepare(`SELECT part,network_id,url,text,json_extract(ref,'$.cid') AS cid
    FROM stump_item_parts WHERE item_id=? AND account_id=? ORDER BY part`).bind(itemId, accountId)
    .all<{ part: number; network_id: string; url: string; text: string | null; cid: string | null }>()).results
}

export function partStatement(ctx: Pick<PublishContext, 'db' | 'account' | 'now'>, item: Pick<DueItem, 'id'>, part: PostedPart) {
  return ctx.db.prepare(`INSERT INTO stump_item_parts(item_id,account_id,part,network_id,url,ref,text,posted_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(item_id,account_id,part) DO UPDATE SET network_id=excluded.network_id,url=excluded.url,ref=excluded.ref,text=excluded.text`)
    .bind(item.id, ctx.account.id, part.part, part.network_id, part.url, part.ref ? JSON.stringify(part.ref) : null, part.text, ctx.now())
}

export async function savePart(ctx: Pick<PublishContext, 'db' | 'account' | 'now'>, item: Pick<DueItem, 'id'>, part: PostedPart) {
  await partStatement(ctx, item, part).run()
}

/**
 * SQL that is true while another item, or another part of this one, holds a network's post on this account. The arguments
 * are SQL expressions for a JSON list of every id the post has had, the account, the item and the part: a post edited at
 * the network gets a new id, and the record keeps the one it had when it was written.
 */
export const HELD_ELSEWHERE = (versions: string, account: string, item: string, part: string) => `(
  EXISTS(SELECT 1 FROM stump_item_parts h WHERE h.network_id IN (SELECT value FROM json_each(${versions})) AND h.account_id=${account} AND NOT (h.item_id=${item} AND h.part=${part}))
  OR EXISTS(SELECT 1 FROM stump_ledger l WHERE l.network_id IN (SELECT value FROM json_each(${versions})) AND l.account_id=${account} AND l.item_id<>${item}))`

/**
 * Takes a post found at the network as this part of the item, with the charge its lost answer left unrecorded, once.
 * `versions` are the ids the post has had. False when another item holds that post.
 */
export async function claimPart(ctx: Pick<PublishContext, 'db' | 'account' | 'now'>, item: Pick<DueItem, 'id'>, part: PostedPart, versions: string[], charge: { network: string; act: string; units: number; usd_micro: number }): Promise<boolean> {
  const [, , held] = await ctx.db.batch([
    ctx.db.prepare(`INSERT INTO stump_item_parts(item_id,account_id,part,network_id,url,ref,text,posted_at) SELECT ?1,?2,?3,?4,?5,?6,?7,?8
      WHERE NOT ${HELD_ELSEWHERE('?9', '?2', '?1', '?3')} ON CONFLICT(item_id,account_id,part) DO NOTHING`)
      .bind(item.id, ctx.account.id, part.part, part.network_id, part.url, part.ref ? JSON.stringify(part.ref) : null, part.text, ctx.now(), JSON.stringify(versions)),
    ctx.db.prepare(`INSERT INTO stump_network_calls(id,network,account_id,item_id,act,units,usd_micro,at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), charge.network, ctx.account.id, item.id, charge.act, charge.units, charge.usd_micro, ctx.now()),
    ctx.db.prepare(`SELECT ${HELD_ELSEWHERE('?1', '?2', '?3', '?4')} AS held`).bind(JSON.stringify(versions), ctx.account.id, item.id, part.part),
  ])
  return (held!.results[0] as { held: number }).held === 0
}

/** Records one call to a network with its charge from the company's price table. */
export async function recordCall(ctx: Pick<PublishContext, 'db' | 'account' | 'now'>, call: { network: string; item_id: string | null; act: string; units?: number; usd_micro?: number }) {
  await ctx.db.prepare('INSERT INTO stump_network_calls(id,network,account_id,item_id,act,units,usd_micro,at) VALUES(?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), call.network, ctx.account.id, call.item_id, call.act, call.units ?? 1, call.usd_micro ?? 0, ctx.now()).run()
}

/** When the network says a post went up, or null when it gives no time that can be so. */
export const upSince = (createdAt: string | null | undefined, ctx: Pick<PublishContext, 'now'>) => { const at = Date.parse(createdAt ?? ''); return at <= ctx.now() ? at : null }

/** The texts an item sends, one per post: a thread's parts, or the post or reply. */
export const textsOf = (item: Pick<DueItem, 'format' | 'text' | 'parts'>): string[] => item.format === 'thread' ? item.parts ?? [] : [item.text ?? '']

/** The words of a text as every network shows them: without its links, which some rewrite, its spaces and its marks. */
const wordsOf = (text: string) => text.replace(/https?:\/\/\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, '') || text.trim()

/** True for the text of a thread's second or a later part. A thread is settled by its first. */
export function isLaterPart(item: Pick<DueItem, 'format' | 'text' | 'parts'>, text: string): boolean {
  const [first, ...later] = textsOf(item).map(wordsOf), shown = wordsOf(text)
  return shown !== first && later.includes(shown)
}
export const laterPart = (url: string) => `${url} is a later part of this thread. Give the address of its first part.`

/** One idempotency key per item, account, revision and part, stable across retries and resumes. */
export const partKey = (item: Pick<DueItem, 'id' | 'revision' | 'account_id'>, part: number) => `stump-${item.id}-${item.account_id}-r${item.revision}-p${part}`
