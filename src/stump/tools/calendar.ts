import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import * as campaigns from '../campaigns/store.ts'
import { NETWORK_NAMES, xPrices } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { readAccount, type AccountRow } from '../accounts/store.ts'
import { EDITORS, EVERYONE, READERS } from '../people/roles.ts'
import { RELEASE_AT_ONCE } from '../imports/release.ts'
import { shownHold, waitingDraft, waitingUpdate } from '../imports/old-queue.ts'
import { pictureFlag } from '../drafting/imported-pictures.ts'
import { excerptTitle } from '../lib/discovery/index.ts'
import { heldForImport, moveItem, NOT_PAUSED, pauseFor, type ItemState } from '../items/state.ts'
import { queueGuard } from '../publish/dispatch.ts'
import { approvalLine, asApproved, deliveryEvidence } from '../publish/evidence.ts'
import { lookUp } from '../publish/look.ts'
import { itemOutcome } from '../publish/outcome.ts'
import { publishers } from '../publish/publishers.ts'
import { agentRuleBroken, type BrokenRule } from '../publish/rules.ts'
import { FIRST_YES, outgoingWords, SEND_WORDS, sendKind } from '../publish/standing.ts'
import { dueItem, sendable } from '../publish/tick.ts'
import { wallTime } from '../publish/time.ts'
import type { DueItem } from '../publish/types.ts'
import { readItem, type FullItemRow } from '../publish/items.ts'
import { blockingFlags, checkedFor, commit, item as readSchedulable, mayPublishTo, money, mover, place, prepare, publishClasses, scheduleClasses, refuseSentElsewhere, type Plan } from '../publish/schedule.ts'
import { checkSlots, nextOpen, offSlot, readSlots, saveSlots, slotsView } from '../publish/slots.ts'
import { requireSignoff } from '../signoff/store.ts'
import { CALENDAR_STATES, calendarRange } from '../calendar/range.ts'

const scope = { enum: ['all', 'account'] }

/** Slots are kept by whoever may publish to the account: its editors, or a personal account's own person. */
async function plannable(ctx: ActionContext, args: Args): Promise<AccountRow> {
  const account = await readAccount(ctx.db, String(args.account_id))
  if (!account) refuse('not_found', { account_id: String(args.account_id) })
  if (account.owner_kind === 'company' ? !EDITORS.includes(ctx.person.role) : account.owner_person_id !== ctx.person.id) refuse('not_account_owner', { account_id: account.id })
  return account
}

/** The item checked for the account's next open slot, as any schedule is checked. */
async function queued(ctx: ActionContext, args: Args) {
  const row = await readSchedulable(ctx, args.item_id)
  const at = await nextOpen(ctx.db, String(args.account_id), ctx.now() + 60_000, row.id)
  if (at === null) refuse('no_open_slot', { account_id: String(args.account_id) })
  return prepare(ctx, 'queue', { item_id: row.id, account_id: args.account_id, at: new Date(at).toISOString() })
}

/** The slots as they would be, and every queued post they move or hold. */
async function slotsSummary(args: Args, ctx: ActionContext) {
  const account = await plannable(ctx, args), next = checkSlots(args.time_zone, args.slots)
  const moves = await offSlot(ctx.db, account.id, next, ctx.now())
  return { target: { id: account.id, name: `Change the queue slots of ${account.network} ${shownHandle(account)}` },
    items: [...next.slots.map(slot => `${slot.days.join(', ')} at ${slot.times.join(', ')} (${next.time_zone})`), ...(next.slots.length ? [] : ['No slots']),
      ...moves.map(item => `${item.to === null ? 'Holds' : 'Moves'} "${excerptTitle(item.text, 80)}", set for ${wallTime(item.scheduled_at, next.time_zone)}, ${item.to === null ? 'as no slot is left for it' : `to ${wallTime(item.to, next.time_zone)}`}`)] }
}
/**
 * A yes to the queue is a yes to the account's next open slot, whichever that is when it is given: which one is open moves
 * with the clock and with every other queued post, so the request names the account's slots instead, and changing those asks again.
 */
async function queueSummary(ctx: ActionContext, plan: Plan) {
  const slots = (await readSlots(ctx.db, plan.account.id))!
  return { ...outgoingWords([plan]), target: { id: plan.item.id, name: `Queue on ${plan.account.network} ${shownHandle(plan.account)} for its next open slot` },
    items: [await approvalLine(ctx, plan.item, plan.account.id, plan.due),
      `Goes out at the first free slot after your yes: ${slots.slots.map(slot => `${slot.days.join(', ')} at ${slot.times.join(', ')}`).join('; ')} (${slots.time_zone})`], ...money(plan.charge_micro) }
}
// The tool a post came from has no live queue reader here. A signed-in editor can record removal
// without scheduling anything. Re-import replaces the hold and its evidence.
async function clearance(ctx: ActionContext, row: FullItemRow, args: Args) {
  const account = row.account_id && await readAccount(ctx.db, row.account_id)
  if (!account) refuse('not_found', { account_id: row.account_id })
  mayPublishTo(ctx, account, row)
  const source = waitingUpdate(row)
  await refuseSentElsewhere(ctx.db, row)
  const due = await sendable(ctx.db, row, account)
  const { post, links, evidence } = await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, due)
  const saved = row.hold && JSON.parse(row.hold).clearance
  if (ctx.agent && (!source || !saved?.id || saved.id !== args.clearance_id || saved.evidence !== evidence || saved.scheduled_at !== row.scheduled_at || saved.time_zone !== row.time_zone)) {
    refuse('confirm_source_cleared', { item_id: row.id, reason: `Missing or changed ${source?.tool ?? 'import'} clearance.` })
  }
  // The same evidence over the words as written: link tags may be switched on or off before the post goes out.
  const written = ctx.agent ? (await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, dueItem(row, account, due.media))).evidence : evidence
  return { account, due, evidence, written, line: `${source ? `${source.tool} ${source.id}` : 'Import'} → ${account.network} ${shownHandle(account)} ${waitingDraft(row) ? 'as a draft, not scheduled' : row.scheduled_at === null ? 'with no time' : `on ${wallTime(row.scheduled_at, row.time_zone)}`}: ${[post, ...links].join(' · ')}` }
}

/**
 * Records on a draft that a person confirmed it is gone from the tool it came from, so it can be scheduled like any other.
 * It stays a draft: that tool's own time for it is only in options, and nobody decided to send it yet.
 */
async function confirmDraft(ctx: ActionContext, row: FullItemRow, reason: string, guard: { sql: string; values: (string | number | null)[] }) {
  const hold = heldForImport(row) || !row.hold ? null : JSON.stringify({ ...JSON.parse(row.hold), clearance: undefined }), now = ctx.now()
  const [written] = await ctx.db.batch([
    ctx.db.prepare(`UPDATE stump_items SET options=json_set(options,'$.source_cleared',json(?)),hold=?,updated_at=?
      WHERE id=? AND state=? AND revision=? AND hold IS ? AND options=? AND account_id IS ? AND ${guard.sql}`)
      .bind(JSON.stringify({ person_id: ctx.person.id, agent_id: ctx.agent?.id ?? null, at: iso(now) }), hold, now, row.id, row.state, row.revision, row.hold, row.options, row.account_id, ...guard.values),
    ctx.db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1')
      .bind(crypto.randomUUID(), row.id, row.state, row.state, ctx.person.id, ctx.agent?.id ?? null, reason, now),
  ])
  return written!.meta.changes > 0
}

const IMPORTED = { type: 'array', minItems: 1, maxItems: RELEASE_AT_ONCE, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 64 } }

/** The call's own view of its posts, read together at one moment. What it writes goes to the store itself, and only while each post is still as it was read. */
async function lookingAt(ctx: ActionContext, args: Args): Promise<ActionContext> {
  const now = ctx.now()
  return { ...ctx, db: await lookUp(ctx.db, args.item_ids as string[]), now: () => now }
}

/** Whether its account asks for no sign-off, or has it for this revision. */
async function signedOff(ctx: ActionContext, row: FullItemRow, account: AccountRow) {
  try { await requireSignoff(ctx.db, row, account.id); return true }
  catch (error) { if (error instanceof ToolRefusal && error.code === 'signoff_required') return false; throw error }
}

/** The imported posts a release would put back on the schedule, and what X charges for them when they go out; a draft stays a draft. */
async function releasable(asked: ActionContext, args: Args) {
  if (args.confirm_source_cleared !== true) refuse('confirm_source_cleared')
  const ctx = await lookingAt(asked, args)
  const lines: Array<{ at: number; line: string }> = [], posts: Array<{ item: FullItemRow; account_id: string; account: AccountRow; due: DueItem; when?: string }> = []
  let charge_micro = 0, drafts = 0
  const reach = new Map<string, number>()
  const byPerson = new Map<string, { account: AccountRow; broken: BrokenRule; posts: number }>(), unready: Array<{ id: string; flags: ReturnType<typeof blockingFlags> }> = [], unsigned: FullItemRow[] = [], away = new Map<string, { account: AccountRow; ids: string[] }>()
  let waiting = 0
  for (const id of args.item_ids as string[]) {
    const row = await readItem(ctx.db, id)
    if (!row || !waitingUpdate(row)) continue
    waiting++
    // A post the release will skip is no part of what it is weighed or approved for: one already out, one an agent may not schedule, one that still lacks something.
    let cleared: Awaited<ReturnType<typeof clearance>>
    try { cleared = await clearance(ctx, row, args) }
    catch (error) { if (error instanceof ToolRefusal && error.code === 'already_posted') continue; throw error }
    const { account, due, line } = cleared, draft = waitingDraft(row), broken = ctx.agent && !draft ? agentRuleBroken(account) : null
    if (broken) { byPerson.set(account.id, { account, broken, posts: (byPerson.get(account.id)?.posts ?? 0) + 1 }); continue }
    if (!draft) {
      if (account.state === 'disconnected') { away.set(account.id, { account, ids: [...away.get(account.id)?.ids ?? [], row.id] }); continue }
      if (!await signedOff(ctx, row, account)) { unsigned.push(row); continue }
      // Read again as the release reads it: a repeat noted at the import may be far enough away by now, or the other way round.
      const checked = await checkedFor(ctx, row, account, row.scheduled_at, 'own', due.media), picture = pictureFlag(due.options, due.media.length)
      const flags = [...blockingFlags(checked ?? row), ...(picture ? [picture] : [])]
      if (flags.length) { unready.push({ id: row.id, flags }); continue }
    }
    lines.push({ at: row.scheduled_at ?? Infinity, line })
    // Nothing goes out for a draft until it is scheduled, which is decided on its own.
    if (draft) { drafts++; continue }
    posts.push({ item: row, account_id: cleared.account.id, account: cleared.account, due: cleared.due, ...(row.scheduled_at === null ? {} : { when: wallTime(row.scheduled_at, row.time_zone) }) })
    // Nothing of it is out yet: it waits as it came.
    charge_micro += publishers[cleared.account.network]?.quote?.(cleared.due, await xPrices(ctx.db, cleared.account.network)) ?? 0
    reach.set(cleared.account.id, cleared.account.follower_count ?? 0)
  }
  // Nobody is asked for a yes that would change nothing.
  if (!waiting) refuse('invalid_state', { reason: 'None of these posts waits for its removal from an old tool.', next: 'Posts an account held while its sign-in was over go back with stump.items.schedule put_back. A post held for another reason goes back with schedule at the time you choose.' })
  const [ruled] = byPerson.values()
  if (!posts.length && !drafts && ruled) await refuseAct(ctx, 'stump.calendar.plan', 'release_import', ruled.broken.source, { account_id: ruled.account.id, reason: ruled.broken.reason, ...(ruled.broken.rules ? { rules: ruled.broken.rules } : {}) })
  if (!posts.length && !drafts && unready[0]) refuse('item_flagged', { item_id: unready[0].id, item_ids: unready.map(({ id }) => id), flag: unready[0].flags[0]!.code, flags: unready[0].flags })
  if (!posts.length && !drafts && unsigned[0]) refuse('signoff_required', { item_id: unsigned[0].id, revision: unsigned[0].revision, item_ids: unsigned.map(({ id }) => id), reason: 'Complete sign-off on this revision before its release.' })
  const [gone] = away.values()
  if (!posts.length && !drafts && gone) refuse('account_not_connected', { account_id: gone.account.id, state: gone.account.state, reconnect_url: gone.account.reconnect_url, item_ids: gone.ids })
  const stay = (count: number) => count === 1 ? 'It stays' : 'They stay'
  // Whoever is asked reads the posts in the order they go out, then the drafts, then what this yes leaves waiting.
  const items = [...lines.sort((a, b) => a.at === b.at ? 0 : a.at - b.at).map(({ line }) => line),
    ...[...byPerson.values()].map(({ account, posts }) => `Not in this release: ${posts} for ${shownHandle(account)} on ${NETWORK_NAMES[account.network]}. An agent may not schedule there, so a person releases ${posts === 1 ? 'it' : 'them'} in Settings, Import.`),
    ...(unready.length ? [`Not in this release: ${unready.length} that still ${unready.length === 1 ? 'needs' : 'need'} something first, such as a picture. ${stay(unready.length)} paused.`] : []),
    ...(unsigned.length ? [`Not in this release: ${unsigned.length} that ${unsigned.length === 1 ? 'waits' : 'wait'} for sign-off. ${stay(unsigned.length)} paused.`] : []),
    ...[...away.values()].map(({ account, ids }) => `Not in this release: ${ids.length} for ${shownHandle(account)} on ${NETWORK_NAMES[account.network]}, which is disconnected. Nothing goes out there until somebody connects it again.`),
    // Said of every release and not of the posts it is true of by now, so a yes given a little later still counts.
    ...(posts.length ? ['A post whose time has passed when you say yes does not go out: it is held for a new time. One whose publishing is paused by then stays paused.'] : [])]
  posts.sort((a, b) => (a.item.scheduled_at ?? 0) - (b.item.scheduled_at ?? 0))
  return { items, posts, drafts, charge_micro, followers: [...reach.values()].reduce((sum, count) => sum + count, 0) }
}
const accountId = { type: 'string', minLength: 1, maxLength: 64 }
const calendarDate = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'A UTC date, YYYY-MM-DD. to is exclusive.' }
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString()
const campaignId = { type: 'string', minLength: 1, maxLength: 64 }
const campaignDate = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const campaignText = { type: 'string', minLength: 1, maxLength: 120 }
const campaignTarget = (args: Args) => ({ kind: 'campaign', id: String(args.campaign_id) })
const readCampaign = (args: Args, ctx: ActionContext) => campaigns.read(ctx.db, String(args.campaign_id))
const standard = (measure: number) => [{ class: 'standard' as const, facts: { measure } }]

interface Scope { scope: 'all' | 'account'; account_id: string | null }
async function scopeOf(args: Args, ctx: ActionContext): Promise<Scope & { label: string }> {
  const kind = (args.scope as Scope['scope'] | undefined) ?? 'all'
  if (kind === 'all') {
    if (args.account_id !== undefined) refuse('invalid_arguments', { field: 'account_id', reason: 'scope all takes no account' })
    return { scope: 'all', account_id: null, label: 'all publishing' }
  }
  if (typeof args.account_id !== 'string') refuse('invalid_arguments', { field: 'account_id' })
  const account = await ctx.db.prepare('SELECT id,network,handle FROM stump_accounts WHERE id=?').bind(args.account_id).first<{ id: string; network: string; handle: string }>()
  if (!account) refuse('not_found', { account_id: args.account_id })
  return { scope: 'account', account_id: account.id, label: `${account.network} ${shownHandle(account)}` }
}
const key = (target: Scope) => target.scope === 'all' ? 'all' : `account:${target.account_id}`
const live = (service: string, measure = 1) => [{ class: 'live' as const, facts: { measure, service } }]
const inScope = (target: Scope) => target.scope === 'all' ? '' : ' AND account_id=?'
const scopeArgs = (target: Scope) => target.scope === 'all' ? [] : [target.account_id]

export const calendarTools: StumpTool[] = [{
  name: 'stump.calendar.pause', title: 'Pause or resume publishing',
  description: 'Pause all publishing or one account for an incident. Queued items hold; resuming lists what will go out and keeps overdue items held until they are rescheduled or dropped. state only reads what is paused.',
  scope: 'stump:calendar', classes: ['standard', 'live'], clauses: ['STUMP-PLAN-007'],
  actions: {
    pause: {
      roles: EDITORS,
      properties: { scope, account_id: accountId },
      async classify(args, ctx) { return live((await scopeOf(args, ctx)).label) },
      async summary(args, ctx) { const target = await scopeOf(args, ctx); return { target: { name: `Pause ${target.label}` } } },
      async target(args, ctx) { const target = await scopeOf(args, ctx); return { kind: 'publishing', id: key(target) } },
      async run(args, ctx) {
        const target = await scopeOf(args, ctx), now = ctx.now(), mover = { db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now }
        const existing = await ctx.db.prepare('SELECT paused_at FROM stump_pause WHERE scope_key=?').bind(key(target)).first<{ paused_at: number }>()
        if (existing) return { scope: target.scope, account_id: target.account_id, paused: true, paused_at: iso(existing.paused_at), held: [] }
        const queued = (await ctx.db.prepare(`SELECT id,state FROM stump_items WHERE state='scheduled'${inScope(target)} ORDER BY scheduled_at,id`).bind(...scopeArgs(target)).all<{ id: string; state: ItemState }>()).results
        await ctx.db.batch([
          ctx.db.prepare('INSERT INTO stump_pause(scope_key,scope,account_id,person_id,agent_id,paused_at) VALUES(?,?,?,?,?,?)').bind(key(target), target.scope, target.account_id, ctx.person.id, ctx.agent?.id ?? null, now),
          ctx.db.prepare("INSERT INTO stump_pause_history(id,action,scope,account_id,person_id,agent_id,detail,at) VALUES(?,'pause',?,?,?,?,?,?)")
            .bind(crypto.randomUUID(), target.scope, target.account_id, ctx.person.id, ctx.agent?.id ?? null, JSON.stringify({ held: queued.length }), now),
          ...queued.flatMap(item => moveItem(mover, item, 'paused', 'publishing paused')),
        ])
        ctx.emit('publishing.paused', `stump://publishing/${key(target)}`, { scope: target.scope })
        return { scope: target.scope, account_id: target.account_id, paused: true, paused_at: iso(now), held: queued.map(item => item.id) }
      },
    },
    resume: {
      roles: EDITORS,
      properties: { scope, account_id: accountId },
      async classify(args, ctx) { return live((await scopeOf(args, ctx)).label) },
      async summary(args, ctx) { const target = await scopeOf(args, ctx); return { target: { name: `Resume ${target.label}` } } },
      async target(args, ctx) { const target = await scopeOf(args, ctx); return { kind: 'publishing', id: key(target) } },
      async run(args, ctx) {
        const target = await scopeOf(args, ctx), now = ctx.now(), mover = { db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now }
        const removed = await ctx.db.prepare('DELETE FROM stump_pause WHERE scope_key=? RETURNING scope_key').bind(key(target)).first()
        if (!removed) return { scope: target.scope, account_id: target.account_id, paused: false, will_post: [], held_overdue: [] }
        // Items another Pause still covers stay paused; the rest go out at their time, and overdue ones hold until a person reschedules or drops them.
        // An item paused for its own reason (an import waiting for the person's release, a restore) is not the Pause's to release.
        const paused = (await ctx.db.prepare(`SELECT id,state,account_id,scheduled_at FROM stump_items i WHERE state='paused' AND hold IS NULL${inScope(target)}
          AND NOT EXISTS(SELECT 1 FROM stump_pause p WHERE p.scope_key='all' OR p.scope_key='account:'||i.account_id) ORDER BY scheduled_at,id`)
          .bind(...scopeArgs(target)).all<{ id: string; state: ItemState; account_id: string | null; scheduled_at: number | null }>()).results
        const due = paused.filter(item => item.scheduled_at !== null && item.scheduled_at > now), overdue = paused.filter(item => !due.includes(item))
        await ctx.db.batch([
          ctx.db.prepare("INSERT INTO stump_pause_history(id,action,scope,account_id,person_id,agent_id,detail,at) VALUES(?,'resume',?,?,?,?,?,?)")
            .bind(crypto.randomUUID(), target.scope, target.account_id, ctx.person.id, ctx.agent?.id ?? null, JSON.stringify({ will_post: due.length, held_overdue: overdue.length }), now),
          ...due.flatMap(item => moveItem(mover, item, 'scheduled', 'publishing resumed')),
          ...overdue.flatMap(item => moveItem(mover, item, 'held', 'overdue after a pause',
            { hold: JSON.stringify({ owner_id: ctx.person.id, reason: 'Its time passed while publishing was paused. Reschedule or drop it.', next_attempt_at: null }) })),
        ])
        ctx.emit('publishing.resumed', `stump://publishing/${key(target)}`, { scope: target.scope })
        const view = (item: typeof paused[number]) => ({ item_id: item.id, account_id: item.account_id, scheduled_at: iso(item.scheduled_at) })
        return { scope: target.scope, account_id: target.account_id, paused: false, will_post: due.map(view), held_overdue: overdue.map(view) }
      },
    },
    state: {
      roles: EVERYONE, read: true,
      // Reading the pause changes nothing, so it never waits for a yes.
      classify: () => standard(0),
      async run(_args, ctx) {
        // A poster sees only the Pause over all publishing and over their own accounts (STUMP-TEAM-001.2).
        const own = ctx.person.role === 'poster' ? " WHERE scope='all' OR account_id IN (SELECT id FROM stump_accounts WHERE owner_kind='person' AND owner_person_id=?)" : ''
        const bound = own ? [ctx.person.id] : []
        const paused = (await ctx.db.prepare(`SELECT scope,account_id,person_id,agent_id,paused_at FROM stump_pause${own} ORDER BY paused_at`).bind(...bound).all<{ scope: string; account_id: string | null; person_id: string; agent_id: string | null; paused_at: number }>()).results
        const history = (await ctx.db.prepare(`SELECT action,scope,account_id,person_id,agent_id,at FROM stump_pause_history${own} ORDER BY at DESC,id LIMIT 200`).bind(...bound).all<{ action: string; scope: string; account_id: string | null; person_id: string; agent_id: string | null; at: number }>()).results
        return {
          paused: paused.map(row => ({ scope: row.scope, account_id: row.account_id, person_id: row.person_id, agent_id: row.agent_id, at: iso(row.paused_at) })),
          history: history.map(row => ({ action: row.action, scope: row.scope, account_id: row.account_id, person_id: row.person_id, agent_id: row.agent_id, at: iso(row.at) })),
        }
      },
    },
  },
}, {
  name: 'stump.calendar.plan', title: 'Plan the calendar, queue and campaigns',
  description: `Read the calendar, manage queue slots, release imported posts, drafts included, using hold.clearance.id as clearance_id after an editor records their removal from the old tool (a queued post goes back to its time, a draft stays a draft you can then schedule), and group posts, pitches, hand-offs and launches into campaigns with recorded results. Of these only release_import can send. ${FIRST_YES}`,
  scope: 'stump:calendar', untrusted: true, classes: ['standard', 'live', 'external', 'money'], clauses: ['STUMP-PLAN-001', 'STUMP-PLAN-002', 'STUMP-PLAN-003', 'STUMP-PLAN-007', 'STUMP-IMPORT-001', 'STUMP-SURFACE-004'],
  standing: SEND_WORDS,
  actions: {
    range: {
      roles: EVERYONE, read: true,
      properties: {
        from: calendarDate, to: calendarDate, account_id: accountId, person_id: accountId, venue_id: accountId,
        campaign: { type: 'string', minLength: 1, maxLength: 120 }, state: { enum: [...CALENDAR_STATES] },
        offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      },
      required: ['from', 'to'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      run: calendarRange,
    },
    campaign_create: {
      roles: EDITORS,
      properties: { name: campaignText, product_id: campaignId, goal: { type: 'string', minLength: 1, maxLength: 1000 },
        starts_on: campaignDate, ends_on: campaignDate, utm_campaign: campaignText },
      required: ['name', 'product_id', 'goal', 'starts_on', 'ends_on', 'utm_campaign'],
      classify: () => standard(1),
      summary: args => ({ target: { name: String(args.name) } }),
      run: (args, ctx) => campaigns.create(ctx, args),
    },
    campaign_list: {
      roles: READERS, read: true,
      classify: () => standard(0),
      run: (_args, ctx) => campaigns.list(ctx.db),
    },
    campaign_get: {
      roles: READERS, read: true,
      properties: { campaign_id: campaignId }, required: ['campaign_id'],
      classify: () => standard(0),
      target: campaignTarget,
      async run(args, ctx) { return campaigns.workspace(ctx.db, await readCampaign(args, ctx)) },
    },
    campaign_candidates: {
      roles: EDITORS, read: true,
      properties: { campaign_id: campaignId, q: { type: 'string', maxLength: 150 } }, required: ['campaign_id'],
      classify: () => standard(0),
      target: campaignTarget,
      async run(args, ctx) { return campaigns.candidates(ctx.db, await readCampaign(args, ctx), String(args.q ?? '')) },
    },
    campaign_add: {
      roles: EDITORS,
      properties: { campaign_id: campaignId, member_id: campaignId, member_kind: { enum: ['item', 'handoff'] } },
      required: ['campaign_id', 'member_id', 'member_kind'],
      classify: () => standard(1),
      target: campaignTarget,
      async summary(args, ctx) {
        return { target: { id: String(args.campaign_id), name: (await readCampaign(args, ctx)).name }, items: [String(args.member_id)] }
      },
      async run(args, ctx) {
        return campaigns.add(ctx, await readCampaign(args, ctx), args.member_kind as 'item' | 'handoff', String(args.member_id))
      },
    },
    campaign_archive: {
      roles: EDITORS,
      properties: { campaign_id: campaignId }, required: ['campaign_id'],
      classify: () => standard(1),
      target: campaignTarget,
      async summary(args, ctx) {
        return { target: { id: String(args.campaign_id), name: (await readCampaign(args, ctx)).name } }
      },
      async run(args, ctx) { return campaigns.archive(ctx, await readCampaign(args, ctx)) },
    },
    campaign_launch_create: {
      roles: EDITORS,
      properties: { campaign_id: campaignId, name: campaignText, planned_on: campaignDate },
      required: ['campaign_id', 'name', 'planned_on'],
      classify: () => standard(1),
      target: campaignTarget,
      async summary(args, ctx) {
        return { target: { id: String(args.campaign_id), name: (await readCampaign(args, ctx)).name }, items: [`${args.name} on ${args.planned_on}`] }
      },
      async run(args, ctx) { return campaigns.createLaunch(ctx, await readCampaign(args, ctx), args) },
    },
    campaign_launch_state: {
      roles: EDITORS,
      properties: { campaign_id: campaignId, launch_id: campaignId, launch_state: { enum: campaigns.LAUNCH_STATES } },
      required: ['campaign_id', 'launch_id', 'launch_state'],
      classify: () => standard(1),
      target: campaignTarget,
      async summary(args, ctx) {
        return { target: { id: String(args.campaign_id), name: (await readCampaign(args, ctx)).name }, items: [`Change launch ${args.launch_id} to ${args.launch_state}`] }
      },
      async run(args, ctx) { return campaigns.setLaunchState(ctx, await readCampaign(args, ctx), args) },
    },
    set_slots: {
      roles: EDITORS,
      properties: { account_id: accountId, time_zone: { type: 'string', minLength: 1, maxLength: 64 },
        slots: { type: 'array', maxItems: 20, items: { type: 'object', required: ['days', 'times'], additionalProperties: false,
          properties: { days: { type: 'array', minItems: 1, maxItems: 7, items: { enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] } },
            times: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' } } } } } },
      required: ['account_id', 'time_zone', 'slots'],
      // Slots a queued post stands on move that post, so the change is live (STUMP-SURFACE-008.3); others stay standard (.4).
      async classify(args, ctx, completed) {
        const account = await plannable(ctx, args)
        if (completed) return [...completed]
        const moves = await offSlot(ctx.db, account.id, checkSlots(args.time_zone, args.slots), ctx.now())
        return moves.length ? live('publishing queue', moves.length) : [{ class: 'standard', facts: { measure: 1 } }]
      },
      summary: slotsSummary,
      target: args => ({ kind: 'account', id: String(args.account_id) }),
      async run(args, ctx) {
        const account = await plannable(ctx, args)
        await asApproved(ctx, () => slotsSummary(args, ctx))
        const moved = await saveSlots(ctx, account, checkSlots(args.time_zone, args.slots))
        return { ...await slotsView(ctx.db, account.id, ctx.now()), moved }
      },
    },
    slots: {
      roles: EVERYONE, read: true,
      properties: { account_id: accountId }, required: ['account_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      async run(args, ctx) {
        const account = await readAccount(ctx.db, String(args.account_id))
        // A poster reads only their own accounts' slots (STUMP-TEAM-001.2); any other account reads as not found.
        if (!account || ctx.person.role === 'poster' && !(account.owner_kind === 'person' && account.owner_person_id === ctx.person.id)) refuse('not_found', { account_id: String(args.account_id) })
        return slotsView(ctx.db, account.id, ctx.now())
      },
    },
    queue: {
      roles: EDITORS,
      properties: { item_id: accountId, account_id: accountId }, required: ['item_id', 'account_id'],
      // A queued post goes out in public at its slot and X charges for it, as any schedule does.
      async classify(args, ctx) { return [{ class: 'live', facts: { measure: 1, service: 'publishing queue' } }, ...scheduleClasses([await queued(ctx, args)])] },
      async summary(args, ctx) { return queueSummary(ctx, await queued(ctx, args)) },
      async kind(args, ctx) { const plan = await queued(ctx, args); return sendKind(ctx, [{ item: plan.item, account_id: plan.account.id }]) },
      target: args => ({ kind: 'item', id: String(args.item_id) }),
      revision: async (args, ctx) => (await readSchedulable(ctx, args.item_id)).revision,
      async run(args, ctx) {
        const plan = await queued(ctx, args)
        await asApproved(ctx, () => queueSummary(ctx, plan))
        return { item: await commit(ctx, plan, { queued: true }) }
      },
      outcome: itemOutcome,
    },
    record_clearance: {
      roles: EDITORS, personOnly: true,
      properties: { item_ids: IMPORTED, confirm_source_cleared: { type: 'boolean' } },
      required: ['item_ids', 'confirm_source_cleared'],
      classify: args => standard((args.item_ids as string[]).length),
      async run(args, ctx) {
        const look = await lookingAt(ctx, args)
        const id = crypto.randomUUID(), at = ctx.now(), recorded: string[] = [], skipped: Array<{ item_id: string; reason: string; fields?: Record<string, unknown> }> = []
        for (const item of args.item_ids as string[]) {
          const row = await readItem(look.db, item)
          const source = row && waitingUpdate(row)
          if (!row || !source) continue
          let evidence: string
          try { ({ evidence } = await clearance(look, row, args)) }
          catch (error) {
            if (!(error instanceof ToolRefusal) || error.code !== 'already_posted') throw error
            skipped.push({ item_id: item, reason: error.code, ...(error.details ? { fields: error.details } : {}) })
            continue
          }
          const hold = shownHold(row)!
          if (args.confirm_source_cleared) hold.clearance = { id, person_id: ctx.person.id, at, evidence, scheduled_at: row.scheduled_at, time_zone: row.time_zone }
          else delete hold.clearance
          const reason = args.confirm_source_cleared ? `${source.tool} ${source.id} cleared (${id})` : `${source.tool} clearance withdrawn`
          const [written] = await ctx.db.batch([
            ctx.db.prepare("UPDATE stump_items SET hold=? WHERE id=? AND state=? AND revision=? AND hold IS ? AND options=? AND account_id IS ? AND scheduled_at IS ?")
              .bind(JSON.stringify(hold), item, row.state, row.revision, row.hold, row.options, row.account_id, row.scheduled_at),
            ctx.db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,reason,at) SELECT ?,?,?,?,?,?,? WHERE changes()=1')
              .bind(crypto.randomUUID(), item, row.state, row.state, ctx.person.id, reason, at),
          ])
          if (written!.meta.changes) recorded.push(item)
        }
        return { recorded, skipped, clearance_id: args.confirm_source_cleared ? id : null }
      },
    },
    release_import: {
      roles: EDITORS,
      properties: { item_ids: IMPORTED, confirm_source_cleared: { type: 'boolean' },
        clearance_id: { ...accountId, description: 'Agents supply hold.clearance.id from drafts.revise get. Only a signed-in editor records removal from the old tool.' } },
      required: ['item_ids', 'confirm_source_cleared'],
      async classify(args, ctx, completed) {
        if (completed) {
          const look = await lookingAt(ctx, args)
          for (const id of args.item_ids as string[]) {
            const row = await readSchedulable(look, id)
            const account = row.account_id && await readAccount(look.db, row.account_id)
            if (!account) refuse('not_found', { account_id: row.account_id })
            mayPublishTo(ctx, account, row)
          }
          return [...completed]
        }
        const { followers, charge_micro, drafts, posts } = await releasable(ctx, args)
        // Confirming drafts puts nothing on the schedule; each is weighed when it is scheduled.
        if (drafts && !posts.length) return standard(drafts)
        return [{ class: 'live', facts: { measure: posts.length, service: 'publishing queue' } }, ...publishClasses(followers, charge_micro)]
      },
      async summary(args, ctx) {
        const { items, posts, charge_micro, drafts } = await releasable(ctx, args), all = posts.length + drafts
        return { ...outgoingWords(posts), target: { name: `Release ${all} imported post${all === 1 ? '' : 's'}${drafts ? `, ${drafts} of them drafts that stay drafts` : ''}` }, items, ...money(charge_micro) }
      },
      // A draft that stays a draft sends nothing.
      async kind(args, ctx) { return sendKind(ctx, (await releasable(ctx, args)).posts) },
      async run(args, ctx) {
        if (args.confirm_source_cleared !== true) refuse('confirm_source_cleared', { reason: 'Clear the queue in the tool you switched from first.' })
        const guard = await queueGuard(ctx), look = await lookingAt(ctx, args)
        const now = ctx.now(), released: string[] = [], drafts: string[] = [], overdue: string[] = [], stillPaused: string[] = [], skipped: Array<{ item_id: string; reason: string; fields?: Record<string, unknown> }> = []
        for (const id of args.item_ids as string[]) {
          const row = await readItem(look.db, id)
          const imported = row && waitingUpdate(row)
          if (!row || !imported) { skipped.push({ item_id: id, reason: !row ? 'not_found' : row.state !== 'paused' ? 'not_paused' : 'not_imported' }); continue }
          // A clearance can be withdrawn while another item in this batch is being scheduled: the write below asks for the hold as it was read.
          let evidence: string, written: string
          try { ({ evidence, written } = await clearance(look, row, args)) }
          catch (error) {
            if (!(error instanceof ToolRefusal)) throw error
            skipped.push({ item_id: id, reason: error.code, ...(error.details ? { fields: error.details } : {}) })
            continue
          }
          const reason = ctx.agent ? `import released (${imported.tool} ${imported.id}, clearance ${args.clearance_id})` : 'import released'
          if (waitingDraft(row)) {
            if (await confirmDraft(ctx, row, reason, guard)) drafts.push(id)
            else skipped.push({ item_id: id, reason: 'conflict' })
            continue
          }
          if (await pauseFor(look.db, row.account_id)) { stillPaused.push(id); continue }
          if (row.scheduled_at !== null && row.scheduled_at > now) {
            // A released post goes on the schedule through every check a schedule meets; one that fails stays paused, named with its reason.
            try {
              const plan = await prepare(look, 'release_import', { item_id: row.id, account_id: row.account_id ?? undefined, at: new Date(row.scheduled_at).toISOString(), time_zone: row.time_zone ?? undefined }, { accountMayWait: true, stored: row, recheck: 'own' })
              await place(ctx, plan, { reason, release: { guard, evidence, written }, pause: null })
            } catch (error) {
              if (!(error instanceof ToolRefusal)) throw error
              skipped.push({ item_id: id, reason: error.code, ...(error.details ? { fields: error.details } : {}) })
              continue
            }
            released.push(id)
          } else {
            const [written] = await ctx.db.batch(moveItem(mover(ctx), row, 'held', reason + ' after its time',
              { hold: JSON.stringify({ owner_id: ctx.person.id, reason: 'Its time passed before the import was released. Reschedule or drop it.', next_attempt_at: null, kind: 'overdue' }) },
              { revision: row.revision, condition: { sql: `hold=? AND account_id IS ? AND scheduled_at IS ? AND ${NOT_PAUSED('stump_items')} AND ${guard.sql}`, values: [row.hold, row.account_id, row.scheduled_at, ...guard.values] } }))
            if (written!.meta.changes) overdue.push(id)
            else skipped.push({ item_id: id, reason: 'conflict' })
          }
        }
        return { released, held_overdue: overdue, still_paused: stillPaused, skipped, drafts,
          ...(drafts.length ? { next: 'The posts in drafts were drafts in the old tool and are still drafts here: nothing sends them yet. Schedule each with stump.items.schedule once its text is agreed; due_at in options.buffer or options.source_post is the time it had there, if any.' } : {}) }
      },
    },
  },
}]
