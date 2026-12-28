// stump.handoffs.prepare: a brief and a draft for one named member at a venue
// whose rules keep posting for its members (STUMP-HANDOFF-001, STUMP-VENUE-006,
// STUMP-VENUE-003.4, D-1, D-2, D-3, D-8). Generated and hand-written drafts go
// through the drafting module exactly as stump.drafts.write does them; where the
// venue bans AI-written text or the person is an outside voice, the brief carries
// talking points and facts, and no text is generated or kept.
import { commitEffect, guardedWrite } from '../actions/commit.ts'
import { answerReview, answerGuard, type AnswerReview } from '../drafting/answer.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { checkDraft, loadBrand, type Brand } from '../drafting/check.ts'
import { draftOf, prepareInsert } from '../drafting/items.ts'
import { requireToneRelease, TONE_CLEAR } from '../drafting/tone.ts'
import { draftingClasses, prepareItem, screen } from '../drafting/write.ts'
import { refuseWaiting } from '../imports/old-queue.ts'
import { hnItemId, hnItemUrl } from '../lib/discovery/hn.ts'
import { normalizeVenueUrl } from '../lib/imports/index.ts'
import { readItem, type FullItemRow } from '../publish/items.ts'
import { notActiveReason, readPerson, type StumpPerson } from '../people/store.ts'
import { handoffEligibility } from '../venues/members.ts'
import { limitOf, venueOrRefuse, type VenueRow } from '../venues/model.ts'
import { routeDelivery, type DeliveryFormat, type ReservedStep } from '../venues/delivery.ts'
import { placementGuard, variantReservation } from '../venues/limits.ts'
import { periodOf } from '../venues/period.ts'
import { isHackerNews, routesFor, threadOf } from '../venues/rules.ts'
import { disclosureFor, factsFor, nextOpening, outsideVoice, talkingPoints } from './brief.ts'
import { duplicateHold, fullPeriodHold, limitHold, ruleHold, ruleHoldJson } from './holds.ts'
import { notOnVenueReason, onVenue, parseLink } from './link.ts'
import { HN_SUBMIT, showHnHold, type ShowHn } from './show-hn.ts'
import { handoffId } from './link-content.ts'

export const TOOL = 'stump.handoffs.prepare'

// The door strips expected_revision before classification. Keep its first read
// through summary and execution, including a call that had to wait for admission.
// A later approval has fresh arguments and the door checks its saved evidence.
const selected = new WeakMap<Args, number>()

export async function savedItem(args: Args, ctx: ActionContext) {
  // Check the intended person before looking up a revision, including at
  // the door's expected_revision check. A contributor prepares only for self.
  if (!['owner', 'admin', 'editor'].includes(ctx.person.role) && args.person_id !== ctx.person.id) refuse('forbidden', { action: 'prepare', role: ctx.person.role, person_id: String(args.person_id) })
  if (typeof args.item_id !== 'string') return null
  const item = await readItem(ctx.db, args.item_id)
  if (!item || ctx.person.role === 'contributor' && item.person_id !== ctx.person.id) refuse('not_found', { item_id: args.item_id })
  const expected = selected.get(args)
  if (expected !== undefined && item.revision !== expected) refuse('revision_conflict', { item_id: item.id, current_revision: item.revision })
  selected.set(args, item.revision)
  return item
}

export interface Plan {
  review: AnswerReview | null; venue: VenueRow; person: StumpPerson; product: Brand['products'][number]; brand: Brand; due: number
  route: 'handoff_draft' | 'handoff_brief'; d8: boolean; writes: boolean
  format: DeliveryFormat; thread: string | null; accountId: string | null; item: FullItemRow | null; step: ReservedStep
  /** Text the call asked for or gave that the brief does not use, and the rule why (D-3, D-8). */
  unused: { field: 'generate' | 'text'; rule: 'D-3' | 'D-8'; source: string; because: string } | null
}

/** Someone on the team who has signed in and may post by hand: everyone but a viewer (D-1, STUMP-TEAM-001). */
async function poster(ctx: ActionContext, id: unknown): Promise<StumpPerson> {
  const person = await readPerson(ctx.db, String(id))
  if (!person || person.status !== 'active') return refuseAct(ctx, TOOL, 'prepare', { rule: 'D-1', source: 'STUMP-TRUTH-001' }, { person_id: String(id), reason: notActiveReason(person) })
  if (person.role === 'viewer') refuse('person_cannot_act', { person_id: person.id, role: person.role, reason: `${person.display_name} reads Stump and does not post.` })
  return person
}

/**
 * The refusals a prepare meets before any policy decision and before anything
 * is written: who it is for and the venue's route from its rules (D-1, D-3).
 * Text the route does not take is not refused: the brief gets talking points
 * and facts instead, and its history says why (D-3, D-8).
 */
export async function plan(ctx: ActionContext, args: Args): Promise<Plan> {
  const item = await savedItem(args, ctx)
  const venue = await venueOrRefuse(ctx.db, args.venue_id), person = await poster(ctx, args.person_id)
  const brand = await loadBrand(ctx.db), product = brand.products.find(entry => entry.id === args.product_id)
  if (!product) refuse('not_found', { product_id: String(args.product_id) })

  const due = Date.parse(String(args.due_at))
  if (!Number.isFinite(due) || due <= ctx.now()) refuse('invalid_arguments', { field: 'due_at', reason: 'Give a time in the future.' })
  if (item) {
    const differs = [
      ...(item.venue_id === venue.id ? [] : [['venue_id', item.venue_id]]), ...(item.person_id === person.id ? [] : [['person_id', item.person_id]]), ...(item.product_id === product.id ? [] : [['product_id', item.product_id]]),
      ...(args.format === undefined || args.format === item.format ? [] : [['format', item.format]]),
      ...(args.account_id === undefined || item.account_id === null || args.account_id === item.account_id ? [] : [['account_id', item.account_id]]),
      ...(args.campaign === undefined || args.campaign === item.campaign ? [] : [['campaign', item.campaign]]),
    ]
    if (differs.length) refuse('variant_mismatch', { item_id: item.id, fields: differs.map(([field]) => field!),
      reason: `The draft has ${differs.map(([field, value]) => `${field} ${value ?? 'none'}`).join(' and ')}.${item.person_id === person.id ? '' : ' A draft is written for one person: name them as person_id in stump.drafts.write.'}${item.venue_id === venue.id && item.product_id === product.id ? '' : ' stump.drafts.revise aim changes its venue and product.'}` })
  }
  if (item && (args.text !== undefined || args.generate === true)) refuse('invalid_arguments', { field: 'item_id', reason: 'Use the checked variant or request a new draft.' })
  const aim = item ? threadOf(venue, item) : null
  const supplied = typeof args.thread_url === 'string' ? args.thread_url : null
  if (item && supplied !== null && (aim === null || normalizeVenueUrl(aim) !== normalizeVenueUrl(supplied))) {
    refuse('variant_mismatch', { item_id: item.id, field: 'thread_url', reason: 'The checked variant targets a different post or thread.' })
  }
  const target = supplied ?? aim
  const link = target ? parseLink(target) : null
  if (link && !onVenue(venue, link)) refuse('link_not_on_venue', { field: 'thread_url', venue_id: venue.id, venue: venue.name, url: target, reason: notOnVenueReason(venue, link) })
  const hn = isHackerNews(venue.url)
  if (hn && args.lapse === 'reassign') refuse('invalid_arguments', { field: 'lapse', reason: 'The named Hacker News author keeps this submission or reply.' })
  const format = args.format ?? item?.format ?? (hn && link ? 'reply' : 'post')
  if (format !== 'post' && format !== 'reply' && format !== 'thread') refuse('invalid_arguments', { field: 'format' })
  const hnParent = hn && link ? hnItemId(link) : null
  if (format === 'reply' && (!link || hn && !hnParent) || hn && (format === 'thread' || format === 'post' && link)) {
    refuse('invalid_arguments', { field: 'thread_url', reason: hn ? 'Provide the exact Hacker News item for a reply. A submission has no parent item.' : 'A reply names the post it answers.' })
  }
  const thread = hnParent ? hnItemUrl(hnParent) : link?.href ?? null
  const accountId = typeof args.account_id === 'string' ? args.account_id : item?.account_id ?? null
  if (item) {
    const reserved = await ctx.db.prepare(`${variantReservation} LIMIT 1`).bind(item.id, item.id).first<{ id: string }>()
    if (reserved) refuse('delivery_reserved', { item_id: item.id, handoff_id: reserved.id })
    // Buffer may still post it: whoever posts it by hand would post it twice.
    refuseWaiting(item)
    requireToneRelease(item)
    if (!['draft', 'ready', 'held'].includes(item.state) || item.state === 'held' && !reusableHold(item)) {
      refuse('variant_unavailable', { item_id: item.id, state: item.state, reason: 'This variant has an existing delivery or hold to resolve.' })
    }
  }
  const step = await routeDelivery(ctx, venue, { format, target: thread ? new URL(thread) : null, account_id: accountId, person,
    at: due, item, text: typeof args.text === 'string' ? args.text : null, generated: args.generate === true || !!ctx.agent, exact: item !== null || args.format !== undefined || args.account_id !== undefined }, brand)
  if (format === 'thread') refuse('route_unavailable', { venue_id: venue.id, format, reason: 'A hand-off records one post. Keep this multi-post variant intact.' })
  // D-8: an outside voice recommending the product, or one Stump would write about it for, gets talking points and facts only.
  const d8 = outsideVoice(person) && (args.recommends === true || args.generate === true || !!(item?.ai || item?.agent))
  const route = routesFor(venue).routes.includes('handoff_draft') && !d8 ? 'handoff_draft' : 'handoff_brief'
  const review = args.answer_review_id && item ? await answerReview(ctx.db, venue, { ...item }, ctx.now()) : null
  if (args.answer_review_id && (!review || review.status !== 'noncommercial' || review.decision?.id !== args.answer_review_id
    || accountId || route !== 'handoff_draft' || args.recommends || thread !== review.context.question || supplied && supplied !== thread)) {
    refuse('variant_mismatch', { item_id: item?.id, reason: 'Use a current noncommercial review for this exact member reply, without a connected account.' })
  }
  const asked = args.generate === true ? 'generate' : typeof args.text === 'string' ? 'text' : null
  if (asked && route === 'handoff_draft') await screen(ctx, draftArgs(args, format, thread), 'create')
  const draftReason = routesFor(venue).reasons.find(reason => reason.route === 'handoff_draft')!
  const unused: Plan['unused'] = asked && route === 'handoff_brief'
    ? !hn && d8 ? { field: asked, rule: 'D-8', source: 'STUMP-HANDOFF-001', because: `${person.display_name} writes their own words from talking points and facts.` }
      : { field: asked, rule: 'D-3', source: draftReason.source_url ?? 'STUMP-VENUE-002', because: draftReason.because }
    : null
  const writes = !!asked && route === 'handoff_draft'
  const reserved = route === 'handoff_brief' && !hn
    ? { ...step, reason: d8 ? `${person.display_name} writes their own words.` : draftReason.because, rule: d8 ? 'D-8' : 'ai_text',
      source_url: d8 ? null : draftReason.source_url ?? null, read_at: d8 ? null : draftReason.read_at ?? null }
    : route === 'handoff_draft' && (writes || item) ? { ...step, step: format === 'reply' ? 'Post the checked reply by hand' : 'Post the checked submission by hand' } : step
  return { review, venue, person, product, brand, due, route, d8, writes, unused, format, thread, accountId,
    item, step: reserved }
}

function reusableHold(item: FullItemRow) {
  const hold = item.hold ? JSON.parse(item.hold) as { rule?: string; venue_id?: string; reason?: string; code?: string } : null
  return hold?.code === 'reply_not_engaged' || hold?.venue_id === item.venue_id && ['posting', 'self_promotion', 'links'].includes(hold?.rule ?? '')
    || hold?.reason === 'near_duplicate'
}

/**
 * What the venue's state allows when the hand-off is written: its gates for this
 * person and its shared limit. These are read when the call runs, not when it is
 * classified, so a call a person approved is judged on the venue as it is then.
 */
export async function admit(ctx: ActionContext, planned: Plan) {
  const { venue, person, due } = planned
  // STUMP-VENUE-006: a member below a gate cannot receive it; someone not yet a member joins first.
  const eligibility = await handoffEligibility(ctx.db, venue, person.id, ctx.now())
  if (!eligibility.join_first && !eligibility.eligible) {
    refuse('gate_unmet', { venue_id: venue.id, venue: venue.name, person_id: person.id, gates: eligibility.unmet.map(unmet => unmet.gate), unmet: eligibility.unmet })
  }
  // STUMP-VENUE-003.4, D-3: the company's shared limit there, counted across people and products. A full period holds the hand-off with the next open date.
  const full = await limitHold(ctx.db, venue, due, null)
  return { eligibility, full }
}

/** The drafting request a hand-off makes: one post for the person at the venue, aimed at the thread the hand-off names. */
const draftArgs = (args: Args, format: DeliveryFormat, thread: string | null): Args => ({
  format, person_id: args.person_id, product_id: args.product_id, venue_id: args.venue_id,
  ...(thread ? format === 'reply' ? { reply_to: { url: thread } } : { thread_url: thread } : {}),
  ...(args.generate === true ? { generate: true } : { text: args.text }), ...(args.campaign !== undefined ? { campaign: args.campaign } : {}), ...(args.recommends !== undefined ? { recommends: args.recommends } : {}),
})

/** Preparing the job leaves the member's step to them. Only an actual provider draft leaves Stump. */
export async function classes(args: Args, ctx: ActionContext) {
  const planned = await plan(ctx, args)
  return draftingClasses(ctx, args.generate === true && planned.writes ? 1 : 0, 1)
}

/** Writes the hand-off: the draft item through the drafting module where the route takes one, then the brief. */
export async function prepare(ctx: ActionContext, args: Args, planned: Plan, showHn: ShowHn | null = null): Promise<string> {
  const { eligibility, full } = await admit(ctx, planned)
  const { review, venue, person, product, brand, due, route, d8, unused, thread, item, step } = planned
  const disclosure = disclosureFor(venue, person, brand, product.name), hn = isHackerNews(venue.url)
  const campaign = item?.campaign ?? (args.campaign as string | undefined) ?? null
  let draft: string | null = null, used: string[] = [], flags: Array<{ code: string; blocking?: unknown; matches?: unknown }> = []
  let newItem: Awaited<ReturnType<typeof prepareInsert>> | null = null
  let itemId = route === 'handoff_draft' ? item?.id ?? null : null
  if (item && route === 'handoff_draft') {
    const checked = await checkDraft(ctx.db, brand, { ...draftOf({ ...item }), account_id: null }, person, ctx.now(), review?.context)
    const blocked = checked.flags.filter(flag => flag.blocking && (review || flag.code !== 'venue_rule'))
    if (review && !checked.passed || blocked.length || !item.text?.trim()) refuse('variant_flagged', { item_id: item.id, flags: blocked, reason: 'Resolve the check on this variant before handing it off.' })
    draft = item.text
    used = checked.claims_used
    flags = checked.flags
  } else if (planned.writes) {
    // A rule or connection changing between classification and execution must
    // never turn a standard, facts-only request into an outside call.
    if (ctx.agent && args.generate === true && !ctx.decided?.some(entry => entry.class === 'external')) refuse('approval_evidence_changed')
    const entry = await prepareItem(ctx, draftArgs(args, planned.format, thread))
    newItem = await prepareInsert(ctx, brand, entry)
    if (newItem.check.flags.some(flag => flag.code === 'disclosure_missing' || flag.code === 'disclosure_below_cut')) {
      entry.text = `${disclosure}\n\n${entry.text ?? ''}`
      newItem = await prepareInsert(ctx, brand, entry)
    }
    itemId = entry.id
    draft = entry.text
    used = newItem.check.claims_used
    flags = newItem.check.flags
  }
  const id = handoffId(), now = ctx.now()
  const facts = review ? [] : factsFor(brand, product.id, now, used)
  const hold = showHnHold(showHn) ?? ruleHold(venue, { draft_text: draft, thread_url: thread, due_at: due }, showHn?.demo_url, !!review) ?? duplicateHold(flags) ?? full
  const state = hold ? 'held' : eligibility.join_first ? 'join_first' : 'open'
  const limit = limitOf(venue), capacity = !hold && limit ? placementGuard(venue, due, null) : null
  // Competing writes in a period can leave a visible shared-limit hold instead of overbooking.
  const after = capacity && limit ? await nextOpening(ctx.db, venue, periodOf(due, limit.per).end, null, !!review) : null
  const raceHold = capacity && limit ? fullPeriodHold(venue, limit, after === null ? null : new Date(after).toISOString()) : null
  const opening = hold?.rule === 'shared_limit' ? Date.parse(hold.next_open_at ?? '') || null : await nextOpening(ctx.db, venue, now, null, !!review)
  const actor = { db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now }
  const guard = item ? `AND EXISTS (SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND account_id IS ? AND hold IS ? AND ${TONE_CLEAR})
    AND NOT EXISTS (${variantReservation})` : ''
  const sameTarget = !item && !showHn && (hn || args.format !== undefined)
  const existing = `SELECT id FROM stump_handoffs WHERE venue_id=? AND person_id=? AND product_id=? AND due_at=? AND thread_url IS ?
    AND show_hn IS NULL AND state IN ('open','join_first','held','posted')`
  const targetValues = [venue.id, person.id, product.id, due, thread]
  const detail = {
    ...(review ? { answer_review_id: review.decision!.id } : {}),
    route, lapse: args.lapse, due_at: new Date(due).toISOString(), item_id: itemId,
    ...(item && itemId ? { item_revision: item.revision } : {}),
    ...(item?.tone_status === 'released' ? { tone_reviewed: true } : {}),
    ...(item && itemId === null ? { source_item_id: item.id, source_item_revision: item.revision } : {}),
    delivery: { ...step, format: planned.format, target_url: thread ?? (hn ? HN_SUBMIT : venue.url), requested_account_id: planned.accountId },
    ...(hold ? { rule: hold.rule, reason: hold.reason, source_url: hold.source_url, ...(hold.next_open_at !== undefined ? { next_open_at: hold.next_open_at } : {}), ...(hold.matches ? { matches: hold.matches } : {}) } : {}),
    ...(eligibility.join_first ? { join_first: true } : {}), ...(d8 ? { d8: true } : {}),
    ...(unused ? { text_not_used: { field: unused.field, rule: unused.rule, source: unused.source, reason: unused.because } } : {}),
  }
  const live = review && answerGuard(review)
  const [written] = await commitEffect(ctx, [
    guardedWrite(ctx, `WITH place AS (SELECT ${capacity?.sql ?? '1'} AS open)
      INSERT INTO stump_handoffs(id,item_id,venue_id,person_id,product_id,state,due_at,lapse,rules,facts,disclosure_line,draft_text,talking_points,own_words_required,
        attestation_required,join_steps,next_open_at,hold,thread_url,campaign,agent,created_by,created_at,updated_at,route,recommends,show_hn,answer_review_id)
      SELECT ?,?,?,?,?,CASE WHEN open THEN ? ELSE 'held' END,?,?,?,?,?,?,?,?,?,?,CASE WHEN open THEN ? ELSE ? END,CASE WHEN open THEN ? ELSE ? END,?,?,?,?,?,?,?,?,?,?
      FROM place WHERE EXISTS (SELECT 1 FROM stump_venues WHERE id=? AND revision=?) ${live ? `AND ${live.sql}` : ''} ${guard} ${sameTarget ? `AND NOT EXISTS(${existing})` : ''}`,
        ...(capacity?.values ?? []), id, itemId, venue.id, person.id, product.id, state, due, String(args.lapse), venue.rules, JSON.stringify(facts), disclosure, draft,
        JSON.stringify(draft === null && !hn ? talkingPoints(venue, product, facts, disclosure) : []), draft === null ? 1 : 0, d8 ? 1 : 0, JSON.stringify(eligibility.join_steps),
        opening, after, hold ? ruleHoldJson(hold, now) : null, raceHold ? ruleHoldJson(raceHold, now) : null, thread, campaign,
        ctx.agent ? JSON.stringify({ id: ctx.agent.id, name: ctx.agent.name }) : null, ctx.person.id, now, now, route,
        args.recommends === true || d8 ? 1 : 0, showHn ? JSON.stringify(showHn) : null, review?.decision?.id ?? null, venue.id, venue.revision,
        ...(live?.values ?? []),
        ...(item ? [item.id, item.revision, item.state, item.account_id, item.hold, item.id, item.id] : []), ...(sameTarget ? targetValues : [])),
    ctx.db.prepare(`INSERT INTO stump_handoff_history(id,handoff_id,action,from_state,to_state,person_id,agent_id,detail,at)
      SELECT ?,id,'prepared',NULL,state,?,?,CASE WHEN state=? THEN ? ELSE ? END,? FROM stump_handoffs WHERE id=?`)
      .bind(crypto.randomUUID(), actor.person.id, actor.agent?.id ?? null, state, JSON.stringify(detail),
        JSON.stringify(raceHold ? { ...detail, ...raceHold } : detail), now, id),
    ...(newItem?.statements ?? []),
    // The new draft and its hand-off share a batch. If the venue changed during preparation, remove the unused draft in that batch.
    ...(newItem ? ['stump_item_history', 'stump_item_revisions', 'stump_items'].map(table =>
      ctx.db.prepare(`DELETE FROM ${table} WHERE ${table === 'stump_items' ? 'id' : 'item_id'}=? AND NOT EXISTS(SELECT 1 FROM stump_handoffs WHERE id=?)`).bind(itemId, id)) : []),
  ])
  if (!written!.meta.changes) {
    const reserved = item ? await ctx.db.prepare(`${variantReservation} LIMIT 1`).bind(item.id, item.id).first<{ id: string }>()
      : sameTarget ? await ctx.db.prepare(`${existing} LIMIT 1`).bind(...targetValues).first<{ id: string }>() : null
    if (reserved) refuse('delivery_reserved', { item_id: item?.id ?? null, handoff_id: reserved.id })
    refuse('revision_conflict', { venue_id: venue.id, item_id: itemId })
  }
  if (newItem) ctx.emit('item.drafted', `stump://items/${itemId}`)
  ctx.emit('handoff.prepared', `stump://handoffs/${id}`, { person_id: person.id, venue_id: venue.id })
  return id
}
