import type { PostAttempt } from '../lib/bluesky/index.ts'
import { xPrices } from '../accounts/apps.ts'
import { LOST_SIGN_IN, readAccount, saveFollowers, type AccountRow } from '../accounts/store.ts'
import type { StumpEnv } from '../env.ts'
import { moveItem, NOT_PAUSED, type ItemState, type Mover } from '../items/state.ts'
import { annotatePosted, recordOutcome, type LedgerItem } from '../ledger/record.ts'
import { SIGNOFF_PENDING } from '../signoff/store.ts'
import { itemVenueIssue } from '../venues/delivery.ts'
import { readVenue } from '../venues/model.ts'
import { claimToSend, scheduledSender, type Stop } from './dispatch.ts'
import { deliveryEvidence } from './evidence.ts'
import { LATE } from './held.ts'
import { outgoing } from './outgoing.ts'
import { picturesOf, withBytes } from './pictures.ts'
import { publishers as registered } from './publishers.ts'
import { agentRuleBroken } from './rules.ts'
import type { DueItem, Picture, Publisher, PublishOutcome } from './types.ts'

export interface ItemRow extends LedgerItem {
  utm_content: string | null; state: ItemState; format: DueItem['format']; reply_to: string | null; options: string; scheduled_at: number | null; flags: string; hold: string | null; queued: number
}

/** The due item as its network receives it: links to the company's own domains tagged. `pictures` are read here unless the caller has them. */
export async function sendable(db: D1Database, row: ItemRow, account: AccountRow, pictures?: Picture[]): Promise<DueItem> {
  return outgoing(db, dueItem(row, account, pictures ?? await picturesOf(db, row.id)), row.campaign, row.utm_content)
}

export interface Flag { code: string; blocking: boolean; [fact: string]: unknown }
export const blockingFlags = (row: Pick<ItemRow, 'flags'>) => (JSON.parse(row.flags) as Flag[]).filter(flag => flag.blocking === true)

/** True when an agent asked for this item to be published. */
export const agentScheduled = (item: Pick<ItemRow, 'scheduled_by' | 'agent'>) => item.scheduled_by ? !!(JSON.parse(item.scheduled_by) as { agent?: unknown }).agent : !!item.agent
/** Who decides about an item that holds: the person who scheduled it, else the person it speaks for. */
export const holdOwner = (item: Pick<ItemRow, 'scheduled_by' | 'person_id'>) => item.scheduled_by ? (JSON.parse(item.scheduled_by) as { person_id: string }).person_id : item.person_id

export const hold = (owner: string, reason: string, extra: Record<string, unknown> = {}) => JSON.stringify({ owner_id: owner, reason, next_attempt_at: null, ...extra })

/** Holds an item a send-time check stopped, for the person who decides about it, with no automatic retry. */
export const holdFor = (mover: Mover, item: ItemRow, stop: Stop) =>
  moveItem(mover, item, 'held', `held: ${stop.code}`, { hold: hold(holdOwner(item), stop.reason, { kind: stop.kind, code: stop.code }) }, { revision: item.revision })

/** The item as it is written, before its links are tagged. */
export function dueItem(row: ItemRow, account: AccountRow, media: Picture[]): DueItem {
  return {
    id: row.id, format: row.format, network: account.network, account_id: account.id, person_id: row.person_id, revision: row.revision,
    text: row.text, parts: row.parts ? JSON.parse(row.parts) : null, reply_to: row.reply_to ? JSON.parse(row.reply_to) : null,
    options: JSON.parse(row.options), scheduled_at: row.scheduled_at ?? Date.now(), media,
  }
}

const MAX_WAIT = 31 * 86_400_000
/** What a network answers is its server's choice: its words are kept to what a person reads, and its wait to a month. */
function bounded(outcome: PublishOutcome, now: number): PublishOutcome {
  if (outcome.state === 'posted') return outcome
  const error = { ...outcome.error, code: outcome.error.code.slice(0, 200), message: outcome.error.message.slice(0, 2_000) }
  return outcome.state === 'held' && outcome.next_attempt_at !== null
    ? { ...outcome, error, next_attempt_at: Math.min(outcome.next_attempt_at, now + MAX_WAIT) } : { ...outcome, error }
}

/** Sends a claimed item through its network's publisher and records the outcome on the item and the ledger. */
export async function deliver(env: StumpEnv, row: ItemRow, mover: Mover, publishers: Readonly<Record<string, Publisher>> = registered): Promise<PublishOutcome> {
  const db = env.DB, posting = { ...row, state: 'posting' as const }
  const account = row.account_id ? await readAccount(db, row.account_id) : null
  const publisher = account ? publishers[account.network] : undefined
  // Write the address and fingerprint before each thread request. Settlement
  // can then take over even if the Worker disappears while awaiting the PDS.
  // A concurrent settlement fences the old sender out of every later write.
  let attempt: PostAttempt | undefined
  const checkpoint = async (next: PostAttempt) => {
    const value = hold(holdOwner(row), 'Verify the attempted Bluesky thread part before resuming.', {
      kind: 'bluesky_thread', bluesky_attempt: next, request: crypto.randomUUID(),
    })
    const changed = await db.prepare(`UPDATE stump_items SET hold=? WHERE id=? AND state='posting' AND revision=? AND hold IS ?`)
      .bind(value, row.id, row.revision, posting.hold).run()
    if (!changed.meta.changes) throw new Error('This thread is no longer being sent.')
    posting.hold = value
    attempt = next
  }
  const postingGuard = () => db.prepare(`SELECT CASE WHEN EXISTS(
    SELECT 1 FROM stump_items WHERE id=? AND state='posting' AND revision=? AND hold IS ?
  ) THEN 1 ELSE json('stump_posting_conflict') END`).bind(row.id, row.revision, posting.hold)
  let outcome: PublishOutcome
  if (!account || !publisher) {
    outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'no_publisher', message: `${account ? `Stump has no publisher for ${account.network}` : 'This item has no connected account to publish from'}; Stump publishes to ${Object.keys(publishers).join(', ')}. Draft it for an account on one of those networks, or hand it to a person with stump.handoffs.prepare.` } }
  } else {
    const venue = await readVenue(db, row.venue_id)
    const venueIssue = venue ? itemVenueIssue(venue, row, account) : row.venue_id
      ? { reason: 'The venue is no longer available.' } : null
    const broken = agentScheduled(row) ? agentRuleBroken(account) : null
    if (venueIssue) outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'route_unavailable', message: venueIssue.reason } }
    else if (broken) outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: broken.reason, message: broken.message } }
    else {
      try {
        const due = await sendable(db, row, account)
        const released = row.scheduled_by ? JSON.parse(row.scheduled_by) as { import_evidence?: string; import_written?: string } : {}
        const shown = async (post: DueItem) => (await deliveryEvidence(db, env.AUTH_ORIGIN, account, post)).evidence
        // The company may switch its link tags on or off between the release and the send, as for any planned post: then the words as written still have to be the ones released.
        if (released.import_evidence && released.import_evidence !== await shown(due) && !(released.import_written && released.import_written === await shown(dueItem(row, account, due.media)))) {
          outcome = { state: 'held', kind: 'rule', next_attempt_at: null, error: { code: 'approval_evidence_changed', message: 'The imported post or destination changed. Review it and schedule again.' } }
        } else outcome = await publisher.publish(await withBytes(db, due), { db, env, account, prices: await xPrices(db, account.network), now: () => Date.now(), checkpoint, postingGuard })
      } catch (error) {
        // An exception after a request left may hide a post that went out: never retry it blindly (D-5).
        outcome = { state: 'uncertain', bluesky_attempt: attempt, error: { code: 'publisher_error', message: error instanceof Error ? error.message : 'The publisher failed.' } }
      }
    }
  }
  const settle = async () => {
    const effects = await apply(db, mover, posting, outcome, env.AUTH_ORIGIN)
    await db.batch(attempt ? [postingGuard(), ...effects] : effects)
  }
  try { outcome = bounded(outcome, mover.now()); await settle() } catch (error) {
    // Only the store's own answer was lost: what it wrote down stands.
    if ((await db.prepare('SELECT state FROM stump_items WHERE id=?').bind(row.id).first<{ state: string }>())?.state !== 'posting') throw error
    // An answer that cannot be written down leaves the outcome unknown, for a person to check (D-5).
    outcome = { state: 'uncertain', bluesky_attempt: attempt, error: { code: 'outcome_not_recorded', message: 'The network\'s answer could not be recorded.' } }
    await settle()
  }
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

async function apply(db: D1Database, mover: Mover, item: ItemRow & { state: 'posting' }, outcome: PublishOutcome, origin: string): Promise<D1PreparedStatement[]> {
  const now = mover.now(), owner = holdOwner(item)
  if (outcome.state === 'held') {
    const { owner_id: stepOwner, ...step } = outcome.provider_step ?? { owner_id: null }
    return moveItem(mover, item, 'held', outcome.kind === 'reconnect' ? LOST_SIGN_IN : outcome.error.code, {
      error: JSON.stringify(outcome.error),
      hold: hold(stepOwner ?? owner, outcome.reason ?? outcome.error.message, {
        ...step, kind: outcome.kind, code: outcome.error.code,
        next_attempt_at: outcome.next_attempt_at === null ? null : new Date(outcome.next_attempt_at).toISOString(),
        ...(outcome.keeps_time ? { keeps_time: true } : {}),
      }),
    })
  }
  if (outcome.state === 'failed') {
    return [...moveItem(mover, item, 'failed', outcome.error.code, { error: JSON.stringify(outcome.error), hold: null }),
      ...await recordOutcome(db, item, { state: 'failed', url: null, network_id: null, error: outcome.error }, now)]
  }
  if (outcome.state === 'uncertain') {
    const reason = 'The network did not confirm this post, so it may be out. Look for it on the account first: do not write it again.'
    return [...moveItem(mover, item, 'uncertain', outcome.error.code, { error: JSON.stringify(outcome.error), hold: hold(owner, reason, { kind: 'uncertain', code: outcome.error.code, bluesky_attempt: outcome.bluesky_attempt }) }),
      ...await recordOutcome(db, item, { state: 'uncertain', url: null, network_id: null, error: outcome.error, hold: { owner_id: owner, reason } }, now)]
  }
  if (outcome.state === 'partly_posted') {
    return [...moveItem(mover, item, 'partly_posted', outcome.error.code, { hold: null, url: outcome.url, network_id: outcome.network_id, error: JSON.stringify(outcome.error) }),
      ...await recordOutcome(db, item, { state: 'failed', url: outcome.url, network_id: outcome.network_id, error: outcome.error }, now)]
  }
  return [
    ...moveItem(mover, item, 'posted', `${outcome.found ? `found on the network, posted ${new Date(outcome.posted_at).toISOString()}; nothing was sent again` : 'network confirmed'}${outcome.note ? `. ${outcome.note}` : ''}`, { url: outcome.url, network_id: outcome.network_id, posted_at: outcome.posted_at, error: null, hold: null }),
    ...await recordOutcome(db, item, { state: 'posted', origin, url: outcome.url, network_id: outcome.network_id, text: outcome.text, posted_at: outcome.posted_at }, now),
  ]
}

/** Longer than any Worker waits for a network. */
const ABANDONED = 30 * 60_000
/**
 * A send whose Worker ended before the network answered has an unknown outcome, which waits for a person (D-5).
 * A Bluesky thread that recorded its attempt is settled from that instead (items.schedule resolve).
 */
async function settleAbandoned(env: StumpEnv, mover: Mover) {
  const rows = (await env.DB.prepare(`SELECT * FROM stump_items WHERE state='posting' AND updated_at<=? AND COALESCE(json_extract(hold,'$.kind'),'')<>'bluesky_thread' ORDER BY updated_at,id LIMIT 25`)
    .bind(mover.now() - ABANDONED).all<ItemRow>()).results
  for (const row of rows) {
    await env.DB.batch(await apply(env.DB, mover, { ...row, state: 'posting' }, { state: 'uncertain', error: { code: 'send_interrupted', message: 'Stump stopped before the network answered.' } }, env.AUTH_ORIGIN))
  }
}

const missed = { kind: 'overdue', code: 'overdue', reason: 'Its time passed while Stump was not running. Reschedule or drop it.' } satisfies Stop

/**
 * The scheduler tick (the Worker's scheduled event): items whose wait for a
 * rate limit or day limit is over go back on the schedule; then every due item
 * no Pause covers goes out through its network's publisher, one claim at a
 * time. An item an agent scheduled goes out only while that agent's authority
 * stands and within the company's limits for today; otherwise it holds for a
 * person, as it does while agents are paused. An item a blocking check stops holds
 * too, and so does one whose time passed hours ago because nothing ran the scheduler.
 */
export async function publishDue(env: StumpEnv, now = Date.now(), publishers: Readonly<Record<string, Publisher>> = registered) {
  const db = env.DB, mover: Mover = { db, person: null, agent: null, now: () => now }
  const sent: string[] = [], held: string[] = [], failures: unknown[] = []
  try { await settleAbandoned(env, mover) } catch (error) { failures.push(error) }
  const waiting = (await db.prepare(`SELECT * FROM stump_items i WHERE state='held' AND json_extract(hold,'$.kind') IN ('rate_limit','day_limit')
    AND json_extract(hold,'$.next_attempt_at') IS NOT NULL AND json_extract(hold,'$.next_attempt_at')<=? AND ${NOT_PAUSED('i')} LIMIT 25`).bind(new Date(now).toISOString()).all<ItemRow>()).results
  for (const item of waiting) {
    // A wait that ended while nothing ran keeps its own time, so the check below holds it with the other missed ones.
    const { next_attempt_at, keeps_time } = JSON.parse(item.hold!) as { next_attempt_at: string; keeps_time?: true }, over = Date.parse(next_attempt_at)
    await db.batch(moveItem(mover, item, 'scheduled', 'next attempt time', { scheduled_at: keeps_time ? item.scheduled_at : now - over > LATE ? over : now, hold: null }))
  }
  const due = (await db.prepare(`SELECT i.*,${SIGNOFF_PENDING('i', 'i.account_id')} AS signoff_pending
    FROM stump_items i WHERE state='scheduled' AND scheduled_at<=? AND ${NOT_PAUSED('i')} ORDER BY scheduled_at,id LIMIT 25`)
    .bind(now).all<ItemRow & { signoff_pending: number }>()).results
  for (const item of due) {
    if (item.signoff_pending) {
      const [changed] = await db.batch(moveItem(mover, item, 'held', 'sign-off required', {
        hold: hold(holdOwner(item), 'Complete sign-off on this revision, then schedule it again.', { kind: 'signoff', code: 'signoff_required' }),
      }, { revision: item.revision, condition: { sql: `account_id IS ? AND ${SIGNOFF_PENDING('stump_items', 'stump_items.account_id')}`, values: [item.account_id] } }))
      if (changed!.meta.changes) held.push(item.id)
      continue
    }
    // A blocking check never posts, whichever door put the item on the schedule.
    const flagged = blockingFlags(item)[0]
    if (flagged) {
      await db.batch(moveItem(mover, item, 'held', `held: ${flagged.code}`, { hold: hold(holdOwner(item), `A check stops it (${flagged.code}). Fix it, then schedule it again.`, { kind: 'check', flag: flagged }) }))
      held.push(item.id); continue
    }
    // Days without a scheduler must not end in every missed post going out at once.
    if (now - item.scheduled_at! > LATE) {
      if ((await db.batch(holdFor(mover, item, missed)))[0]!.meta.changes) held.push(item.id)
      continue
    }
    // An agent's item goes out only under that agent's authority and the company's limits as they stand now (dispatch.ts).
    const claimed = await claimToSend(env, item, 'scheduled', scheduledSender(item), now, 'scheduled time')
    if (!claimed.claimed) {
      if (claimed.stop && (await db.batch(holdFor(mover, item, claimed.stop)))[0]!.meta.changes) held.push(item.id)
      continue
    }
    // A send that fails here never keeps the posts behind it back.
    try { await deliver(env, item, mover, publishers); sent.push(item.id) } catch (error) { failures.push(error) }
  }
  if (failures.length) throw failures[0]
  return { sent, held }
}
