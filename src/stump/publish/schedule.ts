import { usdFromMicros } from '../lib/x/index.ts'
import { pictureFlag } from '../drafting/imported-pictures.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { PostAttempt } from '../lib/bluesky/index.ts'
import type { ActionContext } from '../actions/types.ts'
import { NETWORK_NAMES, xPrices } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { isMeta } from '../accounts/meta.ts'
import { accessEndsAt, readAccount, reconnectUrl, type AccountRow } from '../accounts/store.ts'
import { refuseWaiting } from '../imports/old-queue.ts'
import { moveItem, NOT_PAUSED, pauseFor, type ItemState, type Mover, type Pause } from '../items/state.ts'
import { ANSWERED, ownPostIds } from '../inbox/store.ts'
import { checkDraft, loadBrand, repeatsOf } from '../drafting/check.ts'
import { requireToneRelease, TONE_CLEAR } from '../drafting/tone.ts'
import { recordOutcome } from '../ledger/record.ts'
import { EDITORS } from '../people/roles.ts'
import { readPerson } from '../people/store.ts'
import { requireSignoff, SIGNOFF_PENDING } from '../signoff/store.ts'
import { itemVenueIssue } from '../venues/delivery.ts'
import { sharedLimitGuard, sharedLimitHold } from '../venues/limits.ts'
import { readVenue, type VenueRow } from '../venues/model.ts'
import { inspectBlueskyRecord, inspectBlueskyThread, canVerifyBluesky } from './bluesky.ts'
import { itemView, readItem, type FullItemRow } from './items.ts'
import { otherAnswer } from './meta-post.ts'
import { publishers } from './publishers.ts'
import { agentRuleBroken, ONE_REPLY, UNENGAGED, X_AI_STEP } from './rules.ts'
import { partStatement, postedParts, textsOf } from './parts.ts'
import { afterPosted, blockingFlags, deliver, holdFor, holdOwner, sendable } from './tick.ts'
import { deliveryEvidence } from './evidence.ts'
import { claimToSend, sentElsewhere } from './dispatch.ts'
import { parseAt, validZone } from './time.ts'
import { picturesOf } from './pictures.ts'
import type { BlueskyReplyTarget, DueItem, Picture, Unseen } from './types.ts'

// Scheduling and delivery truth (STUMP-PUBLISH-006, STUMP-DRAFT-010). Every
// door schedules through prepare(): the same checks, in the same order, before
// anything changes. Product rules (D-1, D-4) refuse with act_refused before
// any policy decision; an item with a blocking flag is never schedulable.

export const SCHEDULABLE: readonly ItemState[] = ['draft', 'ready', 'failed', 'held', 'paused', 'scheduled']
const TOOL = 'stump.items.schedule'

export { blockingFlags }
export type { Flag } from './tick.ts'

/** `checked` holds the draft check run again for an account other than the one the item was checked for, which commit stores. `answers` is the X post this one may answer only once. */
export interface Plan { answers: string | null; item: FullItemRow; account: AccountRow; due: DueItem; at: number; zone: string; charge_micro: number; posts: number; signoff: boolean; checked: { flags: string; claims_used: string } | null; venue: VenueRow | null }

export const mover = (ctx: ActionContext): Mover => ({ db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now })

export async function item(ctx: ActionContext, id: unknown): Promise<FullItemRow> {
  const row = await readItem(ctx.db, String(id))
  if (!row) refuse('not_found', { item_id: String(id) })
  return row
}

/** Who may publish to an account: a company account's editors, or a personal account's own person. */
export function mayPublishTo(ctx: ActionContext, account: AccountRow, row: Pick<FullItemRow, 'person_id' | 'id'>) {
  if (account.owner_kind === 'company') {
    if (!EDITORS.includes(ctx.person.role)) refuse('forbidden', { reason: 'company_accounts_need_editor', role: ctx.person.role })
  } else {
    if (account.owner_person_id !== ctx.person.id) refuse('not_account_owner', { account_id: account.id, owner: { kind: 'person', person_id: account.owner_person_id } })
    // A personal account speaks only for its own person (D-1).
    if (row.person_id !== account.owner_person_id) refuse('not_item_person', { item_id: row.id, person_id: row.person_id, account_id: account.id })
  }
}

/**
 * D-1: one person may not post from two of their accounts into the same
 * thread to look like two voices (STUMP-TRUTH-001.4).
 */
async function oneVoicePerThread(ctx: ActionContext, action: string, row: FullItemRow, account: AccountRow) {
  if (account.owner_kind !== 'person' || !row.reply_to) return
  const thread = (JSON.parse(row.reply_to) as { url: string }).url
  const first = await ctx.db.prepare(`SELECT i.url FROM stump_items i JOIN stump_accounts a ON a.id=i.account_id
    WHERE a.owner_kind='person' AND a.owner_person_id=? AND i.account_id<>? AND i.state IN ('posted','partly_posted','scheduled','posting','uncertain')
      AND (i.url=? OR json_extract(i.reply_to,'$.url')=?) ORDER BY COALESCE(i.posted_at,i.scheduled_at) LIMIT 1`)
    .bind(account.owner_person_id, account.id, thread, thread).first<{ url: string | null }>()
  if (first) await refuseAct(ctx, TOOL, action, { rule: 'D-1', source: 'STUMP-TRUTH-001' }, { account_id: account.id }, { thread_url: thread, first_post: first.url ?? thread })
}

const xStatusId = (url: string) => /\/status(?:es)?\/(\d{1,19})/.exec(url)?.[1] ?? null

/**
 * Another reply from this account to the same X post that is out or on its way, whichever
 * door wrote it: an interaction is answered once (D-4).
 */
export async function earlierReply(db: D1Database, accountId: string, statusId: string, except: ReadonlyArray<string | null>) {
  const rows = (await db.prepare(`SELECT id,state,url,reply_to FROM stump_items WHERE account_id=? AND reply_to IS NOT NULL
    AND state IN (SELECT value FROM json_each(?)) AND instr(json_extract(reply_to,'$.url'),?)>0 ORDER BY COALESCE(posted_at,scheduled_at),id`)
    .bind(accountId, JSON.stringify(ANSWERED), statusId).all<{ id: string; state: ItemState; url: string | null; reply_to: string }>()).results
  return rows.find(row => !except.includes(row.id) && xStatusId((JSON.parse(row.reply_to) as { url: string }).url) === statusId) ?? null
}

/** The same as a condition on the write, so of two replies checked at the same moment only one is scheduled. */
const noOtherReply = (accountId: string, statusId: string, itemId: string) => ({
  sql: `NOT EXISTS(SELECT 1 FROM stump_items other WHERE other.account_id=? AND other.id<>? AND other.state IN (SELECT value FROM json_each(?))
    AND (json_extract(other.reply_to,'$.url')||'/' GLOB ? OR json_extract(other.reply_to,'$.url')||'/' GLOB ?))`,
  values: [accountId, itemId, JSON.stringify(ANSWERED), `*/status/${statusId}[^0-9]*`, `*/statuses/${statusId}[^0-9]*`],
})

/**
 * D-4 on every publishing door: a reply on X goes only to the account's own post or to
 * a post whose author engaged with the account first, and only once per interaction,
 * as an answer to a Facebook or Instagram comment does. Answers the X post that takes this one reply, if it is such a post.
 */
async function engagedFirst(ctx: ActionContext, action: string, row: FullItemRow, account: AccountRow): Promise<string | null> {
  if (isMeta(account.network) && row.reply_to) {
    // Facebook and Instagram answers go to the comments the inbox holds, which the publisher checks; each is answered once.
    const { url } = JSON.parse(row.reply_to) as { url: string }
    const earlier = await otherAnswer(ctx.db, { id: row.id, account_id: account.id, url }, true)
    if (earlier) await refuseAct(ctx, TOOL, action, { rule: 'D-4', source: 'STUMP-INBOX-002' }, { act: `${account.network}_one_reply_per_interaction`, item_id: row.id, reply_item_id: earlier.id, reply_url: earlier.url })
    return null
  }
  if (account.network !== 'x' || !row.reply_to) return null
  const url = (JSON.parse(row.reply_to) as { url: string }).url, id = xStatusId(url)
  // An address that names no X post is the publisher's check to refuse.
  if (!id) return null
  // The account's own post: one Stump posted or recorded on the ledger, or one X showed as the account's when the inbox read a reply to it.
  const own = (await ownPostIds(ctx.db, account.id, [id])).has(id) || await ctx.db.prepare(`SELECT 1 FROM stump_items WHERE account_id=? AND network_id=?
    UNION ALL SELECT 1 FROM stump_inbox_items WHERE account_id=? AND parent_network_id=? AND parent_own=1 LIMIT 1`).bind(account.id, id, account.id, id).first()
  if (own) return null
  const inbox = await ctx.db.prepare('SELECT id,engaged_first FROM stump_inbox_items WHERE account_id=? AND network_id=?').bind(account.id, id)
    .first<{ id: string; engaged_first: number }>()
  if (inbox?.engaged_first !== 1) await refuseAct(ctx, TOOL, action, UNENGAGED, { act: 'x_unengaged_reply', item_id: row.id, url, route: 'handoff' })
  const earlier = await earlierReply(ctx.db, account.id, id, [row.id])
  if (earlier) await refuseAct(ctx, TOOL, action, ONE_REPLY, { act: 'x_one_reply_per_interaction', item_id: row.id, inbox_item_id: inbox!.id, reply_item_id: earlier.id, reply_url: earlier.url })
  return id
}

/**
 * A step a provider keeps for a person, which no policy answers: the step an item is
 * held at, or X's prior approval of an AI-drafted reply, which the company has not
 * recorded (STUMP-SURFACE-005.4, BASE-AGENT-008).
 */
function providerStep(row: FullItemRow, account: AccountRow): { provider: string | null; step: string; reason: string } | null {
  const hold = row.hold ? JSON.parse(row.hold) as { provider?: string; step?: unknown; detail?: string; reason?: string; account_id?: string } : null
  if (hold?.provider === 'bluesky' && hold.step === 'reconnect_account' && hold.account_id === account.id && account.state === 'connected') return null
  if (typeof hold?.step === 'string') return { provider: hold.provider ?? null, step: hold.step, reason: hold.detail ?? hold.reason ?? hold.step }
  if (account.network === 'x' && row.ai && row.reply_to) {
    return { provider: 'x', step: X_AI_STEP, reason: 'X asks for its approval before an app posts AI-drafted replies, and the company has not recorded it. Write your own reply instead.' }
  }
  return null
}

/**
 * The item's draft check for the account it goes out on. Disclosure, near-duplicates and the
 * network's count depend on the account, so an item checked for another account (or none) is
 * checked again for this one, and that check decides (D-2, STUMP-TRUTH-004). A repeat depends on
 * the time as well: one the check found is measured again from the time it is given now, and so is
 * every item once another passed because the two were far enough apart. A release moves no time, so `own` measures
 * only the posts that carry a repeat of their own.
 */
export async function checkedFor(ctx: ActionContext, row: FullItemRow, account: AccountRow, at: number | null, recheck: boolean | 'own' = false, pictures?: Picture[]): Promise<Plan['checked']> {
  const same = row.account_id === account.id, flags = JSON.parse(row.flags) as Array<{ code: string }>, repeats = (flag: { code: string }) => REPEATS.includes(flag.code)
  if (same && recheck !== true && !flags.some(repeats)
    && (recheck === 'own' || (await ctx.db.prepare("SELECT id FROM stump_items WHERE instr(flags,'\"repeats_outside_window\"')>0 LIMIT 2").all<{ id: string }>()).results.every(({ id }) => id === row.id))) return null
  const draft = { ...row, account_id: account.id, network: row.network ?? account.network, parts: row.parts ? JSON.parse(row.parts) as string[] : null, scheduled_at: at,
    reply_to: row.reply_to ? JSON.parse(row.reply_to) as unknown : null, options: JSON.parse(row.options) as Record<string, unknown>, ...(pictures ? { media: pictures } : {}) }
  const brand = await loadBrand(ctx.db)
  if (same) return { flags: JSON.stringify([...flags.filter(flag => !repeats(flag)), ...(await repeatsOf(ctx.db, brand, draft, account, ctx.now())).flags]), claims_used: row.claims_used }
  const check = await checkDraft(ctx.db, brand, draft, await readPerson(ctx.db, row.person_id), ctx.now())
  return { flags: JSON.stringify(check.flags), claims_used: JSON.stringify(check.claims_used) }
}
const REPEATS = ['near_duplicate', 'repeats_outside_window']

async function availableVenue(ctx: ActionContext, row: FullItemRow, account: AccountRow, at: number) {
  const venue = await readVenue(ctx.db, row.venue_id)
  if (row.venue_id) {
    if (!venue) refuse('not_found', { venue_id: row.venue_id })
    const issue = itemVenueIssue(venue, row, account)
    if (issue) refuse('route_unavailable', { venue_id: venue.id, account_id: account.id, ...issue })
  }
  const hold = venue && await sharedLimitHold(ctx.db, venue, at, row.id)
  if (hold) refuse('shared_limit', hold)
  return venue
}

/** A later file from the old tool can show that it sent a post, or a draft someone approved there, after the first import: it is out, and never goes out again from here. */
export async function refuseSentElsewhere(db: D1Database, row: Pick<FullItemRow, 'id' | 'options'>) {
  const sent = await sentElsewhere(db, row)
  if (sent) refuse('already_posted', { item_id: row.id, from: sent.tool, entry_id: sent.id, url: sent.url, posted_at: sent.posted_at })
}

/** Checks one item for one account at one time and answers what scheduling it means. Changes nothing. */
export async function prepare(ctx: ActionContext, action: string, input: { item_id?: unknown; account_id?: unknown; at?: unknown; time_zone?: unknown; previous_at?: unknown }, options: { now?: boolean; holdFlagged?: boolean; accountMayWait?: boolean; unsettled?: boolean; /** Looks for repeats again also where the item's own check found none: others may have gone out since. */ recheck?: boolean | 'own'; /** The item as this call has read it already. */ stored?: FullItemRow } = {}): Promise<Plan> {
  const stored = options.stored ?? await item(ctx, input.item_id)
  let row = stored
  if (typeof input.previous_at === 'string' && (row.state !== 'scheduled' && row.state !== 'paused' || row.account_id !== input.account_id
    || row.scheduled_at === null || row.scheduled_at !== parseAt(input.previous_at, 'UTC')))
    refuse('conflict', { item_id: row.id, reason: 'This item’s schedule changed. Reload the calendar and try again.' })
  if (!SCHEDULABLE.includes(row.state) && !(options.unsettled && row.state === 'uncertain')) refuse('not_schedulable', { item_id: row.id, state: row.state })
  // An imported post goes on the schedule only through release_import, confirming the tool it came from no longer queues it.
  if (action !== 'release_import') refuseWaiting(row)
  requireToneRelease(row)
  await refuseSentElsewhere(ctx.db, row)
  const accountId = typeof input.account_id === 'string' ? input.account_id : row.account_id
  if (!accountId) {
    const connected = await ctx.db.prepare("SELECT 1 FROM stump_accounts WHERE state='connected' LIMIT 1").first()
    refuse('invalid_arguments', { field: 'account_id', item_id: row.id, reason: connected ? 'No account is chosen for this item.' : 'No account is connected to Stump yet.',
      accounts_url: `${ctx.env.AUTH_ORIGIN}/app/settings/accounts` })
  }
  const account = await readAccount(ctx.db, accountId)
  if (!account) refuse('not_found', { account_id: accountId })
  // A released import, or a post for an account whose access ended by its own date, may wait for the owner to reconnect it: at its time it holds with the reconnect step.
  const ends = account.state === 'expired' && !options.accountMayWait ? await accessEndsAt(ctx.env, account) : null
  const waiting = account.state === 'expired' && (options.accountMayWait === true || ends !== null && ends <= ctx.now())
  if (account.state !== 'connected' && !waiting) refuse('account_not_connected', { account_id: account.id, state: account.state, reconnect_url: account.reconnect_url })
  if (row.network && row.network !== account.network) refuse('network_mismatch', { item_network: row.network, account_network: account.network })
  mayPublishTo(ctx, account, row)
  await oneVoicePerThread(ctx, action, row, account)
  const answers = await engagedFirst(ctx, action, row, account)
  const broken = ctx.agent ? agentRuleBroken(account) : null
  if (broken) await refuseAct(ctx, TOOL, action, broken.source, { account_id: account.id, reason: broken.reason, ...(broken.rules ? { rules: broken.rules } : {}) })
  // Whatever the policy says, a step a provider keeps for a person stays with that person.
  const step = providerStep(row, account)
  if (step) refuse('held', { item_id: row.id, ...step })
  const signoff = await requireSignoff(ctx.db, row, account.id)
  const slots = await ctx.db.prepare('SELECT time_zone FROM stump_queue_slots WHERE account_id=?').bind(account.id).first<{ time_zone: string }>()
  const zone = typeof input.time_zone === 'string' ? input.time_zone : row.time_zone ?? slots?.time_zone ?? 'UTC'
  const at = options.now ? ctx.now() : typeof input.at === 'string' && validZone(zone) ? parseAt(input.at, zone) : null
  const pictures = await picturesOf(ctx.db, row.id), checked = await checkedFor(ctx, stored, account, at, options.recheck, pictures)
  if (checked) row = { ...stored, flags: checked.flags }
  const flagged = blockingFlags(row)
  if (flagged.length && !options.holdFlagged) refuse('item_flagged', { item_id: row.id, flag: flagged[0]!.code, flags: flagged })
  // The checks see the text as it will go out, own links tagged (STUMP-LINK-001).
  const due = await sendable(ctx.db, row, account, pictures)
  const missingAlt = due.media.find(media => !media.alt?.trim())
  if (missingAlt) refuse('alt_text_missing', { item_id: row.id, media_id: missingAlt.id })
  // Checked here too: a post imported before pictures were fetched passed its draft check without one.
  const missingPicture = pictureFlag(due.options, due.media.length)
  if (missingPicture) refuse('item_flagged', { item_id: row.id, flag: missingPicture.code, flags: [missingPicture] })
  const publisher = publishers[account.network]
  if (!publisher) refuse('network_unsupported', { network: account.network })
  if (!validZone(zone)) refuse('invalid_arguments', { field: 'time_zone' })
  if (at === null) refuse('invalid_arguments', { field: 'at' })
  if (at < ctx.now() - 60_000) refuse('in_the_past', { at: new Date(at).toISOString() })
  const venue = await availableVenue(ctx, row, account, at)
  const env = { db: ctx.db, env: ctx.env, account, prices: await xPrices(ctx.db, account.network), now: ctx.now }
  // A network's own check may need the account open; a released import that waits for its owner is checked when it is scheduled again.
  const problems = waiting && ends === null ? [] : await publisher.check({ ...due, scheduled_at: at }, env)
  if (problems.length) refuse(problems.some(problem => /too_long|over/.test(problem.code)) ? 'over_limit' : 'not_publishable', { network: account.network, account_id: account.id, problems })
  return { answers, item: row, account, due, at, zone, charge_micro: publisher.quote?.(due, env.prices) ?? 0, posts: due.format === 'thread' ? due.parts?.length ?? 0 : 1, signoff, checked, venue }
}

/** The charge in US dollars as the approval summary's amount, paid to X. */
export const money = (micro: number) => micro === 0 ? {} : { amount: { value: usdFromMicros(micro), currency: 'USD' }, payee: 'X' }

/** The people a post on these accounts reaches: each account's follower count as the network last reported it, once per account. */
export function audience(accounts: Array<Pick<AccountRow, 'id' | 'follower_count'>>): number {
  return [...new Map(accounts.map(account => [account.id, account.follower_count ?? 0])).values()].reduce((sum, count) => sum + count, 0)
}

/**
 * The classes sending posts computes (V1 "Agent door"): external to the public,
 * measured by the followers of the accounts it goes to; money for what X charges
 * for this one call in US dollars, priced once from the company's table (only X
 * charges per post, so X is the counterparty); and variants held for a person.
 * The agent door's adapted policy copy takes a money measure to the millionth.
 */
export function publishClasses(followers: number, micro: number, held = 0) {
  const charge = usdFromMicros(micro)
  return [
    { class: 'external' as const, facts: { measure: followers, counterparty: 'public' as const } },
    ...(charge > 0 ? [{ class: 'money' as const, facts: { measure: charge, currency: 'usd', counterparty: 'x' } }] : []),
    ...(held > 0 ? [{ class: 'gated' as const, facts: { measure: held, provider: 'stump', step: 'rewrite_flagged_variant' } }] : []),
  ]
}

/** The classes a schedule computes from its plans. */
export const scheduleClasses = (plans: Plan[], held = 0) =>
  publishClasses(audience(plans.map(plan => plan.account)), plans.reduce((sum, plan) => sum + plan.charge_micro, 0), held)

/** The posts of an item not yet out at its network, and what sending them costs from the company's price table (STUMP-SURFACE-004). */
export async function remaining(ctx: ActionContext, row: FullItemRow): Promise<{ posts: number; charge_micro: number; followers: number }> {
  const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  if (!account) return { posts: 0, charge_micro: 0, followers: 0 }
  const due = await sendable(ctx.db, row, account), texts = textsOf(due), followers = audience([account])
  const done = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM stump_item_parts WHERE item_id=?').bind(row.id).first<{ n: number }>())?.n ?? 0
  if (done >= texts.length) return { posts: 0, charge_micro: 0, followers }
  const rest: DueItem = due.format === 'thread' ? { ...due, parts: texts.slice(done) } : due
  return { posts: texts.length - done, charge_micro: publishers[account.network]?.quote?.(rest, await xPrices(ctx.db, account.network)) ?? 0, followers }
}

/** Puts a checked item on the schedule and answers it as every door shows it. */
export async function commit(ctx: ActionContext, plan: Plan, options: Parameters<typeof place>[2] = {}) {
  const { warnings } = await place(ctx, plan, options)
  return { ...await itemView(ctx.db, (await readItem(ctx.db, plan.item.id))!), ...(warnings ? { warnings } : {}) }
}

/**
 * Puts a checked item on the schedule: paused while a Pause covers its account. Only the
 * revision that was checked goes on: an item saved since answers revision_conflict.
 */
export async function place(ctx: ActionContext, plan: Plan, options: {queued?: boolean; reason?: string; release?: { guard: { sql: string; values: (string | number | null)[] }; evidence: string; written: string }; blueskyReply?: BlueskyReplyTarget; /** The account's revision this was decided on: a sign-in that ends or starts meanwhile leaves the post where it was. */ connection?: number; /** The Pause as read once for many posts: one that starts or ends meanwhile leaves the post where it was. */ pause?: Pause | null } = {}) {
  const { item: row, account, venue } = plan, now = ctx.now(), pause = options.pause === undefined ? await pauseFor(ctx.db, account.id) : options.pause
  const capacity = venue && sharedLimitGuard(venue, plan.at, row.id)
  const condition = {
    sql: `scheduled_at IS ? AND account_id IS ? AND ${TONE_CLEAR} AND NOT ${SIGNOFF_PENDING('stump_items', '?')}
      AND EXISTS(SELECT 1 FROM stump_signoff_paths WHERE account_id=?)=?${capacity ? ` AND (${capacity.sql})` : ''}`,
    values: [row.scheduled_at, row.account_id, account.id, account.id, Number(plan.signoff), ...(capacity?.values ?? [])],
  }
  if (plan.answers) {
    const only = noOtherReply(account.id, plan.answers, row.id)
    condition.sql += ` AND ${only.sql}`
    condition.values.push(...only.values)
  }
  if (options.release) {
    if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
    condition.sql += ` AND hold=? AND ${NOT_PAUSED('stump_items')} AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND revision=?) AND ${options.release.guard.sql}`
    condition.values.push(row.hold, account.id, account.revision, ...options.release.guard.values)
  }
  if (options.connection !== undefined) {
    condition.sql += " AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND revision=? AND state='connected')"
    condition.values.push(account.id, options.connection)
  }
  if (options.pause !== undefined) condition.sql += ` AND ${pause ? 'NOT ' : ''}${NOT_PAUSED('stump_items')}`
  // On the owner's lasting yes: a take-back that lands first leaves this post where it was.
  if (ctx.standing) {
    condition.sql += ` AND ${ctx.standing.sql}`
    condition.values.push(...ctx.standing.values)
  }
  const guard = { revision: row.revision, condition }
  // A Business agent's consent is kept so the send can check it still stands (dispatch.ts).
  const scheduledBy = JSON.stringify({ person_id: ctx.person.id, agent: ctx.agent ? { id: ctx.agent.id, name: ctx.agent.name } : null, ...(ctx.agent && ctx.consent ? { consent: ctx.consent } : {}), ...(ctx.standing ? { standing: ctx.standing.standing } : {}), ...(options.release && ctx.agent ? { import_evidence: options.release.evidence, import_written: options.release.written } : {}), approved_by: ctx.approvers, at: new Date(now).toISOString() })
  const set = {
    account_id: account.id, network: account.network, scheduled_at: plan.at, time_zone: plan.zone, scheduled_by: scheduledBy, queued: options.queued ? 1 : 0, hold: null, error: null,
    // The check for the account it now goes out on replaces the one made for another account.
    ...(options.blueskyReply ? { reply_to: JSON.stringify({ ...plan.due.reply_to, bluesky: options.blueskyReply }) } : {}),
    ...(plan.checked ? { flags: plan.checked.flags, claims_used: plan.checked.claims_used } : {}),
    ...(ctx.approvers.length ? { approved_by: JSON.stringify(ctx.approvers) } : {}),
    ...(ctx.agent && !row.agent ? { agent: JSON.stringify({ id: ctx.agent.id, name: ctx.agent.name }) } : {}),
  }
  const to: ItemState = pause ? 'paused' : 'scheduled'
  const activity = row.state !== to ? 'scheduled' : row.scheduled_at !== null && row.scheduled_at !== plan.at
    ? `rescheduled from ${new Date(row.scheduled_at).toISOString()} to ${new Date(plan.at).toISOString()}` : 'rescheduled'
  const reason = `${options.reason ?? activity}${plan.signoff ? '' : ' (no sign-off path)'}`
  let written: D1Result[]
  if (row.state === to) {
    // Rescheduling keeps the state; the history still records the new time.
    const columns = Object.keys(set)
    written = await ctx.db.batch([
      ctx.db.prepare(`UPDATE stump_items SET ${columns.map(column => `${column}=?`).join(',')},updated_at=? WHERE id=? AND state=? AND revision=? AND ${condition.sql}`)
        .bind(...Object.values(set), now, row.id, row.state, row.revision, ...condition.values),
      ctx.db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1')
        .bind(crypto.randomUUID(), row.id, row.state, to, ctx.person.id, ctx.agent?.id ?? null, reason, now),
    ])
  } else if (row.state === 'paused' || row.state === 'scheduled') {
    written = await ctx.db.batch(moveItem(mover(ctx), row, to, pause ? `publishing paused (${plan.signoff ? 'signed off' : 'no sign-off path'})` : reason, set, guard))
  } else {
    // It joins the schedule, and a Pause covering its account holds it at once.
    written = await ctx.db.batch([
      ...moveItem(mover(ctx), row, 'scheduled', reason, set, guard),
      ...(pause ? moveItem(mover(ctx), { id: row.id, state: 'scheduled' }, 'paused', 'publishing paused', {}, { revision: row.revision, condition: { sql: 'changes()=1' } }) : []),
    ])
  }
  if (!written[0]!.meta.changes) {
    if (venue) await availableVenue(ctx, row, account, plan.at)
    if (plan.answers) await engagedFirst(ctx, 'schedule', row, account)
    const current = await readItem(ctx.db, row.id)
    if (current?.revision === row.revision) await requireSignoff(ctx.db, current, account.id)
    refuse('revision_conflict', { item_id: row.id, current_revision: current?.revision ?? null, state: current?.state ?? null })
  }
  ctx.emit('item.scheduled', `stump://items/${row.id}`, { account_id: account.id })
  const ends = await accessEndsAt(ctx.env, account)
  return {
    state: to,
    ...(ends !== null && plan.at >= ends ? { warnings: [{ code: 'access_ends_first', access_ends_at: new Date(ends).toISOString(), reconnect_url: reconnectUrl(ctx.env, account.id),
      message: `Stump's access to ${shownHandle(account)} on ${account.network} ${ends <= ctx.now() ? 'ended' : 'ends'} ${new Date(ends).toISOString()}, before this post goes out. Its owner reconnects it at reconnect_url first; otherwise the post is held at its time.` }] } : {}),
  }
}

/** A network that could not be read says nothing about the post; one that was read and does not show it does. */
function notShown(back: Unseen, fields: Record<string, unknown>): never {
  if (back.unread) refuse('outcome_unconfirmed', { ...fields, reason: `The network could not be read: ${back.message}` })
  return refuse('not_found_at_network', { ...fields, message: back.message })
}

/** Sends a scheduled or partly posted item now and answers what the network said. */
export async function sendNow(ctx: ActionContext, id: string, from: 'scheduled' | 'partly_posted') {
  const row = await item(ctx, id)
  const pause = await pauseFor(ctx.db, row.account_id)
  if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
  if (row.account_id) await requireSignoff(ctx.db, row, row.account_id)
  let prefix
  if (from === 'partly_posted' && row.network === 'bluesky') {
    const account = row.account_id && await readAccount(ctx.db, row.account_id)
    if (!account || account.state !== 'connected') refuse('account_not_connected', { account_id: row.account_id })
    mayPublishTo(ctx, account, row)
    const due = await sendable(ctx.db, row, account)
    const before = await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, due)
    const checked = await inspectBlueskyThread(due, { db: ctx.db, env: ctx.env, account, prices: await xPrices(ctx.db, account.network), now: ctx.now })
    if (!checked.ok) notShown(checked, { item_id: row.id })
    if (checked.parts.some(part => part.text !== due.parts?.[part.part])) refuse('revision_conflict', { item_id: row.id })
    // PDS reads may outlast a destination edit or another resume. Only claim
    // the exact prefix and destination we just inspected.
    const current = await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, await sendable(ctx.db, row, account))
    if (current.evidence !== before.evidence) refuse('approval_evidence_changed', { item_id: row.id })
    prefix = { count: checked.parts.length, accountRevision: account.revision }
  }
  // An agent's send is decided at the moment it goes out, as the scheduler's is (dispatch.ts); a person's is their own act.
  const sender = { person: ctx.person.id, agent: ctx.agent ? { id: ctx.agent.id, consent: ctx.consent ?? null } : null, approved: ctx.approvers.length > 0, standing: ctx.standing?.standing }
  const claimed = await claimToSend(ctx.env, row, from, sender, ctx.now(), from === 'scheduled' ? 'published now' : 'resumed', prefix)
  // A failed authorization must not turn a verified prefix into an editable held draft.
  if (!claimed.claimed && claimed.stop && prefix) refuse('conflict', { item_id: row.id, reason: claimed.stop.reason })
  if (!claimed.claimed && claimed.stop && (await ctx.db.batch(holdFor(mover(ctx), row, claimed.stop)))[0]!.meta.changes) {
    return { outcome: 'held' as const, item: await itemView(ctx.db, (await readItem(ctx.db, row.id))!) }
  }
  if (!claimed.claimed) refuse('conflict', { item_id: row.id, state: (await readItem(ctx.db, row.id))?.state })
  const outcome = await deliver(ctx.env, row, mover(ctx))
  return { outcome: outcome.state, ...(outcome.state === 'posted' && outcome.found ? { already_up: true, note: `An earlier try had reached the network. Stump found that post there and sent nothing again; posted_at is when it went up.${outcome.note ? ` ${outcome.note}` : ''}` } : outcome.state === 'posted' && outcome.note ? { note: outcome.note } : {}),
    item: await itemView(ctx.db, (await readItem(ctx.db, row.id))!) }
}

/** Settle only the verified records. Sending any suffix is a separate external act. */
async function settleBlueskyRecord(ctx: ActionContext, row: FullItemRow, url: string | undefined) {
  const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  if (!account || account.network !== 'bluesky' || account.state !== 'connected') {
    refuse('account_not_connected', { account_id: row.account_id, reconnect_url: account?.reconnect_url ?? null })
  }
  mayPublishTo(ctx, account, row)
  const checkPause = async () => {
    const pause = await pauseFor(ctx.db, account.id)
    if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
  }
  await checkPause()
  if (row.scheduled_at === null) refuse('not_found_at_network', { item_id: row.id, reason: 'This post has no scheduled Bluesky record address.' })
  const publish = { db: ctx.db, env: ctx.env, account, prices: await xPrices(ctx.db, account.network), now: ctx.now }
  const hold = row.hold ? JSON.parse(row.hold) as { bluesky_attempt?: PostAttempt } : null
  const due = await sendable(ctx.db, row, account)
  const back = row.format === 'thread'
    ? await inspectBlueskyThread(due, publish, hold?.bluesky_attempt, url)
    : await inspectBlueskyRecord(due, publish, hold?.bluesky_attempt, url, row.updated_at)
  if (!back.ok) notShown(back, { item_id: row.id, network: 'bluesky' })
  const parts = 'parts' in back ? back.parts : [{ part: 0, network_id: back.network_id, url: back.url, ref: { cid: back.cid }, text: back.text }]
  const first = parts[0]!
  const complete = parts.length === textsOf(due).length
  if (!complete && !hold?.bluesky_attempt) refuse('outcome_unconfirmed', { item_id: row.id })
  const now = ctx.now()
  const guard = { revision: row.revision, condition: {
    sql: `scheduled_at=? AND updated_at=? AND account_id=? AND hold IS ? AND ${NOT_PAUSED('stump_items')}
      AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND state='connected' AND revision=?)`,
    values: [row.scheduled_at, row.updated_at, account.id, row.hold, account.id, account.revision],
  } }
  const move = moveItem(mover(ctx), row, complete ? 'posted' : 'partly_posted', 'network confirmed', {
    url: first.url, network_id: first.network_id, posted_at: complete ? now : null, hold: null, error: null,
  }, guard)
  const ledger = complete ? await recordOutcome(ctx.db, row, { state: 'posted', origin: ctx.env.AUTH_ORIGIN, url: first.url, network_id: first.network_id,
    text: parts.map(part => part.text).join('\n\n'), posted_at: now }, now) : []
  try {
    await ctx.db.batch([
      ...move,
      // Only the winner of the transition writes the part and the ledger effect.
      ctx.db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('stump_settlement_conflict') END"),
      ...parts.map(part => partStatement(publish, row, part)),
      ...ledger,
    ])
  } catch (error) {
    await checkPause()
    const current = await readItem(ctx.db, row.id)
    if (current?.state !== row.state) refuse('not_uncertain', { item_id: row.id, state: current?.state ?? null })
    const currentAccount = await readAccount(ctx.db, account.id)
    if (current.revision !== row.revision || current.updated_at !== row.updated_at || current.hold !== row.hold || current.account_id !== row.account_id
      || currentAccount?.revision !== account.revision) refuse('revision_conflict', { item_id: row.id, current_revision: current.revision })
    throw error
  }
  if (complete) await afterPosted(ctx.env, row.id, account.id, undefined)
  return itemView(ctx.db, (await readItem(ctx.db, row.id))!)
}

/** The owner's decision about an item whose outcome the network never confirmed (D-5). */
export async function resolveUncertain(ctx: ActionContext, row: FullItemRow, decision: 'posted' | 'not_posted' | 'retry', url: string | undefined) {
  if (canVerifyBluesky(row)) {
    if (decision !== 'posted') refuse('outcome_unconfirmed', { item_id: row.id, reason: 'Bluesky has not confirmed a failed send. Check the scheduled record before trying again.' })
    return settleBlueskyRecord(ctx, row, url)
  }
  const now = ctx.now()
  if (decision === 'posted') {
    const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
    const publisher = account ? publishers[account.network] : undefined
    if (!url && (!publisher?.find || !row.text || row.format === 'thread')) refuse('invalid_arguments', { field: 'url', reason: 'Give the post\'s address so Stump can read it back.' })
    if (!account || !publisher?.readBack) refuse('account_not_connected', { account_id: row.account_id })
    const reader = { db: ctx.db, env: ctx.env, account, prices: await xPrices(ctx.db, account.network), now: ctx.now }
    const due = await sendable(ctx.db, row, account)
    if (!url) {
      const found = await publisher.find!(due, reader)
      if (!found.ok) refuse(found.absent ? 'not_found_at_network' : 'outcome_unconfirmed', { item_id: row.id, network: account.network, reason: found.message })
      url = found.url
    }
    const back = await publisher.readBack(url, reader, due)
    if (!back.ok) notShown(back, { item_id: row.id, url, network: account.network })
    // Confirming the first post of a thread on X or Mastodon says nothing about the parts after it: those not on record wait for a resume.
    const posts = textsOf(due).length, up = (account.network === 'x' || account.network === 'mastodon') && posts > 1 ? (await postedParts(reader, row)).length : posts
    if (up < posts) {
      const error = { code: 'thread_incomplete', message: `${up} of ${posts} posts are confirmed on ${NETWORK_NAMES[account.network]}. Resume looks for the rest there and sends only what is missing.` }
      await ctx.db.batch([
        ...moveItem(mover(ctx), row, 'partly_posted', 'owner confirmed; network read back', { url: back.url, network_id: back.network_id, hold: null, error: JSON.stringify(error) }),
        ...await recordOutcome(ctx.db, row, { state: 'failed', url: back.url, network_id: back.network_id, error }, now),
      ])
      return itemView(ctx.db, (await readItem(ctx.db, row.id))!)
    }
    // The network's own time where it gives one: a post found an hour later did not go out an hour later.
    const posted_at = back.posted_at ?? now
    await ctx.db.batch([
      ...moveItem(mover(ctx), row, 'posted', back.posted_at ? `found on the network, posted ${new Date(posted_at).toISOString()}` : 'owner confirmed; network read back', { url: back.url, network_id: back.network_id, posted_at, hold: null, error: null }),
      ...await recordOutcome(ctx.db, row, { state: 'posted', origin: ctx.env.AUTH_ORIGIN, url: back.url, network_id: back.network_id,
        text: back.text ?? (row.parts ? (JSON.parse(row.parts) as string[]).join('\n\n') : row.text ?? ''), posted_at }, now),
    ])
    await afterPosted(ctx.env, row.id, account.id, back.followers)
  } else {
    const error = row.error ? JSON.parse(row.error) as { code: string; message: string } : { code: 'uncertain', message: 'The network did not confirm this post.' }
    await ctx.db.batch([
      ...moveItem(mover(ctx), row, 'failed', decision === 'retry' ? 'owner chose to send again' : 'owner found it did not post', { hold: null }),
      ...await recordOutcome(ctx.db, row, { state: 'failed', url: null, network_id: null, error }, now),
    ])
  }
  return itemView(ctx.db, (await readItem(ctx.db, row.id))!)
}

export { holdOwner }
