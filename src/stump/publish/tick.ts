import { xPrices } from '../accounts/apps.ts'
import { readAccount, saveFollowers, type AccountRow } from '../accounts/store.ts'
import { duplicateFlag } from '../drafting/check.ts'
import { holdOf } from '../drafting/items.ts'
import type { StumpEnv } from '../env.ts'
import { sameTemplate } from '../inbox/templates.ts'
import { moveItem, NOT_PAUSED, type ItemState, type Mover } from '../items/state.ts'
import { annotatePosted, recordOutcome, type LedgerItem } from '../ledger/record.ts'
import { outgoing } from './outgoing.ts'
import { publishers as registered } from './publishers.ts'
import { agentRuleBroken } from './rules.ts'
import type { DueItem, Media, Publisher, PublishOutcome } from './types.ts'

export interface ItemRow extends LedgerItem {
  state: ItemState; format: DueItem['format']; reply_to: string | null; options: string; scheduled_at: number | null; flags: string; hold: string | null; queued: number
  inbox_template_id: string | null
}

/** The due item as its network receives it: links to the company's own domains tagged. */
export async function sendable(db: D1Database, row: ItemRow, account: AccountRow): Promise<DueItem> {
  return outgoing(db, await dueItem(db, row, account), row.campaign)
}

export interface Flag { code: string; blocking: boolean; [fact: string]: unknown }
export const blockingFlags = (row: Pick<ItemRow, 'flags'>) => (JSON.parse(row.flags) as Flag[]).filter(flag => flag.blocking === true)

/** Agents are paused by the person door's Pause agents, or by Business Pause (BASE-AGENT-011). */
async function agentsPaused(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT local_paused, json_extract(envelope,'$.paused') AS business FROM agent_door_state WHERE id=1").first<{ local_paused: number; business: number | null }>()
  return !!row && (row.local_paused === 1 || row.business === 1)
}

/** True when an agent asked for this item to be published. */
export const agentScheduled = (item: Pick<ItemRow, 'scheduled_by' | 'agent'>) => item.scheduled_by ? !!(JSON.parse(item.scheduled_by) as { agent?: unknown }).agent : !!item.agent
/** Who decides about an item that holds: the person who scheduled it, else the person it speaks for. */
export const holdOwner = (item: Pick<ItemRow, 'scheduled_by' | 'person_id'>) => item.scheduled_by ? (JSON.parse(item.scheduled_by) as { person_id: string }).person_id : item.person_id

const hold = (owner: string, reason: string, extra: Record<string, unknown> = {}) => JSON.stringify({ owner_id: owner, reason, next_attempt_at: null, ...extra })

export async function mediaOf(db: D1Database, itemId: string): Promise<Media[]> {
  const rows = (await db.prepare('SELECT id,name,type,size,alt,bytes FROM stump_media WHERE item_id=? ORDER BY created_at,id').bind(itemId).all<Omit<Media, 'bytes'> & { bytes: ArrayBuffer | number[] }>()).results
  return rows.map(row => ({ ...row, bytes: row.bytes instanceof ArrayBuffer ? new Uint8Array(row.bytes) : Uint8Array.from(row.bytes) }))
}

export async function dueItem(db: D1Database, row: ItemRow, account: AccountRow): Promise<DueItem> {
  return {
    id: row.id, format: row.format, network: account.network, account_id: account.id, person_id: row.person_id, revision: row.revision,
    text: row.text, parts: row.parts ? JSON.parse(row.parts) : null, reply_to: row.reply_to ? JSON.parse(row.reply_to) : null,
    options: JSON.parse(row.options), scheduled_at: row.scheduled_at ?? Date.now(), media: await mediaOf(db, row.id),
  }
}

/**
 * Claims one item for sending: only while it is still in the state and at the
 * exact revision that was read, and while no Pause covers it. Check the most
 * recent use of a saved reply in the same write, so parallel sends cannot
 * both claim unchanged copies after passing the draft check.
 */
export async function claim(db: D1Database, row: ItemRow, from: 'scheduled' | 'partly_posted', now: number, reason: string): Promise<'claimed' | 'held' | 'conflict'> {
  const where = `id=? AND state=? AND revision=? AND ${NOT_PAUSED('stump_items')}`
  const values = [row.id, from, row.revision]
  const update = `UPDATE stump_items SET state='posting',updated_at=? WHERE ${where}`
  const history = db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,reason,at) SELECT ?,?,?,?,?,? WHERE changes()=1')
    .bind(crypto.randomUUID(), row.id, from, 'posting', reason, now)
  if (!row.inbox_template_id) {
    const [written] = await db.batch([db.prepare(update).bind(now, ...values), history])
    return written!.meta.changes ? 'claimed' : 'conflict'
  }

  const recent = `FROM stump_items earlier
    CROSS JOIN (SELECT COALESCE((SELECT duplicate_window_days FROM stump_drafting_settings WHERE id=1),30) AS days)
    WHERE earlier.account_id=stump_items.account_id AND earlier.id<>stump_items.id
      AND earlier.state IN ('posting','posted','partly_posted','uncertain')
      AND COALESCE(earlier.posted_at,earlier.scheduled_at,earlier.updated_at)>=? - days * 86400000
      AND ${sameTemplate('earlier.inbox_template_id', 'stump_items.inbox_template_id')}`
  const [written, , conflicts] = await db.batch<{ match: string | null }>([
    db.prepare(`${update} AND NOT EXISTS(SELECT 1 ${recent})`).bind(now, ...values, now),
    history,
    db.prepare(`SELECT (SELECT json_object('id',earlier.id,'url',earlier.url,'days',days) ${recent}
      ORDER BY COALESCE(earlier.posted_at,earlier.scheduled_at,earlier.updated_at) DESC,earlier.id LIMIT 1) AS match
      FROM stump_items WHERE ${where}`).bind(now, ...values),
  ])
  if (written!.meta.changes) return 'claimed'
  const match = conflicts!.results[0]?.match
  if (!match) return 'conflict'
  const { id, url, days } = JSON.parse(match) as { id: string; url: string | null; days: number }
  const duplicates = [{ id, url, kind: 'item' as const, score: 1 }]
  const flags = (JSON.parse(row.flags) as Flag[]).filter(flag => flag.code !== 'near_duplicate')
  const [held] = await db.batch(moveItem({ db, person: null, agent: null, now: () => now }, { id: row.id, state: from }, 'held', 'near_duplicate', {
    hold: holdOf({ duplicates, venue_hold: null }, holdOwner(row)), flags: JSON.stringify([...flags, duplicateFlag(duplicates, days)]),
  }, { revision: row.revision }))
  return held!.meta.changes ? 'held' : 'conflict'
}

/** Sends a claimed item through its network's publisher and records the outcome on the item and the ledger. */
export async function deliver(env: StumpEnv, row: ItemRow, mover: Mover, publishers: Readonly<Record<string, Publisher>> = registered): Promise<PublishOutcome> {
  const db = env.DB, posting = { ...row, state: 'posting' as const }
  const account = row.account_id ? await readAccount(db, row.account_id) : null
  const publisher = account ? publishers[account.network] : undefined
  let outcome: PublishOutcome
  if (!account || !publisher) {
    outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'no_publisher', message: `Stump cannot publish to ${row.network ?? 'this item\'s network'} yet.` } }
  } else {
    const broken = agentScheduled(row) ? agentRuleBroken(account) : null
    if (broken) outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: broken.reason, message: broken.message } }
    else {
      try {
        outcome = await publisher.publish(await sendable(db, row, account), { db, env, account, prices: await xPrices(db), now: () => Date.now() })
      } catch (error) {
        // An exception after a request left may hide a post that went out: never retry it blindly (D-5).
        outcome = { state: 'uncertain', error: { code: 'publisher_error', message: error instanceof Error ? error.message : 'The publisher failed.' } }
      }
    }
  }
  await db.batch(await apply(db, mover, posting, outcome))
  if (outcome.state === 'posted' && account) await afterPosted(env, row.id, account.id, outcome.followers)
  return outcome
}

/**
 * Once a post is read back and on the ledger: the account's follower count as
 * the network reported it, and the entry's annotation in Vane. Neither can undo
 * or hold the post; what Vane answered is recorded on the entry.
 */
export async function afterPosted(env: StumpEnv, itemId: string, accountId: string, followers: number | null | undefined) {
  await saveFollowers(env.DB, accountId, followers, Date.now())
  const entry = await env.DB.prepare("SELECT id FROM stump_ledger WHERE item_id=? AND account_id=? AND route='published' AND state='posted'").bind(itemId, accountId).first<{ id: string }>()
  if (entry) await annotatePosted(env, entry.id)
}

async function apply(db: D1Database, mover: Mover, item: ItemRow & { state: 'posting' }, outcome: PublishOutcome): Promise<D1PreparedStatement[]> {
  const now = mover.now(), owner = holdOwner(item)
  if (outcome.state === 'held') {
    return moveItem(mover, item, 'held', outcome.error.code, { error: JSON.stringify(outcome.error),
      hold: hold(owner, outcome.reason ?? outcome.error.message, { next_attempt_at: outcome.next_attempt_at === null ? null : new Date(outcome.next_attempt_at).toISOString(), kind: outcome.kind, code: outcome.error.code }) })
  }
  if (outcome.state === 'failed') {
    return [...moveItem(mover, item, 'failed', outcome.error.code, { error: JSON.stringify(outcome.error), hold: null }),
      ...await recordOutcome(db, item, { state: 'failed', url: null, network_id: null, error: outcome.error }, now)]
  }
  if (outcome.state === 'uncertain') {
    const reason = 'The network did not confirm this post. Check it before trying again.'
    return [...moveItem(mover, item, 'uncertain', outcome.error.code, { error: JSON.stringify(outcome.error), hold: hold(owner, reason, { kind: 'uncertain', code: outcome.error.code }) }),
      ...await recordOutcome(db, item, { state: 'uncertain', url: null, network_id: null, error: outcome.error, hold: { owner_id: owner, reason } }, now)]
  }
  if (outcome.state === 'partly_posted') {
    return [...moveItem(mover, item, 'partly_posted', outcome.error.code, { url: outcome.url, network_id: outcome.network_id, error: JSON.stringify(outcome.error) }),
      ...await recordOutcome(db, item, { state: 'failed', url: outcome.url, network_id: outcome.network_id, error: outcome.error }, now)]
  }
  return [
    ...moveItem(mover, item, 'posted', 'network confirmed', { url: outcome.url, network_id: outcome.network_id, posted_at: outcome.posted_at, error: null, hold: null }),
    ...await recordOutcome(db, item, { state: 'posted', url: outcome.url, network_id: outcome.network_id, text: outcome.text, posted_at: outcome.posted_at }, now),
  ]
}

/**
 * The scheduler tick (the Worker's scheduled event): items whose wait for a
 * rate limit or day limit is over go back on the schedule; then every due item
 * no Pause covers goes out through its network's publisher, one claim at a
 * time. While agents are paused, items an agent scheduled are not sent; once
 * due they hold until a person reschedules them. An item a blocking check stops holds too.
 */
export async function publishDue(env: StumpEnv, now = Date.now(), publishers: Readonly<Record<string, Publisher>> = registered) {
  const db = env.DB, mover: Mover = { db, person: null, agent: null, now: () => now }
  const sent: string[] = [], held: string[] = []
  const waiting = (await db.prepare(`SELECT * FROM stump_items i WHERE state='held' AND json_extract(hold,'$.kind') IN ('rate_limit','day_limit')
    AND json_extract(hold,'$.next_attempt_at') IS NOT NULL AND json_extract(hold,'$.next_attempt_at')<=? AND ${NOT_PAUSED('i')} LIMIT 25`).bind(new Date(now).toISOString()).all<ItemRow>()).results
  for (const item of waiting) await db.batch(moveItem(mover, item, 'scheduled', 'next attempt time', { scheduled_at: now, hold: null }))
  const agentHold = await agentsPaused(db)
  const due = (await db.prepare(`SELECT * FROM stump_items i WHERE state='scheduled' AND scheduled_at<=? AND ${NOT_PAUSED('i')} ORDER BY scheduled_at,id LIMIT 25`).bind(now).all<ItemRow>()).results
  for (const item of due) {
    // A blocking check never posts, whichever door put the item on the schedule.
    const flagged = blockingFlags(item)[0]
    if (flagged) {
      await db.batch(moveItem(mover, item, 'held', `held: ${flagged.code}`, { hold: hold(holdOwner(item), `A check stops it (${flagged.code}). Fix it, then schedule it again.`, { kind: 'check', flag: flagged }) }))
      held.push(item.id); continue
    }
    if (agentHold && agentScheduled(item)) {
      await db.batch(moveItem(mover, item, 'held', 'agents paused', { hold: hold(holdOwner(item), 'Its time passed while agents were paused. Reschedule or drop it.', { kind: 'agents_paused' }) }))
      held.push(item.id); continue
    }
    const claimed = await claim(db, item, 'scheduled', now, 'scheduled time')
    if (claimed === 'held') held.push(item.id)
    if (claimed !== 'claimed') continue
    await deliver(env, item, mover, publishers)
    sent.push(item.id)
  }
  return { sent, held }
}
