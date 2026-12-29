import { answerReview } from './answer.ts'
import { commitEffect, guardedWrite } from '../actions/commit.ts'
// Creating and saving items: every write makes a revision, runs the draft
// check and stores its flags (the draft-check data contract). A near-duplicate
// is held until rewritten (STUMP-TRUTH-004); a save to an item that was ready,
// scheduled or paused returns it to draft, so a new revision needs a new
// approval and the old one never posts (STUMP-SURFACE-009, D-2).
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { heldForImport, TRANSITIONS, type ItemState } from '../items/state.ts'
import { BOUND_REVISION } from '../handoffs/model.ts'
import { newContent } from '../links/content.ts'
import { ITEM } from '../publish/items.ts'
import { threadPartsView } from '../publish/parts.ts'
import { readPerson } from '../people/store.ts'
import { variantReservation } from '../venues/limits.ts'
import { readVenue } from '../venues/model.ts'
import { routesFor } from '../venues/rules.ts'
import { checkDraft, loadBrand, type Brand, type CheckResult, type Draft } from './check.ts'
import { afterSave } from './after-save.ts'
import { changeRequests, draftEdits, draftHistory, editorialView, type ChangeRequest, type DraftEdits } from './editorial.ts'
import { changeWindow, repeats, takeDown } from './duplicates.ts'
import type { ImageSummary } from './media.ts'
import { itemRecord, localPost, parse, type ItemRecord, type Row } from './records.ts'
import { draftPlan, type PlanInput } from './plan.ts'
import { planChange, planFor } from './plan-store.ts'
import { reviewEvents, reviewEventViews } from './review-links.ts'
import { reviewedRevisions, toneRecord, toneStatus } from './tone.ts'

// Compare with the version saved on each draft, so an edit catches even a draft generated during a poll.
export const SOURCE_CHANGED = `i.state IN ('draft','held','ready','paused','scheduled','failed') AND EXISTS (
  SELECT 1 FROM json_each(i.sources) s JOIN stump_changelog_releases r ON r.id=i.sources->s.fullkey->>'$.release_id'
  WHERE r.version>CAST(i.sources->s.fullkey->>'$.version' AS INTEGER)
) AS source_changed`

export const NOT_EDITABLE: readonly ItemState[] = ['posting', 'posted', 'partly_posted', 'uncertain', 'cancelled']

export async function readItem(ctx: Pick<ActionContext, 'db' | 'person'>, id: unknown): Promise<Row> {
  const row = await ctx.db.prepare(ITEM).bind(String(id)).first<Row>()
  // A poster sees only their own items (STUMP-TEAM-001.2).
  if (!row || ctx.person.role === 'poster' && row.person_id !== ctx.person.id) refuse('not_found', { item_id: String(id) })
  return row
}

/** An item row as the draft check reads it, with new text when a save is being checked. */
export const draftOf = (row: Row, next?: { text: string | null; parts: string[] | null }): Draft => ({
  id: String(row.id), utm_content: row.utm_content as string | null, format: String(row.format), network: row.network as string | null, account_id: row.account_id as string | null, venue_id: row.venue_id as string | null,
  person_id: String(row.person_id), product_id: row.product_id as string | null, master_id: row.master_id as string | null,
  text: next ? next.text : row.text as string | null, parts: next ? next.parts : parse<string[] | null>(row.parts, null),
  reply_to: parse(row.reply_to, null), options: parse(row.options, {}), ai: parse(row.ai, null), agent: parse(row.agent, null), campaign: (row.campaign as string | null) ?? null,
  scheduled_at: (row.scheduled_at as number | null) ?? null,
})

/** The draft check of an item as it stands now. */
export async function checkRow(ctx: Pick<ActionContext, 'db' | 'now'>, row: Row) {
  return checkSaved(ctx, row, await reviewForRow(ctx, row))
}

export async function checkSaved(ctx: Pick<ActionContext, 'db' | 'now'>, row: Row, review: Awaited<ReturnType<typeof reviewForRow>>) {
  return checkDraft(ctx.db, await loadBrand(ctx.db), draftOf(row), await readPerson(ctx.db, String(row.person_id)), ctx.now(), review?.status === 'noncommercial' ? review.context : undefined)
}

export async function reviewForRow(ctx: Pick<ActionContext, 'db' | 'now'>, row: Row) {
  if (row.format !== 'reply' || !row.venue_id) return null
  const venue = await readVenue(ctx.db, String(row.venue_id))
  return venue && answerReview(ctx.db, venue, row, ctx.now())
}

/**
 * Runs the draft check on an item as it stands and stores its flags and the claims it used
 * (the draft-check data contract). Anything that changes what the check reads without a new
 * revision, such as attaching media or setting its alt text, calls this.
 */
export async function storeCheck(ctx: Pick<ActionContext, 'db' | 'now'>, row: Row, check?: CheckResult) {
  const result = check ?? await checkRow(ctx, row)
  await ctx.db.prepare('UPDATE stump_items SET flags=?,claims_used=? WHERE id=? AND revision=?').bind(JSON.stringify(result.flags), JSON.stringify(result.claims_used), row.id, row.revision).run()
  return result
}

/** Contributors write their own items; editors and above write anyone's. */
export function canWriteItem(ctx: Pick<ActionContext, 'person'>, personId: unknown) {
  return ['owner', 'admin', 'editor'].includes(ctx.person.role) || ctx.person.role === 'contributor' && personId === ctx.person.id
}

// Reading a post alone does not grant access to its private return reasons.
export function canReadLinkedReturns(ctx: Pick<ActionContext, 'person'>, row: Row) {
  return row.state === 'draft' && !!row.account_id && canWriteItem(ctx, row.person_id)
}

/** Lists give the writer a count, never a reason or the stored notes. */
export function draftRecord(ctx: Pick<ActionContext, 'person'>, row: Row): ItemRecord {
  const item = itemRecord(row)
  return row.return_count && canReadLinkedReturns(ctx, row)
    ? { ...item, draft_summary: { change_requests: Number(row.return_count) } } : item
}

export function mayWrite(ctx: Pick<ActionContext, 'person'>, personId: unknown) {
  if (!canWriteItem(ctx, personId)) refuse('forbidden', { role: ctx.person.role, person_id: String(personId) })
}

/** The state an item moves to after a check: held while it nearly repeats something or its venue's rules hold it, back to draft once rewritten. */
function nextState(current: ItemState, check: CheckResult, saved: boolean): ItemState {
  if (check.duplicates.length || check.venue_hold) return 'held'
  if (current === 'held') return 'draft'
  return saved && ['ready', 'scheduled', 'paused', 'failed'].includes(current) ? 'draft' : current
}
/** The hold a check puts on an item, naming what holds it: the near-duplicate match, or the venue rule with its source (D-3). */
export function holdOf(check: CheckResult, ownerId: string) {
  const repeat = check.flags.find(flag => flag.code === 'near_duplicate')
  if (repeat) return JSON.stringify({ owner_id: ownerId, reason: 'near_duplicate', detail: `Nearly repeats ${repeats(check.duplicates, repeat.window_days)}. Rewrite it to clear the hold.${check.duplicates.every(match => !match.posted_at) ? ' Or discard the other one and save this one again.' : ''}${takeDown(check.duplicates, 'save this one again')}${changeWindow(check.duplicates, 'save the draft again')}`,
    window_days: repeat.window_days, change_window: repeat.change_window, matches: check.duplicates, next_attempt_at: null })
  const venue = check.venue_hold
  return venue ? JSON.stringify({ owner_id: ownerId, reason: venue.rule, rule: venue.rule, detail: venue.reason, source_url: venue.source_url, venue_id: venue.venue_id, next_attempt_at: null }) : null
}
/** Why an item moved to held, for its history. */
export const heldBecause = (check: CheckResult) => check.duplicates.length ? 'near_duplicate' : check.venue_hold ? `${check.venue_hold.rule}: ${check.venue_hold.reason}` : 'held'

export interface NewItem extends Draft {
  id: string; sources?: unknown[]; ai?: unknown; recipient?: unknown; subject?: string | null; campaign?: string | null; differs_from_master?: 0 | 1
  draft_plan?: PlanInput
}

/** Statements that insert one new item at revision 1 with its check, and the check itself. */
export async function prepareInsert(ctx: ActionContext, brand: Brand, item: NewItem) {
  const person = await readPerson(ctx.db, item.person_id), now = ctx.now()
  const agent = ctx.agent ? JSON.stringify({ id: ctx.agent.id, name: ctx.agent.name }) : null
  const utm_content = newContent()
  const venue = item.venue_id ? await readVenue(ctx.db, item.venue_id) : null
  const planning = item.draft_plan ? await planFor(ctx.db, brand, item, venue, 1, now, item.draft_plan) : null
  const options = planning?.options ?? item.options ?? {}
  const check = await checkDraft(ctx.db, brand, { ...item, agent, utm_content, options }, person, now)
  if (planning) planning.plan.checked.passed = !check.venue_hold
  const state = nextState('draft', check, false)
  // An item at a venue carries the routes its rules allow from its first revision (STUMP-VENUE-002.1, .4).
  const routes = venue ? routesFor(venue).routes : []
  // Only a sheet row needs a conditional insert. Its revision and history depend
  // on the preceding statement, so a stale or repeated row leaves no trace.
  const values = (fields: string, guard = 'changes()=1') => planning ? `SELECT ${fields} WHERE ${guard}` : `VALUES(${fields})`
  return {
    check, state, plan: planning?.plan,
    statements: [
      ctx.db.prepare(`INSERT INTO stump_items(id,utm_content,format,network,account_id,venue_id,person_id,product_id,master_id,state,revision,text,parts,flags,claims_used,sources,ai,
        hold,recipient,subject,reply_to,differs_from_master,campaign,options,agent,routes,created_by,created_at,updated_at)
        ${values('?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?', planning?.guard)}`)
        .bind(item.id, utm_content, item.format, item.network, item.account_id, item.venue_id, item.person_id, item.product_id, item.master_id, state, item.parts?.length ? null : item.text,
          item.parts?.length ? JSON.stringify(item.parts) : null, JSON.stringify(check.flags), JSON.stringify(check.claims_used), JSON.stringify(item.sources ?? []),
          item.ai ? JSON.stringify(item.ai) : null, holdOf(check, item.person_id), item.recipient ? JSON.stringify(item.recipient) : null, item.subject ?? null,
          item.reply_to ? JSON.stringify(item.reply_to) : null, item.differs_from_master ?? 0, item.campaign ?? null, JSON.stringify(options), agent, JSON.stringify(routes), ctx.person.id, now, now, ...(planning?.values ?? [])),
      ctx.db.prepare(`INSERT INTO stump_item_revisions(item_id,revision,text,parts,saved_by,agent_id,at) ${values('?,1,?,?,?,?,?')}`)
        .bind(item.id, item.parts?.length ? null : item.text, item.parts?.length ? JSON.stringify(item.parts) : null, ctx.person.id, ctx.agent?.id ?? null, now),
      ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) ${values('?,?,NULL,?,?,?,?,?')}`)
        .bind(crypto.randomUUID(), item.id, state, ctx.person.id, ctx.agent?.id ?? null, planning ? planChange(planning.plan) : state === 'held' ? heldBecause(check) : 'drafted', now),
    ],
  }
}

/** Inserts items and their dependent records in one batch. */
export async function insertItems(ctx: ActionContext, items: NewItem[], before: D1PreparedStatement[] = [], after: D1PreparedStatement[] = []) {
  const brand = await loadBrand(ctx.db), statements: D1PreparedStatement[] = [...before], checks: CheckResult[] = []
  const planned: number[] = []
  for (const item of items) {
    const prepared = await prepareInsert(ctx, brand, item)
    if (prepared.plan) {
      if (prepared.check.flags.some(flag => flag.blocking)) refuse('checks_failed', { flags: prepared.check.flags })
      planned.push(statements.length)
    }
    statements.push(...prepared.statements)
    checks.push(prepared.check)
  }
  const written = await commitEffect(ctx, [...statements, ...after])
  if (planned.some(index => !written[index]!.meta.changes))
    refuse('revision_conflict', { reason: 'This row was already saved or its product or venue changed. Preview the sheet again.' })
  for (const item of items) ctx.emit('item.drafted', `stump://items/${item.id}`)
  return checks
}

/** What a save writes: the text, and, when the item is aimed again, its venue, product and the routes the venue allows. */
export interface SaveNext {
  text: string | null; parts: string[] | null; differs_from_master?: 0 | 1
  edits?: DraftEdits
  draft_plan?: PlanInput
  aim?: { venue_id: string | null; product_id: string | null; routes: string[]; thread?: { url: string; venueRevision: number } }
}

/**
 * Statements that save new text as the next revision of a row, guarded by the
 * revision read, with the check stored and the state it moves to recorded.
 */
export async function prepareSave(ctx: ActionContext, brand: Brand, row: Row, next: SaveNext, reason: string,
  handoff?: { id: string; revision: number; state: string }) {
  const current = row.state as ItemState
  if (NOT_EDITABLE.includes(current)) refuse('not_editable', { item_id: row.id, state: current })
  // A new venue or product is checked as the item will stand: the venue's rules and the product's claims apply to it.
  const aimed = next.aim ? { ...row, venue_id: next.aim.venue_id, product_id: next.aim.product_id } : row
  const routes = next.aim ? JSON.stringify(next.aim.routes) : row.routes ?? '[]'
  const draft: Draft = draftOf(aimed, next)
  // Targeting a thread is an explicit edit. A later move to another venue
  // cannot take this venue's thread along as evidence for the new one.
  const thread = next.aim?.thread
  const changeThread = !!thread || (next.aim !== undefined && next.aim.venue_id !== row.venue_id && localPost(row) && typeof draft.options?.thread_url === 'string')
  if (changeThread) draft.options = { ...draft.options, thread_url: thread?.url }
  const person = await readPerson(ctx.db, draft.person_id), now = ctx.now()
  const revision = Number(row.revision) + 1, before = draftPlan(draft.options)
  if (next.draft_plan && (current !== 'draft' || next.draft_plan.choose_for && (draft.text !== row.text || next.aim)))
    refuse('invalid_arguments', { field: 'draft_plan', reason: 'Save the draft before choosing a turn.' })
  const planning = current === 'draft' && (before || next.draft_plan)
    ? await planFor(ctx.db, brand, draft, await readVenue(ctx.db, draft.venue_id), revision, now, next.draft_plan) : null
  if (planning) draft.options = planning.options
  const check = await checkDraft(ctx.db, brand, draft, person, now)
  if (planning && !planning.unassigned) planning.plan.checked.passed = !check.venue_hold
  if (planning?.plan.chosen_for && check.flags.some(flag => flag.blocking)) refuse('checks_failed', { flags: check.flags })
  // Keep a queued import's hold through a rewrite. Clearance only covers the earlier revision.
  const importing = current === 'paused' && heldForImport(row)
  const importHold = importing ? JSON.parse(String(row.hold)) : null
  if (importHold) delete importHold.clearance
  const state = importing || planning ? current : nextState(current, check, true)
  if (state !== current && !TRANSITIONS[current].includes(state)) refuse('not_editable', { item_id: row.id, state: current })
  const text = next.parts?.length ? null : next.text, parts = next.parts?.length ? JSON.stringify(next.parts) : null
  const unscheduled = state !== current && ['scheduled', 'paused'].includes(current)
  // A comment can arrive without advancing the draft revision. Never replace
  // one that landed while the copy or the plan was being checked.
  const options = next.edits ? { ...draft.options, draft_edits: next.edits } : planning?.options ?? (changeThread ? draft.options : undefined)
  const target = thread ? {
    guard: `hold IS ? AND EXISTS(SELECT 1 FROM stump_venues WHERE id=? AND revision=?) AND NOT EXISTS(${variantReservation})`,
    values: [row.hold, row.venue_id, thread.venueRevision, row.id, row.id],
  } : planning
  const sameJob = handoff ? ' AND EXISTS (SELECT 1 FROM stump_handoffs WHERE id=? AND item_id=stump_items.id AND state=? AND revision=?)' : ''
  const statements = [
    guardedWrite(ctx, `UPDATE stump_items SET text=?,parts=?,flags=?,claims_used=?,state=?,revision=?,hold=?,differs_from_master=?,venue_id=?,product_id=?,routes=?,
      scheduled_at=CASE WHEN ? THEN NULL ELSE scheduled_at END,approved_by=NULL,updated_at=?${options ? ',options=?' : ''}
      WHERE id=? AND revision=? AND state=? AND account_id IS ?${options ? ' AND options=?' : ''}${target?.guard ? ' AND ' + target.guard : ''}${sameJob}`,
      text, parts, JSON.stringify(check.flags), JSON.stringify(check.claims_used), state, revision, importing ? JSON.stringify(importHold) : planning ? null : holdOf(check, draft.person_id),
        next.differs_from_master ?? Number(row.differs_from_master ?? 0), draft.venue_id, draft.product_id, routes, unscheduled ? 1 : 0, now,
        ...(options ? [JSON.stringify(options)] : []), row.id, row.revision, current, row.account_id ?? null, ...(options ? [row.options] : []), ...(target?.values ?? []),
        ...(handoff ? [handoff.id, handoff.state, handoff.revision] : [])),
    ctx.db.prepare('INSERT INTO stump_item_revisions(item_id,revision,text,parts,saved_by,agent_id,at) SELECT ?,?,?,?,?,?,? WHERE changes()=1')
      .bind(row.id, revision, text, parts, ctx.person.id, ctx.agent?.id ?? null, now),
    ...(planning ? [ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`).bind(crypto.randomUUID(), row.id, current, state, ctx.person.id, ctx.agent?.id ?? null, planChange(planning.plan, before, planning.unassigned), now)]
    : state !== current ? [ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), row.id, current, state, ctx.person.id, ctx.agent?.id ?? null, state === 'held' ? heldBecause(check) : reason, now)] : []),
  ]
  return { statements, check, state, revision, after_save: afterSave(row, state, now) }
}

/** Saves one item and answers its record, or revision_conflict when it changed since it was read. */
export async function saveItem(ctx: ActionContext, row: Row, next: SaveNext, reason: string) {
  const brand = await loadBrand(ctx.db)
  const saved = await prepareSave(ctx, brand, row, next, reason)
  const [update] = await ctx.db.batch(saved.statements)
  if (!update!.meta.changes) {
    const now = await ctx.db.prepare('SELECT revision FROM stump_items WHERE id=?').bind(row.id).first<{ revision: number }>()
    refuse('revision_conflict', { current_revision: now?.revision ?? null })
  }
  ctx.emit('item.saved', `stump://items/${String(row.id)}`, { revision: saved.revision })
  return { item: await itemView(ctx, String(row.id)), check: saved.check, after_save: saved.after_save }
}

/** Annotating saved words leaves the revision, checks and any draft turn alone. */
export async function saveComment(ctx: ActionContext, row: Row, notes: DraftEdits) {
  const updated = await ctx.db.prepare(`UPDATE stump_items SET options=json_set(options,'$.draft_edits',json(?)),updated_at=?
    WHERE id=? AND state='draft' AND account_id IS NULL AND master_id IS NULL AND revision=? AND options=?`)
    .bind(JSON.stringify(notes), ctx.now(), row.id, row.revision, row.options).run()
  if (!updated.meta.changes) refuse('revision_conflict', { reason: 'The draft or its comments changed. Open it again before commenting.' })
  return itemView(ctx, String(row.id))
}

/** Show the reservation beside its draft, even beyond the first page of
 * venue items. A draft-only grant cannot discover the hand-off this way. */
export function handoffForDraft(ctx: Pick<ActionContext, 'scopes'>) {
  if (ctx.scopes && !ctx.scopes.includes('stump:handoffs')) return 'NULL AS handoff'
  return `(SELECT json_object('id',h.id,'state',h.state,
    'prepared_revision',json_extract(p.detail,'$.item_revision'),
    'item_revision',${BOUND_REVISION})
    FROM stump_handoffs h LEFT JOIN stump_handoff_history p ON p.handoff_id=h.id AND p.action='prepared'
    WHERE h.item_id=i.id AND h.person_id=i.person_id AND h.state IN ('open','join_first','held','posted')
    ORDER BY h.created_at DESC,h.id DESC LIMIT 1) AS handoff`
}

/** An item with its history and media, as get answers it. */
export async function itemView(ctx: Pick<ActionContext, 'db' | 'person' | 'scopes'>, id: string, { includeReservation = false } = {}) {
  const { db } = ctx
  // A facts-only brief can reserve this item even when there is no visible hand-off.
  const reservation = includeReservation ? `,EXISTS(${variantReservation.replaceAll('?', 'i.id')}) AS delivery_reserved` : ''
  const [items, history, media, revisions, reviews] = await db.batch([
    db.prepare(`SELECT i.*,${SOURCE_CHANGED},${handoffForDraft(ctx)},${toneStatus('i')} AS tone_status${reservation}
      FROM stump_items i WHERE i.id=?`).bind(id),
    draftHistory(db, id),
    db.prepare('SELECT id,name,type,size,alt,sha256 FROM stump_media WHERE item_id=? ORDER BY created_at,id').bind(id),
    reviewedRevisions(db, id),
    reviewEvents(db, id),
  ])
  const row = (items!.results as Row[])[0]
  if (!row) refuse('not_found', { item_id: id })
  const notes = draftEdits(row)
  const events = history!.results as Row[]
  // A submit and return can share the same timestamp. Keep their
  // recorded order in both the draft timeline and the general history.
  const linked = canReadLinkedReturns(ctx, row)
  const showReturns = linked || (notes && row.state === 'draft')
  if (showReturns) events.sort((a, b) => Number(a.sequence) - Number(b.sequence))
  const requests = showReturns ? changeRequests(row, events) : []
  const byRevision = new Map<number, ChangeRequest[]>()
  if (linked) for (const request of requests) {
    const group = byRevision.get(request.revision) ?? []
    group.push(request)
    byRevision.set(request.revision, group)
  }
  const edits = new Map(notes?.edits.map(edit => [edit.revision, edit]))
  const tone = (revisions!.results as Row[]).filter(entry => entry.id).map(toneRecord)
  return {
    ...draftRecord(ctx, { ...row, return_count: requests.length }),
    ...(includeReservation ? { delivery_reserved: row.delivery_reserved === 1 } : {}),
    ...(tone.length ? { tone_reviews: tone } : {}),
    ...(notes ? { editorial: editorialView(notes, Number(row.revision), row.state === 'draft', requests) } : {}),
    ...(row.network === 'bluesky' && row.format === 'thread' && typeof row.account_id === 'string'
      ? { posted_parts: await threadPartsView(db, id, row.account_id) } : {}),
    history: [
      ...events.map(entry => ({ from: entry.from_state, to: entry.to_state, person_id: entry.person_id, agent_id: entry.agent_id, reason: entry.reason, at: new Date(Number(entry.at)).toISOString() })),
      ...reviewEventViews(reviews!.results as Parameters<typeof reviewEventViews>[0]),
    ].sort((left, right) => left.at.localeCompare(right.at)),
    media: media!.results as ImageSummary[],
    revisions: (revisions!.results as Row[]).map(entry => ({ ...edits.get(Number(entry.revision)), revision: Number(entry.revision),
      ...(linked ? { change_requests: byRevision.get(Number(entry.revision)) ?? [] } : {}),
      saved_by: entry.saved_by, agent_id: entry.agent_id, at: new Date(Number(entry.at)).toISOString() })),
  }
}

/** One revision's text and parts. */
export async function readRevision(db: D1Database, itemId: string, revision: number) {
  const row = await db.prepare('SELECT text,parts FROM stump_item_revisions WHERE item_id=? AND revision=?').bind(itemId, revision).first<Row>()
  if (!row) refuse('not_found', { item_id: itemId, revision })
  return { text: (row.text as string | null) ?? null, parts: parse<string[] | null>(row.parts, null) }
}
