import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { xPrices } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { readAccount, reconnectStep } from '../accounts/store.ts'
import { loadBrand } from '../drafting/check.ts'
import { withoutPicture } from '../drafting/imported-pictures.ts'
import { prepareSave, readItem as readDraft, storeCheck } from '../drafting/items.ts'
import { imageAlt, imageBase64, imageFile, readImage } from '../drafting/media.ts'
import { parse } from '../drafting/records.ts'
import { moveItem, pauseFor } from '../items/state.ts'
import { usdFromMicros } from '../lib/x/index.ts'
import { CONTRIBUTORS, EDITORS, EVERYONE } from '../people/roles.ts'
import { canVerifyBluesky } from '../publish/bluesky.ts'
import { sendable } from '../publish/tick.ts'
import { approvalLine, asApproved, deliveryEvidence } from '../publish/evidence.ts'
import { itemView, readItem, type FullItemRow } from '../publish/items.ts'
import { agentRuleBroken } from '../publish/rules.ts'
import { blockingFlags, commit, holdOwner, item, mayPublishTo, mover, place, prepare, money, publishClasses, remaining, resolveUncertain, scheduleClasses, sendNow, SCHEDULABLE, type Plan } from '../publish/schedule.ts'
import { itemOutcome, outcomeLinks, type After } from '../publish/outcome.ts'
import { textsOf } from '../publish/parts.ts'
import { putBack, putBackClasses, putBackKind, putBackPreview, putBackReads, putBackSummary } from '../publish/put-back.ts'
import { masterReads, postReads } from '../publish/reads.ts'
import { FIRST_YES, outgoingWords, SEND_WORDS, sendKind } from '../publish/standing.ts'
import { wallTime } from '../publish/time.ts'
import { lookUpCeiling } from '../publish/x.ts'

// stump.items.schedule and stump.items.media: schedule, publish, resume and
// settle items on connected accounts, one master's variants at once, and the
// media an item carries with its alt text (STUMP-PUBLISH-002 to -006, STUMP-DRAFT-010).
// Scheduling and publishing are editors' work; a contributor drafts and marks
// items ready for sign-off and cannot schedule or publish (STUMP-TEAM-001, STUMP-TEAM-002.7).

const id = { type: 'string', minLength: 1, maxLength: 64 }
const at = { type: 'string', minLength: 10, maxLength: 40 }
const timeZone = { type: 'string', minLength: 1, maxLength: 64 }
const TOOL = 'stump.items.schedule'

/** Include the resolved schedule so a change to the post or its time needs fresh approval. */
const when = (plan: Plan) => wallTime(plan.at, plan.zone)
const summary = async (ctx: ActionContext, plans: Plan[], verb: string, includeSchedule = false) => ({
  ...outgoingWords(plans.map(plan => ({ ...plan, ...(includeSchedule ? { when: when(plan) } : {}) }))),
  target: { name: `${verb} ${plans.length === 1 ? `on ${plans[0]!.account.network} ${shownHandle(plans[0]!.account)}` : `${plans.length} posts`}` },
  items: await Promise.all(plans.map(async plan => {
    const post = await approvalLine(ctx, plan.item, plan.account.id, plan.due)
    return includeSchedule ? `${post} for ${when(plan)}` : post
  })),
  ...money(plans.reduce((sum, plan) => sum + plan.charge_micro, 0)),
})
/** The kind of public send these plans are (publish/standing.ts). */
const kindOf = (ctx: ActionContext, plans: Plan[]) => sendKind(ctx, plans.map(plan => ({ item: plan.item, account_id: plan.account.id })))
/** The revision a call on one item names. */
const itemRevision = async (args: Args, ctx: ActionContext) => (await item(ctx, args.item_id)).revision
const itemReads = (args: Args, ctx: ActionContext) => postReads(ctx, String(args.item_id), args.account_id)
/** A replay reads the completed receipt through the current account authority. */
async function mayReadPublication(ctx: ActionContext, row: FullItemRow, requested?: unknown) {
  const id = typeof requested === 'string' ? requested : row.account_id
  const account = id ? await readAccount(ctx.db, id) : null
  if (!account) refuse('not_found', { account_id: id })
  mayPublishTo(ctx, account, row)
}
/** The master's revision a schedule_master call names. */
async function masterRevision(args: Args, ctx: ActionContext) {
  const row = await ctx.db.prepare('SELECT revision FROM stump_masters WHERE id=?').bind(String(args.master_id)).first<{ revision: number }>()
  if (!row) refuse('not_found', { master_id: String(args.master_id) })
  return row.revision
}

/** The account a put_back call names. */
async function accountOf(args: Args, ctx: ActionContext) {
  const account = await readAccount(ctx.db, String(args.account_id))
  if (!account) refuse('not_found', { account_id: String(args.account_id) })
  return account
}
const accountTarget = (args: Args) => ({ kind: 'account', id: String(args.account_id) })
const itemIds = { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: id, description: 'put_back: only these of the account\'s held posts. Left out, every one that is still as it was approved.' }

/** What sending the rest of one item computes: its remaining posts and their charge. */
async function rest(ctx: ActionContext, row: FullItemRow, verb: string) {
  const left = await remaining(ctx, row)
  const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  const due = account && await sendable(ctx.db, row, account)
  const delivery = account?.network === 'bluesky' && due && await deliveryEvidence(ctx.db, ctx.env.AUTH_ORIGIN, account, due)
  // What stands beside a thread's words went out with its first part, and is not sent again with the rest.
  const going = due && (due.format === 'thread' && left.posts < textsOf(due).length
    ? { ...due, parts: textsOf(due).slice(-left.posts), reply_to: null, media: [], options: { visibility: due.options.visibility } } : due)
  const evidence = account && delivery ? [`${shownHandle(account)} · ${delivery.post} · ${delivery.evidence}`, ...delivery.links]
    : account && going && left.posts ? [await approvalLine(ctx, row, account.id, going)] : [row.id]
  // The amount is what sending costs. X also charges for each look that keeps a post from going out twice.
  if (row.network === 'x' && left.posts) evidence.push(`Looks for it among the account's posts on X first, at up to $${usdFromMicros(lookUpCeiling(await xPrices(ctx.db)))} a look`)
  return { left, summary: { ...(account && going && left.posts ? outgoingWords([{ account, due: going }]) : {}), target: { id: row.id, name: `${verb} ${left.posts === 1 ? 'one post' : `${left.posts} posts`}${row.network ? ` on ${row.network}` : ''}` }, items: evidence, ...money(left.charge_micro) } }
}

const verifiable = (row: FullItemRow) => row.state === 'uncertain' || (row.state === 'posting' && row.network === 'bluesky'
  && row.format === 'thread' && parse<{ kind?: string } | null>(row.hold, null)?.kind === 'bluesky_thread')

/** What confirming a post on X without its address may cost at most: X charges for each of the account's posts it returns. */
const lookCost = async (ctx: ActionContext, row: FullItemRow, args: Args) =>
  row.network === 'x' && args.decision === 'posted' && !args.url && !(await itemView(ctx.db, row)).posted_parts.length ? lookUpCeiling(await xPrices(ctx.db)) : 0

/** May this person settle an uncertain item: whoever holds it, the account's owner, or an admin. */
async function maySettle(ctx: ActionContext, row: FullItemRow) {
  if (ctx.person.role === 'owner' || ctx.person.role === 'admin' || holdOwner(row) === ctx.person.id) return
  const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  if (account?.owner_person_id === ctx.person.id) return
  refuse('not_hold_owner', { item_id: row.id, owner_id: holdOwner(row) })
}

/** The checks a partly posted item passes before the rest of it goes out. */
async function resumable(ctx: ActionContext, args: Args): Promise<{ row: FullItemRow; plan: Plan | null; reconnect?: { reason: string; owner_id: string } }> {
  const row = await item(ctx, args.item_id)
  if (row.state === 'held') {
    const hold = parse<{ provider?: string; step?: string; reason: string; owner_id: string } | null>(row.hold, null)
    if (hold?.provider === 'bluesky' && hold.step === 'reconnect_account' && row.account_id) {
      const account = await readAccount(ctx.db, row.account_id)
      if (account && account.state !== 'connected') {
        mayPublishTo(ctx, account, row)
        return { row, plan: null, reconnect: hold }
      }
    }
    // One whose time is still ahead goes back to that time; only `publish` sends it early.
    const ahead = row.scheduled_at !== null && row.scheduled_at > ctx.now()
    return { row, plan: await prepare(ctx, 'resume', { item_id: row.id, ...(ahead ? { at: new Date(row.scheduled_at!).toISOString() } : {}) }, { now: !ahead }) }
  }
  if (row.state === 'cancelled' && ctx.approvers.length) refuse('approval_evidence_changed', { item_id: row.id })
  if (row.state !== 'partly_posted') refuse('not_resumable', { item_id: row.id, state: row.state })
  const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  if (!account || account.state !== 'connected') refuse('account_not_connected', { account_id: row.account_id, state: account?.state ?? null, reconnect_url: account?.reconnect_url ?? null })
  mayPublishTo(ctx, account, row)
  const broken = ctx.agent ? agentRuleBroken(account) : null
  if (broken) await refuseAct(ctx, TOOL, 'resume', broken.source, { account_id: account.id, reason: broken.reason })
  return { row, plan: null }
}

interface MasterHold { item_id: string; reason: string; flag?: unknown; fields?: Record<string, unknown> }
/** `planned`: a variant that would hold is on its way out already, so holding it takes a post off the schedule. */
interface MasterPlan { plans: Plan[]; held: MasterHold[]; planned: boolean }

/** Goes out by itself as it stands: it has its time, waits out a Pause, or waits out a network's limit and is then tried again (publish/tick.ts). */
function onItsWay(row: Pick<FullItemRow, 'state' | 'hold'>) {
  if (row.state === 'scheduled' || row.state === 'paused') return true
  const hold = row.state === 'held' ? parse<{ kind?: string; next_attempt_at?: string | null } | null>(row.hold, null) : null
  return !!hold?.next_attempt_at && (hold.kind === 'rate_limit' || hold.kind === 'day_limit')
}

/**
 * An agent's call that was decided as changing no schedule changes none. A variant can become ready, or get a
 * time, between that decision and the run: the call is refused, and sent again it is decided as things stand.
 */
const decidedToSend = (ctx: ActionContext) => !ctx.agent || !!ctx.decided?.some(item => item.class === 'external')
const decideAgain = (args: Args) => refuse('conflict', { master_id: String(args.master_id),
  reason: 'One of its posts became ready or got a time while this call was being decided. Nothing was scheduled and nothing came off the schedule. Send the call again.' })

/** Each variant of a master: checked on its own; one that fails a check holds alone (STUMP-DRAFT-010.6). */
async function masterPlan(ctx: ActionContext, args: Args): Promise<MasterPlan> {
  const rows = (await ctx.db.prepare(`SELECT id,state,hold FROM stump_items WHERE master_id=? AND state IN (${SCHEDULABLE.map(() => '?').join(',')}) ORDER BY created_at,id`)
    .bind(String(args.master_id), ...SCHEDULABLE).all<Pick<FullItemRow, 'id' | 'state' | 'hold'>>()).results
  if (!rows.length) refuse('not_found', { master_id: String(args.master_id) })
  const plans: Plan[] = [], held: MasterPlan['held'] = []
  for (const variant of rows) {
    try {
      const plan = await prepare(ctx, 'schedule_master', { item_id: variant.id, at: args.at, ...(args.time_zone ? { time_zone: args.time_zone } : {}) }, { holdFlagged: true })
      const flagged = blockingFlags(plan.item)
      if (flagged.length) held.push({ item_id: variant.id, reason: flagged[0]!.code, flag: flagged[0] })
      else plans.push(plan)
    } catch (error) {
      // A product rule refuses the whole call; any other check holds only this variant.
      if (!(error instanceof ToolRefusal) || error.code === 'act_refused' || error.code === 'forbidden' || error.code === 'not_account_owner') throw error
      held.push({ item_id: variant.id, reason: error.code, fields: error.details })
    }
  }
  return { plans, held, planned: rows.some(row => onItsWay(row) && held.some(hold => hold.item_id === row.id)) }
}

/** What a yes to the master leaves behind, for the person deciding: the variant and why it does not go out. */
async function heldLine(ctx: ActionContext, hold: MasterHold) {
  const row = await item(ctx, hold.item_id), account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
  return `Not scheduled: ${account ? `${account.network} ${shownHandle(account)}` : `item ${row.id}`}, ${typeof hold.fields?.reason === 'string' ? hold.fields.reason : hold.reason}`
}

async function masterSummary(ctx: ActionContext, plan: MasterPlan) {
  const said = await summary(ctx, plan.plans, 'Schedule every variant', true)
  // With every variant held, a yes puts nothing on the schedule and takes off what was planned: say so first.
  return { ...said, ...(plan.plans.length ? {} : { target: { name: 'Nothing would be scheduled: every variant is held, and what was planned comes off the schedule' } }),
    items: [...said.items, ...await Promise.all(plan.held.map(hold => heldLine(ctx, hold)))] }
}

async function holdMasterVariant(ctx: ActionContext, row: FullItemRow, hold: MasterHold) {
  if (hold.reason === 'signoff_required') return
  const account = hold.reason === 'account_not_connected' && row.account_id ? await readAccount(ctx.db, row.account_id) : null
  const ended = account?.state === 'expired'
  const reason = ended ? reconnectStep(account, /revoked/i.test(account.state_reason ?? '') ? 'revoked' : 'expired') : typeof hold.fields?.reason === 'string' ? hold.fields.reason : hold.reason
  const next = typeof hold.fields?.next_open_at === 'string' ? hold.fields.next_open_at : null
  const value = JSON.stringify({ owner_id: ctx.person.id, reason, next_attempt_at: next,
    kind: ended ? 'reconnect' : hold.reason === 'shared_limit' ? 'shared_limit' : 'check',
    ...(hold.flag ? { flag: hold.flag } : {}), ...(hold.fields && !ended ? { fields: hold.fields } : {}) })
  const where = { sql: 'scheduled_at IS ? AND account_id IS ?', values: [row.scheduled_at, row.account_id] }
  if (row.state === 'held') {
    await ctx.db.prepare('UPDATE stump_items SET hold=?,updated_at=? WHERE id=? AND state=? AND revision=? AND hold IS ? AND ' + where.sql)
      .bind(value, ctx.now(), row.id, row.state, row.revision, row.hold, ...where.values).run()
  } else if (SCHEDULABLE.includes(row.state)) {
    await ctx.db.batch(moveItem(mover(ctx), row, 'held', `held: ${reason}`, { hold: value }, { revision: row.revision, condition: where }))
  }
}

/**
 * A change to an item's media is an edit (STUMP-SURFACE-009): the media write and a new
 * revision of the item's words land together, so an item that was ready, scheduled or
 * paused returns to draft with its approval cleared, and what it waited on is asked
 * for again. The item's stored check then reads the media as it is now
 * (STUMP-PUBLISH-002.5). Answers the item as saved, and what the save did to its schedule.
 */
async function mediaEdit(ctx: ActionContext, itemId: string, change: (guard: unknown[]) => D1PreparedStatement, reason: string, also: (guard: unknown[]) => D1PreparedStatement[] = () => []) {
  const row = await readDraft(ctx, itemId)
  if (row.person_id !== ctx.person.id && !EDITORS.includes(ctx.person.role)) refuse('forbidden', { item_id: itemId })
  const saved = await prepareSave(ctx, await loadBrand(ctx.db), row, { text: (row.text as string | null) ?? null, parts: parse<string[] | null>(row.parts, null) }, reason)
  const guard = [row.id, row.revision, row.state, row.account_id ?? null], first = also(guard)
  const [written, update] = (await ctx.db.batch([...first, change(guard), ...saved.statements])).slice(first.length)
  if (!written!.meta.changes || !update!.meta.changes) {
    const current = await readItem(ctx.db, itemId)
    refuse('revision_conflict', { item_id: itemId, current_revision: current?.revision ?? null })
  }
  const next = (await readItem(ctx.db, itemId))!
  await storeCheck(ctx, { ...next })
  ctx.emit('item.saved', `stump://items/${itemId}`, { revision: saved.revision })
  return { item: await itemView(ctx.db, (await readItem(ctx.db, itemId))!), ...(saved.after_save ? { after_save: saved.after_save } : {}) }
}

export const itemTools: StumpTool[] = [{
  name: TOOL, title: 'Schedule and publish items',
  description: `Schedule an item to a connected account at a time in its time zone, publish it now, resume a partly posted thread, verify an uncertain Bluesky post, thread or reply at its scheduled record, settle other uncertain items (on X, Mastodon, Facebook and Instagram, resolve with decision posted and no url looks for the post and sends nothing), or schedule every variant of a master post with one action. After an account whose sign-in ended is connected again, put_back returns its held posts to the times they had, on one yes: only those still as they were approved, with every other one named in left_out and why; put_back_preview shows both lists and changes nothing. Before a yes, have a person look at the network for each post marked look_first: Stump cannot tell whether it is already up by hand. ${FIRST_YES} A post reads as posted only once the network reads it back.`,
  scope: 'stump:items', untrusted: true, classes: ['external', 'money', 'gated', 'standard'], clauses: ['STUMP-PUBLISH-002', 'STUMP-PUBLISH-003', 'STUMP-PUBLISH-004', 'STUMP-PUBLISH-005', 'STUMP-PUBLISH-014', 'STUMP-PUBLISH-016', 'STUMP-PUBLISH-006', 'STUMP-DRAFT-010', 'STUMP-SURFACE-005'],
  standing: SEND_WORDS,
  actions: {
    schedule: {
      roles: EDITORS,
      properties: { item_id: id, account_id: id, at, previous_at: at, time_zone: timeZone }, required: ['item_id', 'account_id', 'at'],
      async classify(args, ctx, completed) {
        if (!completed) return scheduleClasses([await prepare(ctx, 'schedule', args)])
        await mayReadPublication(ctx, await item(ctx, args.item_id), args.account_id)
        return [...completed]
      },
      async summary(args, ctx) { return summary(ctx, [await prepare(ctx, 'schedule', args)], 'Schedule a post', true) },
      async kind(args, ctx) { return kindOf(ctx, [await prepare(ctx, 'schedule', args)]) },
      target: args => ({ kind: 'item', id: String(args.item_id) }), revision: itemRevision, reads: itemReads,
      async run(args, ctx) {
        const plan = await prepare(ctx, 'schedule', args)
        await asApproved(ctx, () => summary(ctx, [plan], 'Schedule a post', true))
        return { item: await commit(ctx, plan) }
      },
      outcome: itemOutcome,
    },
    publish: {
      roles: EDITORS,
      properties: { item_id: id, account_id: id }, required: ['item_id'],
      async classify(args, ctx, completed) {
        if (!completed) return scheduleClasses([await prepare(ctx, 'publish', args, { now: true })])
        await mayReadPublication(ctx, await item(ctx, args.item_id), args.account_id)
        return [...completed]
      },
      async summary(args, ctx) { return summary(ctx, [await prepare(ctx, 'publish', args, { now: true })], 'Publish now') },
      async kind(args, ctx) { return kindOf(ctx, [await prepare(ctx, 'publish', args, { now: true })]) },
      target: args => ({ kind: 'item', id: String(args.item_id) }), revision: itemRevision, reads: itemReads,
      async run(args, ctx) {
        const plan = await prepare(ctx, 'publish', args, { now: true })
        await asApproved(ctx, () => summary(ctx, [plan], 'Publish now'))
        const pause = await pauseFor(ctx.db, plan.account.id)
        if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
        await place(ctx, plan)
        return sendNow(ctx, plan.item.id, 'scheduled')
      },
      outcome: itemOutcome,
    },
    resume: {
      roles: EDITORS,
      properties: { item_id: id }, required: ['item_id'],
      async classify(args, ctx, completed) {
        if (completed) {
          await mayReadPublication(ctx, await item(ctx, args.item_id))
          return [...completed]
        }
        const { row, plan, reconnect } = await resumable(ctx, args)
        if (reconnect) return [{ class: 'gated', facts: { measure: 1, provider: 'bluesky', step: 'reconnect_account' } }]
        if (plan) return scheduleClasses([plan])
        const { left } = await rest(ctx, row, 'Resume')
        return publishClasses(left.followers, left.charge_micro)
      },
      async summary(args, ctx) {
        const { row, plan, reconnect } = await resumable(ctx, args)
        if (reconnect) return { target: { id: reconnect.owner_id, name: reconnect.reason }, items: [row.id] }
        return plan ? summary(ctx, [plan], 'Resume', plan.at === row.scheduled_at) : (await rest(ctx, row, 'Resume')).summary
      },
      // The rest of a thread that is partly out carries on a send already decided; a post that never went out is one of its own.
      async kind(args, ctx) { const { plan } = await resumable(ctx, args); return plan ? kindOf(ctx, [plan]) : null },
      target: args => ({ kind: 'item', id: String(args.item_id) }), revision: itemRevision, reads: itemReads,
      async run(args, ctx) {
        const { row, plan, reconnect } = await resumable(ctx, args)
        if (reconnect) return { outcome: 'held', item: await itemView(ctx.db, row) }
        if (!plan) return sendNow(ctx, row.id, 'partly_posted')
        const back = plan.at === row.scheduled_at
        await asApproved(ctx, () => summary(ctx, [plan], 'Resume', back))
        if (back) { const item = await commit(ctx, plan); return { outcome: item.state, item } }
        const pause = await pauseFor(ctx.db, plan.account.id)
        if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
        await place(ctx, plan)
        return sendNow(ctx, row.id, 'scheduled')
      },
      outcome: itemOutcome,
    },
    resolve: {
      roles: EDITORS,
      properties: { item_id: id, decision: { enum: ['posted', 'not_posted', 'retry'] }, url: { type: 'string', minLength: 8, maxLength: 2048 } }, required: ['item_id', 'decision'],
      async classify(args, ctx, completed) {
        const row = await item(ctx, args.item_id)
        if (!completed && !verifiable(row)) refuse('not_uncertain', { item_id: row.id, state: row.state })
        await maySettle(ctx, row)
        if (completed) {
          await mayReadPublication(ctx, row)
          return [...completed]
        }
        if (canVerifyBluesky(row)) {
          if (args.decision !== 'posted') refuse('outcome_unconfirmed', { item_id: row.id, reason: 'Bluesky has not confirmed a failed send. Check the scheduled record before trying again.' })
          return [{ class: 'standard', facts: { measure: 1 } }]
        }
        // Looking for the account's own lost post sends nothing and claims nothing: Meta's list decides. An address somebody gives does claim something.
        if (args.decision === 'posted' && !args.url && (row.network === 'facebook' || row.network === 'instagram')) return [{ class: 'standard', facts: { measure: 1 } }]
        const gated = { class: 'gated' as const, facts: { measure: 1, provider: row.network ?? 'network', step: 'uncertain_outcome' } }
        const look = await lookCost(ctx, row, args)
        if (args.decision !== 'retry') return [gated, ...(look > 0 ? [{ class: 'money' as const, facts: { measure: usdFromMicros(look), currency: 'usd', counterparty: 'x' } }] : [])]
        // A network rule that bars an agent from sending bars it here too. It is said before anybody is asked to approve.
        const account = ctx.agent && row.account_id ? await readAccount(ctx.db, row.account_id) : null, broken = account && agentRuleBroken(account)
        if (broken) await refuseAct(ctx, TOOL, 'resolve', broken.source, { account_id: account.id, reason: broken.reason, item_id: row.id, state: row.state })
        // Sending it again posts what the network has not confirmed, and X charges for it.
        const { left } = await rest(ctx, row, 'Send again')
        return [gated, ...publishClasses(left.followers, left.charge_micro)]
      },
      async summary(args, ctx) {
        const row = await item(ctx, args.item_id)
        if (canVerifyBluesky(row)) {
          return { target: { id: row.id, name: 'Verify the scheduled Bluesky record' },
            items: [`Item ${row.id}, revision ${row.revision}, Bluesky account ${row.account_id}, scheduled for ${row.scheduled_at === null ? 'an unknown time' : wallTime(row.scheduled_at, row.time_zone)}`,
              ...(args.url ? [`At ${String(args.url)}`] : [])] }
        }
        if (args.decision === 'retry') return (await rest(ctx, row, 'Send again')).summary
        // The approver reads the post's words, never an id, and that a look sends nothing.
        const look = await lookCost(ctx, row, args), words = row.text ?? parse<string[]>(row.parts, [])[0] ?? ''
        // The address given goes on the ledger as this post's, and not every network lets Stump read whose post is there.
        const account = row.account_id ? await readAccount(ctx.db, row.account_id) : null
        return { target: { id: row.id, name: look > 0 ? 'Look whether it is on X. Nothing is sent' : args.decision === 'posted' ? 'Confirm it posted' : 'Record it did not post' },
          items: [words.length > 100 ? `${words.slice(0, 100)}…` : words || row.id, ...(account ? [`On ${account.network} ${shownHandle(account)}`] : []),
            ...(args.decision === 'posted' && args.url ? [`At ${String(args.url)}`] : [])], ...money(look) }
      },
      async kind(args, ctx) { const row = await item(ctx, args.item_id); return args.decision === 'retry' ? sendKind(ctx, [{ item: row, account_id: row.account_id }]) : null },
      target: args => ({ kind: 'item', id: String(args.item_id) }), revision: itemRevision, reads: itemReads,
      async run(args, ctx) {
        const row = await item(ctx, args.item_id)
        if (!verifiable(row)) refuse('not_uncertain', { item_id: row.id, state: row.state })
        await maySettle(ctx, row)
        const decision = args.decision as 'posted' | 'not_posted' | 'retry'
        if (decision === 'retry') await asApproved(ctx, async () => (await rest(ctx, row, 'Send again')).summary)
        // Refused here, it was not sent again, and whether the first send is up is as unknown as before.
        if (decision === 'retry' && !canVerifyBluesky(row)) {
          const pause = await pauseFor(ctx.db, row.account_id)
          if (pause) refuse('publishing_paused', { scope: pause.scope, account_id: pause.account_id })
          await prepare(ctx, 'resolve', { item_id: row.id }, { now: true, unsettled: true })
        }
        const settled = await resolveUncertain(ctx, row, decision, typeof args.url === 'string' ? args.url : undefined)
        if (decision !== 'retry') return { item: settled }
        // The owner chose to send it again: it goes out now, through every check.
        const plan = await prepare(ctx, 'resolve', { item_id: row.id }, { now: true })
        if (plan.item.revision !== row.revision) refuse('revision_conflict', { item_id: row.id, current_revision: plan.item.revision })
        await place(ctx, plan)
        return sendNow(ctx, row.id, 'scheduled')
      },
      outcome: itemOutcome,
    },
    schedule_master: {
      roles: EDITORS,
      properties: { master_id: id, at, time_zone: timeZone }, required: ['master_id', 'at'],
      async classify(args, ctx) {
        const plan = await masterPlan(ctx, args)
        // With nothing to schedule and nothing to take off the schedule there is nothing to say yes to: the answer names what stops each
        // account. Marking a variant that has no time as held is upkeep, and run() keeps the call to that.
        return plan.plans.length || plan.planned ? scheduleClasses(plan.plans, plan.held.length) : [{ class: 'standard', facts: { measure: plan.held.length } }]
      },
      async summary(args, ctx) { return masterSummary(ctx, await masterPlan(ctx, args)) },
      async kind(args, ctx) { return kindOf(ctx, (await masterPlan(ctx, args)).plans) },
      target: args => ({ kind: 'master', id: String(args.master_id) }), revision: masterRevision, reads: (args, ctx) => masterReads(ctx, String(args.master_id)),
      async run(args, ctx) {
        const plan = await masterPlan(ctx, args), sends = decidedToSend(ctx)
        if (!sends && (plan.plans.length || plan.planned)) decideAgain(args)
        await asApproved(ctx, () => masterSummary(ctx, plan))
        for (const hold of plan.held) {
          const row = await readItem(ctx.db, hold.item_id)
          // Read again here, and written only as it was read: a time it got since the check stays.
          if (!sends && row && onItsWay(row)) decideAgain(args)
          if (row) await holdMasterVariant(ctx, row, hold)
        }
        const scheduled = []
        for (const variant of plan.plans) {
          try {
            scheduled.push(await commit(ctx, variant))
          } catch (error) {
            // Capacity or the sign-off path may change before this variant is written.
            if (!(error instanceof ToolRefusal) || !['shared_limit', 'signoff_required'].includes(error.code)) throw error
            const hold = { item_id: variant.item.id, reason: error.code, fields: error.details }
            await holdMasterVariant(ctx, variant.item, hold)
            plan.held.push(hold)
          }
        }
        return { master_id: String(args.master_id), scheduled, held: plan.held.map(hold => ({ item_id: hold.item_id, reason: hold.reason, ...(hold.flag ? { flag: hold.flag } : {}),
          ...(hold.reason === 'account_not_connected' ? { account_id: hold.fields?.account_id ?? null, reconnect_url: hold.fields?.reconnect_url ?? null } : {}) })) }
      },
      outcome: (result, ctx) => outcomeLinks(ctx.env.AUTH_ORIGIN, (result as { scheduled: After[] }).scheduled),
    },
    put_back: {
      roles: EDITORS,
      properties: { account_id: id, item_ids: itemIds }, required: ['account_id'],
      async classify(args, ctx, completed) {
        if (!completed) return putBackClasses(ctx, args)
        mayPublishTo(ctx, await accountOf(args, ctx), { id: '', person_id: ctx.person.id })
        return [...completed]
      },
      summary: (args, ctx) => putBackSummary(ctx, args), kind: (args, ctx) => putBackKind(ctx, args),
      target: accountTarget, revision: async (args, ctx) => (await accountOf(args, ctx)).revision, reads: (args, ctx) => putBackReads(ctx, String(args.account_id)),
      run: (args, ctx) => putBack(ctx, args, now => asApproved(ctx, now)),
      outcome: (result, ctx) => outcomeLinks(ctx.env.AUTH_ORIGIN, (result as { put_back: After[] }).put_back),
    },
    put_back_preview: {
      roles: EDITORS, read: true,
      properties: { account_id: id, item_ids: itemIds }, required: ['account_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      target: accountTarget,
      run: (args, ctx) => putBackPreview(ctx, args),
    },
  },
}, {
  name: 'stump.items.media', title: 'Attach media with alt text',
  description: 'Attach an image to an item with its alt text, put one in the place of another, change an image\'s alt text, remove an image, or read one back with get, for example to take it elsewhere. Each change is a new revision, so a scheduled or ready item goes back to draft and will not go out until you schedule it again: after_save gives the time it had and the next step. An image without alt text keeps its item from being scheduled.',
  scope: 'stump:items', untrusted: true, classes: ['standard'], clauses: ['STUMP-PUBLISH-002', 'STUMP-PUBLISH-003', 'STUMP-PUBLISH-004', 'STUMP-PUBLISH-005', 'STUMP-PUBLISH-014', 'STUMP-PUBLISH-016'],
  actions: {
    attach: {
      roles: CONTRIBUTORS,
      properties: { item_id: id, file: imageFile, alt: imageAlt, replaces: { ...id, description: 'media_id of the item\'s image this one takes the place of.' } },
      required: ['item_id', 'file'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: args => ({ kind: 'item', id: String(args.item_id) }), revision: itemRevision,
      async run(args, ctx) {
        const { name, type, size, bytes, sha256, alt } = await readImage(args.file, args.alt)
        const mediaId = crypto.randomUUID(), itemId = String(args.item_id), replaces = args.replaces === undefined ? null : String(args.replaces)
        if (replaces && !await ctx.db.prepare('SELECT 1 FROM stump_media WHERE id=? AND item_id=?').bind(replaces, itemId).first()) refuse('not_found', { media_id: replaces, item_id: itemId })
        const unchanged = 'EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND account_id IS ?)'
        const saved = await mediaEdit(ctx, itemId, guard => replaces
          // The new image keeps the old one's place in the post.
          ? ctx.db.prepare(`UPDATE stump_media SET id=?,name=?,type=?,size=?,sha256=?,bytes=?,alt=?,created_by=? WHERE id=? AND item_id=? AND ${unchanged}`)
            .bind(mediaId, name, type, size, sha256, bytes, alt, ctx.person.id, replaces, itemId, ...guard)
          : ctx.db.prepare(`INSERT INTO stump_media(id,item_id,name,type,size,sha256,bytes,alt,created_by,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${unchanged}`)
            .bind(mediaId, itemId, name, type, size, sha256, bytes, alt, ctx.person.id, ctx.now(), ...guard), replaces ? 'image replaced' : 'image attached')
        return { media: { id: mediaId, item_id: saved.item.id, name, type, size, sha256, alt }, ...saved }
      },
    },
    get: {
      roles: EVERYONE, read: true, properties: { media_id: id }, required: ['media_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      target: args => ({ kind: 'media', id: String(args.media_id) }),
      async run(args, ctx) {
        const found = await ctx.db.prepare('SELECT id,item_id,name,type,size,sha256,alt,bytes FROM stump_media WHERE id=?').bind(String(args.media_id))
          .first<{ id: string; item_id: string | null; name: string; type: string; size: number; sha256: string; alt: string | null; bytes: ArrayBuffer | number[] }>()
        if (!found || !found.item_id && !EDITORS.includes(ctx.person.role)) refuse('not_found', { media_id: String(args.media_id) })
        // Whoever may read the post may read its picture.
        if (found.item_id) await readDraft(ctx, found.item_id)
        const { bytes, ...media } = found
        return { media, base64: imageBase64(new Uint8Array(bytes)) }
      },
    },
    set_alt: {
      roles: CONTRIBUTORS,
      properties: { media_id: id, alt: imageAlt }, required: ['media_id', 'alt'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: args => ({ kind: 'media', id: String(args.media_id) }),
      async run(args, ctx) {
        const media = await ctx.db.prepare('SELECT m.id,m.item_id,m.name,m.type,m.size,i.person_id FROM stump_media m LEFT JOIN stump_items i ON i.id=m.item_id WHERE m.id=?')
          .bind(String(args.media_id)).first<{ id: string; item_id: string | null; name: string; type: string; size: number; person_id: string | null }>()
        if (!media) refuse('not_found', { media_id: String(args.media_id) })
        if (media.person_id !== ctx.person.id && !EDITORS.includes(ctx.person.role)) refuse('forbidden', { media_id: media.id })
        const alt = String(args.alt).trim() || null
        if (!media.item_id) {
          await ctx.db.prepare('UPDATE stump_media SET alt=? WHERE id=?').bind(alt, media.id).run()
          return { media: { id: media.id, item_id: null, name: media.name, type: media.type, size: media.size, alt } }
        }
        const saved = await mediaEdit(ctx, media.item_id, guard => ctx.db.prepare('UPDATE stump_media SET alt=? WHERE id=? AND EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND account_id IS ?)')
          .bind(alt, media.id, ...guard), 'alt text changed')
        return { media: { id: media.id, item_id: media.item_id, name: media.name, type: media.type, size: media.size, alt }, ...saved }
      },
    },
    remove: {
      roles: CONTRIBUTORS,
      properties: { media_id: id }, required: ['media_id'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: args => ({ kind: 'media', id: String(args.media_id) }),
      async run(args, ctx) {
        const media = await ctx.db.prepare('SELECT id,item_id,name FROM stump_media WHERE id=? AND item_id IS NOT NULL').bind(String(args.media_id)).first<{ id: string; item_id: string; name: string }>()
        if (!media) refuse('not_found', { media_id: String(args.media_id) })
        const post = await item(ctx, media.item_id), { left } = (await ctx.db.prepare('SELECT COUNT(*)-1 AS left FROM stump_media WHERE item_id=?').bind(media.item_id).first<{ left: number }>())!
        const options = withoutPicture(parse<Record<string, unknown>>(post.options, {}), media.name, left)
        const saved = await mediaEdit(ctx, media.item_id, guard => ctx.db.prepare('DELETE FROM stump_media WHERE id=? AND EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND account_id IS ?)')
          .bind(media.id, ...guard), 'image removed', guard => options ? [ctx.db.prepare('UPDATE stump_items SET options=? WHERE id=? AND revision=? AND state=? AND account_id IS ?').bind(JSON.stringify(options), ...guard)] : [])
        return { removed: { id: media.id, name: media.name }, ...saved }
      },
    },
  },
}]
