import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import * as campaigns from '../campaigns/store.ts'
import { shownHandle } from '../accounts/handle.ts'
import { readAccount, type AccountRow } from '../accounts/store.ts'
import { EDITORS, EVERYONE, READERS } from '../people/roles.ts'
import { heldForImport, moveItem, NOT_PAUSED, pauseFor, type ItemState } from '../items/state.ts'
import { queueGuard } from '../publish/dispatch.ts'
import { approvalLine, deliveryEvidence } from '../publish/evidence.ts'
import { sendable } from '../publish/tick.ts'
import { readItem, type FullItemRow } from '../publish/items.ts'
import { commit, item as readSchedulable, mayPublishTo, money, mover, prepare, publishClasses, remaining, scheduleClasses, refuseSentElsewhere } from '../publish/schedule.ts'
import { checkSlots, nextOpen, saveSlots, slotsView } from '../publish/slots.ts'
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
// Buffer has no live queue reader here. A signed-in editor can record removal
// without scheduling anything. Re-import replaces the hold and its evidence.
function bufferId(row: FullItemRow) {
  const options = JSON.parse(row.options)
  return row.state === 'paused' && heldForImport(row) && options.imported_from === 'buffer'
    && typeof options.buffer_update_id === 'string' ? options.buffer_update_id as string : null
}

async function clearance(ctx: ActionContext, row: FullItemRow, args: Args) {
  const account = row.account_id && await readAccount(ctx.db, row.account_id)
  if (!account) refuse('not_found', { account_id: row.account_id })
  mayPublishTo(ctx, account, row)
  const source = bufferId(row)
  await refuseSentElsewhere(ctx.db, row)
  const { post, links, evidence } = await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, await sendable(ctx.db, row, account))
  const saved = JSON.parse(row.hold!).clearance
  if (ctx.agent && (!source || !saved?.id || saved.id !== args.clearance_id || saved.evidence !== evidence || saved.scheduled_at !== row.scheduled_at || saved.time_zone !== row.time_zone)) {
    refuse('confirm_source_cleared', { item_id: row.id, reason: 'Missing or changed Buffer clearance.' })
  }
  return { evidence, line: `Buffer ${source} → ${account.network} ${shownHandle(account)} at ${iso(row.scheduled_at)}: ${[post, ...links].join(' · ')}` }
}

/** The imported posts a release would put back on the schedule, and what X charges for them when they go out. */
async function releasable(ctx: ActionContext, args: Args) {
  if (args.confirm_source_cleared !== true) refuse('confirm_source_cleared')
  const items: string[] = []
  let charge_micro = 0
  const reach = new Map<string, number>()
  for (const id of args.item_ids as string[]) {
    const row = await readItem(ctx.db, id)
    if (!row || !bufferId(row)) continue
    // A post the release will skip as already out is no part of what it is weighed or approved for.
    try { items.push((await clearance(ctx, row, args)).line) }
    catch (error) { if (error instanceof ToolRefusal && error.code === 'already_posted') continue; throw error }
    const left = await remaining(ctx, row)
    charge_micro += left.charge_micro
    if (row.account_id && left.posts) reach.set(row.account_id, left.followers)
  }
  return { items, charge_micro, followers: [...reach.values()].reduce((sum, count) => sum + count, 0) }
}
const accountId = { type: 'string', minLength: 1, maxLength: 64 }
const calendarDate = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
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
  description: 'Pause all publishing or one account for an incident. Queued items hold; resuming lists what will go out and keeps overdue items held until they are rescheduled or dropped.',
  scope: 'stump:calendar', classes: ['live'], clauses: ['STUMP-PLAN-007'],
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
      classify: () => live('publishing', 0),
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
  description: 'Read the calendar, manage queue slots, release imported posts using hold.clearance.id as clearance_id after an editor records Buffer removal, and group posts, pitches, hand-offs and launches into campaigns with recorded results.',
  scope: 'stump:calendar', classes: ['standard', 'live', 'external', 'money'], clauses: ['STUMP-PLAN-001', 'STUMP-PLAN-002', 'STUMP-PLAN-003', 'STUMP-PLAN-007', 'STUMP-IMPORT-001', 'STUMP-SURFACE-004'],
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
      async classify(args, ctx) { await plannable(ctx, args); return [{ class: 'standard', facts: { measure: 1 } }] },
      target: args => ({ kind: 'account', id: String(args.account_id) }),
      async run(args, ctx) {
        const account = await plannable(ctx, args)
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
      async summary(args, ctx) {
        const plan = await queued(ctx, args)
        return { target: { id: plan.item.id, name: `Queue on ${plan.account.network} ${shownHandle(plan.account)} for ${new Date(plan.at).toISOString()}` }, items: [await approvalLine(plan.item, plan.account.id, plan.due)], ...money(plan.charge_micro) }
      },
      target: args => ({ kind: 'item', id: String(args.item_id) }),
      revision: async (args, ctx) => (await readSchedulable(ctx, args.item_id)).revision,
      async run(args, ctx) { return { item: await commit(ctx, await queued(ctx, args), { queued: true }) } },
    },
    record_clearance: {
      roles: EDITORS, personOnly: true,
      properties: { item_ids: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: accountId }, confirm_source_cleared: { type: 'boolean' } },
      required: ['item_ids', 'confirm_source_cleared'],
      classify: args => standard((args.item_ids as string[]).length),
      async run(args, ctx) {
        const id = crypto.randomUUID(), at = ctx.now(), recorded: string[] = [], skipped: Array<{ item_id: string; reason: string; fields?: Record<string, unknown> }> = []
        for (const item of args.item_ids as string[]) {
          const row = await readItem(ctx.db, item)
          if (!row || !bufferId(row)) continue
          let evidence: string
          try { ({ evidence } = await clearance(ctx, row, args)) }
          catch (error) {
            if (!(error instanceof ToolRefusal) || error.code !== 'already_posted') throw error
            skipped.push({ item_id: item, reason: error.code, ...(error.details ? { fields: error.details } : {}) })
            continue
          }
          const hold = JSON.parse(row.hold!)
          if (args.confirm_source_cleared) hold.clearance = { id, person_id: ctx.person.id, at, evidence, scheduled_at: row.scheduled_at, time_zone: row.time_zone }
          else delete hold.clearance
          const reason = args.confirm_source_cleared ? `Buffer ${bufferId(row)} cleared (${id})` : 'Buffer clearance withdrawn'
          const [written] = await ctx.db.batch([
            ctx.db.prepare("UPDATE stump_items SET hold=? WHERE id=? AND state='paused' AND revision=? AND hold=? AND account_id IS ? AND scheduled_at IS ?")
              .bind(JSON.stringify(hold), item, row.revision, row.hold, row.account_id, row.scheduled_at),
            ctx.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,reason,at) SELECT ?,?,'paused','paused',?,?,? WHERE changes()=1")
              .bind(crypto.randomUUID(), item, ctx.person.id, reason, at),
          ])
          if (written!.meta.changes) recorded.push(item)
        }
        return { recorded, skipped, clearance_id: args.confirm_source_cleared ? id : null }
      },
    },
    release_import: {
      roles: EDITORS,
      properties: { item_ids: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: accountId }, confirm_source_cleared: { type: 'boolean' },
        clearance_id: { ...accountId, description: 'Agents supply hold.clearance.id from drafts.revise get. Only a signed-in editor records Buffer removal.' } },
      required: ['item_ids', 'confirm_source_cleared'],
      async classify(args, ctx, completed) {
        if (completed) {
          for (const id of args.item_ids as string[]) {
            const row = await readSchedulable(ctx, id)
            const account = row.account_id && await readAccount(ctx.db, row.account_id)
            if (!account) refuse('not_found', { account_id: row.account_id })
            mayPublishTo(ctx, account, row)
          }
          return [...completed]
        }
        const { followers, charge_micro } = await releasable(ctx, args)
        return [{ class: 'live', facts: { measure: (args.item_ids as string[]).length, service: 'publishing queue' } }, ...publishClasses(followers, charge_micro)]
      },
      async summary(args, ctx) {
        const { items, charge_micro } = await releasable(ctx, args)
        return { target: { name: `Release ${items.length} imported posts` }, items, ...money(charge_micro) }
      },
      async run(args, ctx) {
        if (args.confirm_source_cleared !== true) refuse('confirm_source_cleared', { reason: 'Clear the queue in the tool you switched from first.' })
        const guard = await queueGuard(ctx)
        const now = ctx.now(), released: string[] = [], overdue: string[] = [], stillPaused: string[] = [], skipped: Array<{ item_id: string; reason: string; fields?: Record<string, unknown> }> = []
        for (const id of args.item_ids as string[]) {
          const row = await readItem(ctx.db, id)
          const imported = row && bufferId(row)
          if (!row || row.state !== 'paused' || !imported) { skipped.push({ item_id: id, reason: !row ? 'not_found' : row.state !== 'paused' ? 'not_paused' : 'not_imported' }); continue }
          // A clearance can be withdrawn while another item in this batch is being scheduled.
          let evidence: string
          try { ({ evidence } = await clearance(ctx, row, args)) }
          catch (error) {
            if (!(error instanceof ToolRefusal)) throw error
            skipped.push({ item_id: id, reason: error.code, ...(error.details ? { fields: error.details } : {}) })
            continue
          }
          const reason = ctx.agent ? `import released (Buffer ${imported}, clearance ${args.clearance_id})` : 'import released'
          if (await pauseFor(ctx.db, row.account_id)) { stillPaused.push(id); continue }
          if (row.scheduled_at !== null && row.scheduled_at > now) {
            // A released post goes on the schedule through every check a schedule meets; one that fails stays paused, named with its reason.
            try {
              const plan = await prepare(ctx, 'release_import', { item_id: row.id, account_id: row.account_id ?? undefined, at: new Date(row.scheduled_at).toISOString(), time_zone: row.time_zone ?? undefined }, { accountMayWait: true })
              if (plan.item.hold !== row.hold || plan.item.revision !== row.revision || plan.item.account_id !== row.account_id || plan.item.scheduled_at !== row.scheduled_at) refuse('conflict', { item_id: id })
              await commit(ctx, plan, { reason, release: { guard, evidence } })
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
        return { released, held_overdue: overdue, still_paused: stillPaused, skipped }
      },
    },
  },
}]
