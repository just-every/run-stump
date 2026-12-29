import { decideAnswer, inspectAnswer, prepareDecision } from '../drafting/decide-answer.ts'
import { answerStatus } from '../drafting/answer.ts'
import { commitEffect } from '../actions/commit.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { claimStaleness, isCurrentRecord } from '../lib/claims/index.ts'
import { countText, type Network } from '../lib/text/index.ts'
import { CONTRIBUTORS, EDITORS, EVERYONE } from '../people/roles.ts'
import { promotionThread } from '../drafting/local-post.ts'
import { planFields, type PlanInput } from '../drafting/plan.ts'
import { sheetRowTaken } from '../drafting/plan-store.ts'
import { checkView, COUNTED, counted, loadBrand } from '../drafting/check.ts'
import type { AfterSave } from '../drafting/after-save.ts'
import { WINDOW_DAYS } from '../drafting/duplicates.ts'
import { wordDiff } from '../drafting/diff.ts'
import { atRevision, changeRequests, draftEdits, draftHistory, editDraft, editorialFields, editorialView, restoredEdits, RETURN_COUNT, type EditorialInput } from '../drafting/editorial.ts'
import { canReadLinkedReturns, canWriteItem, checkRow, checkSaved, draftRecord, handoffForDraft, reviewForRow, heldBecause, holdOf, itemView, mayWrite, prepareInsert, prepareSave, readItem, readRevision, saveComment, saveItem, SOURCE_CHANGED, storeCheck } from '../drafting/items.ts'
import { heldForImport } from '../items/state.ts'
import { shownHold } from '../imports/old-queue.ts'
import { previewParts } from '../drafting/preview-parts.ts'
import { DRAFT_TEXT_LIMIT } from '../drafting/text-limit.ts'
import type { ImageSummary } from '../drafting/media.ts'
import { claimRecord, itemRecord, itemText, libClaim, masterRecord, parse, today, type Row } from '../drafting/records.ts'
import { createReviewLink, listReviewLinks, revokeReviewLink } from '../drafting/review-links.ts'
import { changeToneReview, requireToneRelease, TONE_CLEAR, toneStatus } from '../drafting/tone.ts'
import { createItem, createMaster, draftFromSource, draftingClasses, screen } from '../drafting/write.ts'
import { shownHandle } from '../accounts/handle.ts'
import { readAccount } from '../accounts/store.ts'
import { queueGuard } from '../publish/dispatch.ts'
import { threadPartsView } from '../publish/parts.ts'
import { mayPublishTo } from '../publish/schedule.ts'
import { linkResults } from '../links/results.ts'
import { previewCard, previewText } from '../publish/outgoing.ts'
import type { DueItem } from '../publish/types.ts'
import { rulesOf, venueOrRefuse } from '../venues/model.ts'
import { decideReview, reviewStatus, submitReview } from '../signoff/store.ts'
import { routesFor } from '../venues/rules.ts'
import { isRuleWarning } from '../venues/review-warnings.ts'

// Drafting posts, threads, replies, pitches and master posts, with revisions,
// the draft check and previews (STUMP-DRAFT-001 to -010, STUMP-BRAND-004,
// STUMP-TRUTH-002 to -004, STUMP-PITCH-001).
const id = { type: 'string', minLength: 1, maxLength: 64 }
const body = { type: 'string', minLength: 1, maxLength: DRAFT_TEXT_LIMIT }
const parts = { type: 'array', minItems: 1, maxItems: 25, items: body }
const url = { type: 'string', minLength: 1, maxLength: 2048 }
const network = { type: 'string', minLength: 1, maxLength: 32 }
const revisionNumber = { type: 'integer', minimum: 1 }
const reviewTarget = { item_id: id, account_id: id }
const reviewFields = { ...reviewTarget, revision: revisionNumber }
const decisionFields = { ...reviewFields, review_id: id, step: revisionNumber }
const decisionRequired = ['item_id', 'revision', 'review_id', 'step']
/** Whoever lets an agent answer a review reads the post it answers for, never an id. A comment stays with the words, which a closed request no longer keeps. */
const decisionSummary = (verb: string) => async (args: Args, ctx: ActionContext) => {
  const row = await readItem(ctx, args.item_id), accountId = args.account_id ?? row.account_id
  const account = accountId ? await readAccount(ctx.db, String(accountId)) : null
  const { results: pictures } = await ctx.db.prepare('SELECT alt FROM stump_media WHERE item_id=? ORDER BY created_at,rowid').bind(row.id).all<{ alt: string | null }>()
  return { target: { id: String(row.id), name: verb },
    text: [itemText(row), ...pictures.map(({ alt }) => alt ? `Image: ${alt}` : 'Image without a description'), ...(args.comment ? [`Comment: ${args.comment}`] : [])].filter(Boolean).join('\n\n'),
    items: [...(account ? [`On ${account.network} ${shownHandle(account)}`] : []), `Revision ${args.revision}, step ${args.step}`] }
}
/** What an item says, cut to name it, and saying so where it is cut. */
const named = (row: Parameters<typeof itemText>[0]) => { const words = itemText(row); return words.length > 80 ? `${words.slice(0, 80)}…` : words }
const ids = (max: number) => ({ type: 'array', minItems: 1, maxItems: max, items: id })

const writeFields = {
  format: { enum: ['post', 'thread', 'reply', 'pitch'] }, person_id: id, product_id: id, account_id: id, venue_id: id, network,
  text: body, parts, reply_to: { type: 'object', required: ['url'], additionalProperties: false, properties: { url } },
  recipient: { type: 'object', required: ['contact_id'], additionalProperties: false, properties: { contact_id: id } },
  subject: { type: 'string', minLength: 1, maxLength: 200 }, campaign: { type: 'string', minLength: 1, maxLength: 120 }, voice_id: id,
  generate: { type: 'boolean' }, source_url: url, release_id: id, prompt: { type: 'string', minLength: 1, maxLength: 4000 },
  poll: { type: 'object', required: ['options'], properties: { options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 25 } }, duration_minutes: { type: 'integer', minimum: 5, maximum: 10080 } } },
  content_warning: { type: 'string', minLength: 1, maxLength: 500 }, visibility: { enum: ['public', 'unlisted', 'private'] }, recommends: { type: 'boolean' },
}
const targetSchema = { type: 'object', additionalProperties: false, properties: { format: writeFields.format, person_id: id, product_id: id, account_id: id, venue_id: id, network, voice_id: id } }

/** Results as JSON carries them: the MCP door accepts only plain JSON values, so absent fields are dropped, not undefined. */
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const standard = (measure = 1) => [{ class: 'standard' as const, facts: { measure } }]
const itemTarget = (args: Args) => ({ kind: 'item', id: String(args.item_id) })

async function cancellationAccount(ctx: ActionContext, row: Row) {
  if (!EDITORS.includes(ctx.person.role)) refuse('forbidden', { item_id: row.id })
  const account = await readAccount(ctx.db, String(row.account_id))
  if (!account) refuse('not_found', { account_id: row.account_id })
  mayPublishTo(ctx, account, { id: String(row.id), person_id: String(row.person_id) })
  return account
}

// Posting advances the prefix without advancing the draft revision. Bind a
// cancellation to the last verified record so a delayed call cannot stop a
// different remainder, even if a resume leaves the item partly posted again.
async function remainder(ctx: ActionContext, row: Row, args: Args) {
  if (row.state !== 'partly_posted' || row.format !== 'thread' || row.network !== 'bluesky') return null
  const account = await cancellationAccount(ctx, row)
  const posted = await threadPartsView(ctx.db, String(row.id), account.id)
  const parts = parse<string[]>(row.parts, [])
  const last = posted.at(-1)
  if (!last || posted.length >= parts.length || posted.some((part, index) => part.part !== index || !part.cid
    || !part.network_id.startsWith(`at://${account.network_user_id}/app.bsky.feed.post/`))) refuse('not_resumable', { item_id: row.id })
  if (ctx.agent && !args.after_post) refuse('invalid_arguments', { field: 'after_post', reason: 'Supply the last verified posted_parts network_id.' })
  if (args.after_post !== undefined && args.after_post !== last.network_id) refuse('revision_conflict', { item_id: row.id, current_revision: row.revision })
  return { account, posted, last, unsent: parts.slice(posted.length) }
}

/** Why an item in this state cannot be discarded as it stands, and the call that comes first. */
function discardStep(state: string): { reason?: string; next?: string } {
  if (state === 'scheduled' || state === 'paused') return { reason: 'It is on the schedule.',
    next: 'Save it with stump.drafts.revise (action save, with its current text), which takes it off the schedule and back to draft. Then discard it.' }
  if (state === 'failed') return { reason: 'It did not go out.', next: 'Save it with stump.drafts.revise (action save, with its current text), which returns it to draft. Then discard it.' }
  if (state === 'uncertain') return { reason: 'It may be out already.', next: 'Settle it first with stump.items.schedule, action resolve.' }
  if (state === 'posted') return { reason: 'It is out.', next: 'It stays on the ledger. To take the post down, use stump.ledger.correct, action mark_removed.' }
  return {}
}

async function itemRevision(args: Args, ctx: ActionContext) { return Number((await readItem(ctx, args.item_id)).revision) }
const toneTarget = { item_id: id, revision: revisionNumber, review_id: id }
async function toneReview(args: Args, ctx: ActionContext) {
  const row = await readItem(ctx, args.item_id)
  mayWrite(ctx, row.person_id)
  await changeToneReview(ctx, row, args)
  return itemView(ctx, String(row.id))
}
async function master(ctx: ActionContext, masterId: unknown) {
  const row = await ctx.db.prepare('SELECT * FROM stump_masters WHERE id=?').bind(String(masterId)).first<Row>()
  if (!row) refuse('not_found', { master_id: String(masterId) })
  return masterRecord(row)
}
/** A master's variants; a poster sees only their own (STUMP-TEAM-001.2), as readItem shows them only their own items. */
async function variants(ctx: ActionContext, masterId: string) {
  const own = ctx.person.role === 'poster' ? ' AND i.person_id=?' : ''
  const rows = await ctx.db.prepare(`SELECT i.*,${SOURCE_CHANGED},a.handle,a.display_name AS account_name FROM stump_items i LEFT JOIN stump_accounts a ON a.id=i.account_id
    WHERE i.master_id=?${own} ORDER BY i.created_at,i.id`).bind(masterId, ...(own ? [ctx.person.id] : [])).all<Row>()
  return rows.results
}
/**
 * A master post and the variants the person may see. A poster sees a master
 * only when it speaks for them or holds a variant of theirs, with its accounts
 * cut to those variants' accounts; any other master reads as not found.
 */
async function visibleMaster(ctx: ActionContext, masterId: unknown) {
  const record = await master(ctx, masterId), rows = await variants(ctx, record.id)
  if (ctx.person.role !== 'poster') return { record, rows }
  if (record.person_id !== ctx.person.id && !rows.length) refuse('not_found', { master_id: record.id })
  const accounts = new Set(rows.map(row => row.account_id as string | null))
  return { record: { ...record, account_ids: record.account_ids.filter(id => accounts.has(id)) }, rows }
}
/** A held refusal's fields: the rule, its source and the venue where a venue rule holds the item, and the hold itself. */
const heldFields = (itemId: unknown, hold: Record<string, unknown> | null) => ({
  item_id: itemId, rule: hold?.rule ?? hold?.reason ?? null, ...(hold?.rule === 'self_promotion' && hold.detail ? { reason: hold.detail } : {}),
  ...(hold?.source_url !== undefined ? { source_url: hold.source_url } : {}), ...(hold?.venue_id ? { venue_id: hold.venue_id } : {}), hold,
})
/** What the save did besides the words, in its answer only when it did something. */
const told = (after_save: AfterSave | null) => after_save ? { after_save } : {}
const nextText = (args: Args) => {
  if (Array.isArray(args.parts)) return { text: null, parts: args.parts as string[] }
  if (typeof args.text === 'string') return { text: args.text, parts: null }
  return refuse('invalid_arguments', { field: 'text', reason: 'Give the text or the parts.' })
}

export const draftTools: StumpTool[] = [{
  name: 'stump.drafts.write', title: 'Draft posts, threads, replies and pitches',
  description: 'Draft a post, thread, reply or pitch for a person on the team, by hand or through the company\'s AI provider in that person\'s voice; draft from a source such as a changelog entry for several accounts and venues; or open one master post as a variant per account. Use each returned utm_content as content for link previews.',
  scope: 'stump:drafts', untrusted: true, classes: ['standard', 'external'], clauses: ['STUMP-DRAFT-010', 'STUMP-DRAFT-001', 'STUMP-DRAFT-002', 'STUMP-DRAFT-003', 'STUMP-DRAFT-006', 'STUMP-DRAFT-011', 'STUMP-DRAFT-007', 'STUMP-BRAND-002'],
  actions: {
    create: {
      // The person defaults to the one drafting (an agent's own person); a personal account's draft speaks for its owner.
      roles: CONTRIBUTORS, properties: { ...writeFields, draft_plan: planFields,
        hold_for_tone: { type: 'boolean', description: 'Save a standalone venue post on hold for an independent tone review and explicit editor release in Compose.' } }, required: ['format'],
      async classify(args, ctx) { await screen(ctx, args, 'create'); return draftingClasses(ctx, args.generate === true ? 1 : 0, 1) },
      summary: args => ({ target: { name: `Draft a ${String(args.format)}${args.generate === true ? ' through the AI provider' : ''}${args.hold_for_tone ? ' and hold for tone review' : ''}` } }),
      async run(args, ctx) {
        await screen(ctx, args, 'create')
        const made = await createItem(ctx, args)
        return { ...await itemView(ctx, made.id), check: checkView(made.check) }
      },
    },
    from_source: {
      // The call's person, product and voice apply to every target that does not name its own.
      roles: CONTRIBUTORS, properties: { source_url: url, release_id: id, targets: { type: 'array', minItems: 1, maxItems: 10, items: targetSchema }, person_id: id, product_id: id, voice_id: id, prompt: writeFields.prompt, campaign: writeFields.campaign },
      required: ['targets'],
      async classify(args, ctx) { await screen(ctx, args, 'from_source'); return draftingClasses(ctx, (args.targets as unknown[]).length, (args.targets as unknown[]).length) },
      summary: args => ({ target: { name: `Draft ${(args.targets as unknown[]).length} items from ${args.release_id ? 'a changelog release' : String(args.source_url)}` } }),
      async run(args, ctx) {
        await screen(ctx, args, 'from_source')
        const made = await draftFromSource(ctx, args)
        const items = await Promise.all(made.ids.map(itemId => itemView(ctx, itemId)))
        return { items, total: items.length, source: made.source }
      },
    },
    master: {
      // `venues` aims an account's variant at a venue (the instance, community or channel it posts in), so its rules apply and the ledger files it there.
      roles: CONTRIBUTORS, properties: { text: writeFields.text, account_ids: ids(12), person_id: id, product_id: id, campaign: writeFields.campaign, generate: writeFields.generate, source_url: url, release_id: id, prompt: writeFields.prompt, voice_id: id,
        venues: { type: 'array', maxItems: 12, items: { type: 'object', required: ['account_id', 'venue_id'], additionalProperties: false, properties: { account_id: id, venue_id: id } } } },
      required: ['account_ids'],
      async classify(args, ctx) { await screen(ctx, { ...args, person_id: args.person_id ?? ctx.person.id }, 'master'); return draftingClasses(ctx, args.generate === true ? 1 : 0, (args.account_ids as unknown[]).length) },
      summary: args => ({ target: { name: `Open a post for ${(args.account_ids as unknown[]).length} accounts` } }),
      async run(args, ctx) {
        await screen(ctx, { ...args, person_id: args.person_id ?? ctx.person.id }, 'master')
        const made = await createMaster(ctx, args)
        const items = await Promise.all(made.ids.map(itemId => itemView(ctx, itemId)))
        return { master: await master(ctx, made.master_id), variants: items }
      },
    },
  },
}, {
  name: 'stump.drafts.revise', title: 'Revise drafts',
  description: 'Read and list items, save a new revision, aim a draft at another venue or product, compare two revisions, restore an earlier one as a new revision, submit a revision for sign-off, sign it off or request changes, mark an item ready, discard a draft or cancel only the unsent remainder of a reconciled Bluesky thread, and change a master post. On a standalone draft post without an account, get shows editorial options. Use request_tone_review with item_id and revision to hold it for independent review and explicit release in Compose. Read tone_status and tone_reviews before preparing a hand-off. Use save with editorial to add or choose an alternate, record talking points or leave a comment on the current revision. Only a comment leaves the revision unchanged. Saving a scheduled or ready item takes it back to draft until you schedule it again. See after_save for the time it had and the next step.',
  scope: 'stump:drafts', untrusted: true, classes: ['standard', 'live'], clauses: ['STUMP-DRAFT-003', 'STUMP-DRAFT-007', 'STUMP-TEAM-002'],
  actions: {
    get: {
      roles: EVERYONE, read: true, properties: { item_id: id }, required: ['item_id'],
      classify: () => standard(),
      target: itemTarget,
      async run(args, ctx) {
        await readItem(ctx, args.item_id)
        return itemView(ctx, String(args.item_id), { includeReservation: true })
      },
    },
    list: {
      roles: EVERYONE, read: true, properties: { offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, venue_id: id, product_id: id, master_id: id, q: { type: 'string', minLength: 1, maxLength: 200 }, state: { type: 'string', minLength: 1, maxLength: 32 } },
      classify: () => standard(0),
      async run(args, ctx) {
        const filters: string[] = [], values: unknown[] = []
        for (const field of ['venue_id', 'product_id', 'master_id', 'state'] as const) if (typeof args[field] === 'string') { filters.push(`${field}=?`); values.push(args[field]) }
        // instr, not LIKE: D1 refuses a LIKE pattern over 50 bytes, and a search may be up to 200 characters.
        if (typeof args.q === 'string') { const has = (column: string) => `instr(lower(COALESCE(${column},'')),lower(?))>0`; filters.push(`(${has('text')} OR ${has('parts')} OR ${has('subject')})`); values.push(args.q, args.q, args.q) }
        if (ctx.person.role === 'poster') { filters.push('person_id=?'); values.push(ctx.person.id) }
        const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : ''
        const [rows, total] = await ctx.db.batch([ctx.db.prepare(`SELECT i.*,${SOURCE_CHANGED},${RETURN_COUNT},${handoffForDraft(ctx)},${toneStatus('i')} AS tone_status, (SELECT CASE
          WHEN review.comment IS NOT NULL THEN 'returned'
          WHEN review.next_step>json_array_length(path.steps) THEN 'approved' ELSE 'pending' END
          FROM stump_item_signoff review JOIN stump_signoff_paths path ON path.account_id=review.account_id AND path.id=review.path_id
          WHERE review.item_id=i.id AND review.revision=i.revision) AS signoff_state
          FROM stump_items i${where} ORDER BY updated_at DESC,id LIMIT 200 OFFSET ?`).bind(...values, args.offset ?? 0), ctx.db.prepare(`SELECT COUNT(*) AS n FROM stump_items${where}`).bind(...values)])
        return { items: (rows!.results as Row[]).map(row => draftRecord(ctx, row)), total: Number((total!.results as Row[])[0]?.n ?? 0) }
      },
    },
    save: {
      roles: CONTRIBUTORS, properties: { item_id: id, text: body, parts, draft_plan: planFields, editorial: editorialFields }, required: ['item_id'],
      classify: () => standard(),
      target: itemTarget, revision: itemRevision,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        // A second writer can commit between the door's check and this read. The UPDATE guards this row's revision.
        if (ctx.checkedRevision !== undefined && ctx.checkedRevision !== row.revision) refuse('revision_conflict', { current_revision: row.revision })
        mayWrite(ctx, row.person_id)
        if (args.editorial) {
          if (args.text !== undefined || args.parts !== undefined || args.draft_plan !== undefined)
            refuse('invalid_arguments', { field: 'editorial', reason: 'Save the copy or plan separately from editorial changes.' })
          const edit = editDraft(row, args.editorial as EditorialInput, ctx.person.id, ctx.now())
          if (edit.commentOnly) return saveComment(ctx, row, edit.notes)
          const saved = await saveItem(ctx, row, { text: edit.text, parts: null, edits: edit.notes }, 'edited')
          return { ...saved.item, check: checkView(saved.check), ...told(saved.after_save) }
        }
        const next = nextText(args)
        const owner = row.master_id ? await master(ctx, row.master_id) : null
        const saved = await saveItem(ctx, row, { ...next, draft_plan: args.draft_plan as PlanInput | undefined, ...(owner ? { differs_from_master: itemText(next) === owner.text ? 0 as const : 1 as const } : {}) }, 'edited')
        return { ...saved.item, check: checkView(saved.check), ...told(saved.after_save) }
      },
    },
    aim: {
      // Where an open draft goes and what it is for: its venue and product change as a new revision, checked again against the venue's rules and the product's claims.
      roles: CONTRIBUTORS, properties: { item_id: id, venue_id: id, product_id: id, draft_plan: planFields,
        thread_url: { ...url, description: 'For a standalone post held outside its promotion thread, pass its venue_id and the exact thread_url from the current blocking flag. Saves a new revision for review.' },
        clear: { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { enum: ['venue', 'product'] } } },
      required: ['item_id'],
      classify: () => standard(),
      target: itemTarget, revision: itemRevision,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        if (ctx.checkedRevision !== undefined && ctx.checkedRevision !== row.revision) refuse('revision_conflict', { current_revision: row.revision })
        mayWrite(ctx, row.person_id)
        const clear = new Set((args.clear as string[] | undefined) ?? [])
        if (args.venue_id === undefined && args.product_id === undefined && !clear.size) refuse('invalid_arguments', { field: 'venue_id', reason: 'Name the venue or the product, or what to clear.' })
        if (args.venue_id !== undefined && clear.has('venue')) refuse('invalid_arguments', { field: 'clear', reason: 'Name a venue or clear it, not both.' })
        if (args.product_id !== undefined && clear.has('product')) refuse('invalid_arguments', { field: 'clear', reason: 'Name a product or clear it, not both.' })
        const venueId = clear.has('venue') ? null : (args.venue_id as string | undefined) ?? (row.venue_id as string | null)
        const productId = clear.has('product') ? null : (args.product_id as string | undefined) ?? (row.product_id as string | null)
        const venue = venueId === null ? null : await venueOrRefuse(ctx.db, venueId)
        if (args.venue_id !== undefined && venue && (venue.archived === 1 || venue.status === 'excluded')) refuse('invalid_arguments', { field: 'venue_id', reason: venue.archived === 1 ? 'The venue is archived.' : 'The venue is excluded.' })
        if (args.product_id !== undefined && !await ctx.db.prepare('SELECT 1 FROM stump_products WHERE id=?').bind(String(args.product_id)).first()) refuse('not_found', { product_id: String(args.product_id) })
        let thread
        if (typeof args.thread_url === 'string') {
          const rule = venue && rulesOf(venue).self_promotion
          if (!venue || args.venue_id !== row.venue_id || productId !== row.product_id || args.draft_plan
            || rule?.value !== 'thread' || args.thread_url !== rule.thread_url || args.thread_url !== promotionThread(itemRecord(row)))
            refuse('invalid_arguments', { field: 'thread_url', reason: 'Check the held post and the current promotion thread at its venue.' })
          thread = { url: args.thread_url, venueRevision: venue.revision }
        }
        const saved = await saveItem(ctx, row, { text: row.text as string | null, parts: parse<string[] | null>(row.parts, null),
          draft_plan: args.draft_plan as PlanInput | undefined, aim: { venue_id: venueId, product_id: productId, routes: venue ? routesFor(venue).routes : [], thread } },
          thread ? `Aimed at promotion thread ${thread.url}` : 'aimed')
        // A master post is for one product: its product follows the variants'.
        // A writer who may not change every variant leaves the master as it is.
        if (row.master_id && productId !== row.product_id && (EDITORS.includes(ctx.person.role)
          || !await ctx.db.prepare('SELECT 1 FROM stump_items WHERE master_id=? AND person_id IS NOT ?').bind(row.master_id, ctx.person.id).first())) await ctx.db.prepare('UPDATE stump_masters SET product_id=?,updated_at=? WHERE id=?').bind(productId, ctx.now(), row.master_id).run()
        return { ...saved.item, check: checkView(saved.check), ...told(saved.after_save) }
      },
    },
    diff: {
      roles: EVERYONE, read: true, properties: { item_id: id, from: revisionNumber, to: revisionNumber }, required: ['item_id', 'from', 'to'],
      classify: () => standard(),
      target: itemTarget,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        const [from, to] = await Promise.all([readRevision(ctx.db, String(args.item_id), Number(args.from)), readRevision(ctx.db, String(args.item_id), Number(args.to))])
        const diff = { item_id: args.item_id, from: args.from, to: args.to, changes: wordDiff(itemText(from), itemText(to)) }
        const notes = draftEdits(row)
        if (!notes && !canReadLinkedReturns(ctx, row)) return diff
        if (notes && row.state !== 'draft') return { ...diff, before: atRevision(notes, Number(args.from)), after: atRevision(notes, Number(args.to)) }
        const requests = changeRequests(row, (await draftHistory(ctx.db, String(row.id), true).all()).results)
        if (!notes) {
          const side = (revision: number) => ({ revision, change_requests: requests.filter(request => request.revision === revision) })
          return { ...diff, before: side(Number(args.from)), after: side(Number(args.to)) }
        }
        const { comments } = editorialView(notes, Number(row.revision), true, requests)
        const side = (n: number) => ({ ...atRevision(notes, n, requests), comments: comments.filter(c => c.revision === n) })
        return { ...diff, before: side(Number(args.from)), after: side(Number(args.to)) }
      },
    },
    restore: {
      roles: CONTRIBUTORS, properties: { item_id: id, revision: revisionNumber }, required: ['item_id', 'revision'],
      classify: () => standard(),
      target: itemTarget, revision: itemRevision,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        // Restoring makes a new revision with the earlier text (STUMP-DRAFT-003.3).
        const earlier = await readRevision(ctx.db, String(row.id), Number(args.revision))
        const owner = row.master_id ? await master(ctx, row.master_id) : null
        const saved = await saveItem(ctx, row, { ...earlier, edits: restoredEdits(row, Number(args.revision)),
          ...(owner ? { differs_from_master: itemText(earlier) === owner.text ? 0 as const : 1 as const } : {}) }, `restored revision ${Number(args.revision)}`)
        return { ...saved.item, restored_from: Number(args.revision), check: checkView(saved.check), ...told(saved.after_save) }
      },
    },
    request_tone_review: {
      roles: CONTRIBUTORS, properties: { item_id: id, revision: revisionNumber }, required: ['item_id', 'revision'],
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: toneReview,
      async summary(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        if (row.revision !== args.revision) refuse('revision_conflict', { current_revision: row.revision })
        return { target: { id: String(row.id), name: `Hold revision ${row.revision} for tone review` }, text: itemText(row) }
      },
    },
    decide_tone: {
      roles: EDITORS, personOnly: true,
      properties: { ...toneTarget, decision: { enum: ['approved', 'changes_requested'] }, comment: { type: 'string', minLength: 1, maxLength: 2000 } },
      required: ['item_id', 'revision', 'review_id', 'decision', 'comment'],
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: toneReview,
    },
    release_tone: {
      roles: EDITORS, personOnly: true, properties: toneTarget, required: ['item_id', 'revision', 'review_id'],
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: toneReview,
    },
    review: {
      roles: CONTRIBUTORS, read: true, properties: reviewTarget, required: ['item_id'],
      classify: () => standard(0), target: itemTarget, run: (args, ctx) => reviewStatus(ctx, args),
    },
    submit: {
      roles: CONTRIBUTORS, properties: reviewFields, required: ['item_id', 'revision'],
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: (args, ctx) => submitReview(ctx, args),
    },
    sign_off: {
      roles: CONTRIBUTORS, properties: decisionFields, required: decisionRequired, summary: decisionSummary('Sign off'),
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: (args, ctx) => decideReview(ctx, args),
    },
    request_changes: {
      roles: CONTRIBUTORS, properties: { ...decisionFields, comment: { type: 'string', minLength: 1, maxLength: 2000 } },
      required: [...decisionRequired, 'comment'], summary: decisionSummary('Request changes'),
      classify: () => standard(), target: itemTarget, revision: itemRevision, run: (args, ctx) => decideReview(ctx, args),
    },
    mark_ready: {
      roles: CONTRIBUTORS, properties: { item_id: id, acknowledge_rule_warnings: { type: 'boolean' } }, required: ['item_id'],
      async classify(args, ctx) {
        const row = await readItem(ctx, args.item_id), check = await checkRow(ctx, row)
        // A connected person's item that mentions the company must disclose it first (D-2, STUMP-TRUTH-002), through every door.
        const flag = check.flags.find(item => item.code === 'disclosure_missing' || item.code === 'disclosure_below_cut')
        if (flag) await refuseAct(ctx, 'stump.drafts.revise', 'mark_ready', { rule: 'D-2', source: 'STUMP-TRUTH-002' }, { item_id: String(row.id), flag: flag.code, because: flag.because ?? null })
        return standard()
      },
      summary: async (args, ctx) => { const row = await readItem(ctx, args.item_id); return { target: { id: String(row.id), name: `Mark ready: ${named(row)}` } } },
      target: itemTarget, revision: itemRevision,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        requireToneRelease(row)
        if (row.state === 'ready') return itemView(ctx, String(row.id))
        // A held item names what holds it: the venue rule with its source, or the near-duplicate match.
        if (row.state === 'held') refuse('held', heldFields(row.id, shownHold(row)))
        if (row.state !== 'draft') refuse('invalid_state', { item_id: row.id, state: row.state })
        const check = await checkRow(ctx, row), now = ctx.now()
        if (check.duplicates.length || check.venue_hold) {
          // Nearly repeats something queued or posted since it was drafted (STUMP-TRUTH-004), or its venue's rules hold it where it is aimed (D-3):
          // held, naming the match or the rule, until it is rewritten or the rule allows it.
          const hold = holdOf(check, String(row.person_id))
          await ctx.db.batch([
            ctx.db.prepare("UPDATE stump_items SET state='held',flags=?,hold=?,updated_at=? WHERE id=? AND state='draft' AND revision=?")
              .bind(JSON.stringify(check.flags), hold, now, row.id, row.revision),
            ctx.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,'draft','held',?,?,?,? WHERE changes()=1")
              .bind(crypto.randomUUID(), row.id, ctx.person.id, ctx.agent?.id ?? null, heldBecause(check), now),
          ])
          if (check.duplicates.length) return itemView(ctx, String(row.id))
          refuse('held', heldFields(row.id, JSON.parse(hold!) as Record<string, unknown>))
        }
        // Every blocking flag is named: an avoided word, a missing alt text, a claim, a limit (STUMP-BRAND-001.3, -004, STUMP-PUBLISH-002.5).
        const blocking = check.flags.filter(flag => flag.blocking || (!args.acknowledge_rule_warnings && isRuleWarning(flag.code)))
        if (blocking.length) {
          // The item keeps what this check found, so its flags name what stops it on every screen and door.
          await storeCheck(ctx, row, check)
          const words = blocking.filter(flag => flag.code === 'avoid_word').map(flag => flag.word)
          refuse('checks_failed', { item_id: row.id, codes: [...new Set(blocking.map(flag => flag.code))], ...(words.length ? { words: [...new Set(words)] } : {}), flags: blocking })
        }
        const approvers = ctx.approvers.length ? JSON.stringify(ctx.approvers) : null
        const [update] = await commitEffect(ctx, [
          ctx.db.prepare(`UPDATE stump_items SET state='ready',flags=?,claims_used=?,approved_by=?,updated_at=? WHERE id=? AND state='draft' AND revision=? AND ${TONE_CLEAR}`)
            .bind(JSON.stringify(check.flags), JSON.stringify(check.claims_used), approvers, now, row.id, row.revision),
          ctx.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,'draft','ready',?,?,?,? WHERE changes()=1")
            .bind(crypto.randomUUID(), row.id, ctx.person.id, ctx.agent?.id ?? null, `ready at revision ${Number(row.revision)}`, now),
        ])
        if (!update!.meta.changes) refuse('revision_conflict', { current_revision: (await readItem(ctx, row.id)).revision })
        ctx.emit('item.ready', `stump://items/${String(row.id)}`, { revision: Number(row.revision) })
        return itemView(ctx, String(row.id))
      },
    },
    discard: {
      roles: CONTRIBUTORS, properties: { item_id: id, reason: { type: 'string', minLength: 1, maxLength: 500 },
        after_post: { type: 'string', minLength: 1, maxLength: 2048, description: 'For a partly posted Bluesky thread, supply the last posted_parts network_id from get.' } }, required: ['item_id'],
      async classify(args, ctx, completed) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        if (completed) {
          if (completed.some(fact => fact.class === 'live')) await cancellationAccount(ctx, row)
          return [...completed]
        }
        const rest = await remainder(ctx, row, args)
        if (!rest && args.after_post !== undefined) {
          if (ctx.approvers.length) refuse('approval_evidence_changed', { item_id: row.id })
          refuse('invalid_state', { item_id: row.id, state: row.state })
        }
        return rest ? [...standard(), { class: 'live', facts: { measure: rest.unsent.length, service: 'publishing queue' } }] : standard()
      },
      async summary(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        const rest = await remainder(ctx, row, args)
        return rest ? { target: { id: String(row.id), name: `Cancel ${rest.unsent.length} unsent on Bluesky @${rest.account.handle} after ${rest.last.network_id} (revision ${row.revision})` },
          items: rest.unsent } : { target: { id: String(row.id), name: `Discard: ${named(row)}` } }
      },
      target: itemTarget, revision: itemRevision,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        if (row.state === 'cancelled') return itemView(ctx, String(row.id))
        const guard = row.state === 'partly_posted' ? await queueGuard(ctx) : null
        const rest = await remainder(ctx, row, args)
        // An imported post nobody released is not on the schedule yet, and a save keeps its hold: it is dropped from where it waits.
        if (!rest && (args.after_post !== undefined || !['draft', 'ready', 'held'].includes(String(row.state)) && !heldForImport(row))) refuse('invalid_state', { item_id: row.id, state: row.state, ...discardStep(String(row.state)) })
        if (await ctx.db.prepare("SELECT 1 FROM stump_handoffs WHERE item_id=? AND state IN ('open','join_first','held')").bind(row.id).first()) {
          refuse('invalid_state', { item_id: row.id, state: row.state, reason: 'A hand-off holds this draft; skip the hand-off instead.' })
        }
        const now = ctx.now()
        const [update] = await commitEffect(ctx, [
          ctx.db.prepare(`UPDATE stump_items SET state='cancelled',hold=NULL,scheduled_at=NULL,updated_at=? WHERE id=? AND state=? AND revision=? AND hold IS ?${rest ? `
            AND account_id=? AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=? AND revision=?)
            AND (SELECT COUNT(*) FROM stump_item_parts WHERE item_id=stump_items.id)=?
            AND EXISTS(SELECT 1 FROM stump_item_parts WHERE item_id=stump_items.id AND part=? AND network_id=?) AND ${guard!.sql}` : ''}`)
            .bind(now, row.id, row.state, row.revision, row.hold, ...(rest ? [rest.account.id, rest.account.id, rest.account.revision, rest.posted.length, rest.last.part, rest.last.network_id, ...guard!.values] : [])),
          ctx.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,?,'cancelled',?,?,?,? WHERE changes()=1")
            .bind(crypto.randomUUID(), row.id, row.state, ctx.person.id, ctx.agent?.id ?? null, typeof args.reason === 'string' ? `discarded: ${args.reason}` : 'discarded', now),
        ])
        if (!update!.meta.changes) refuse('revision_conflict', { current_revision: (await readItem(ctx, row.id)).revision })
        ctx.emit('item.discarded', `stump://items/${String(row.id)}`, { revision: Number(row.revision) })
        return itemView(ctx, String(row.id))
      },
    },
    save_master: {
      roles: CONTRIBUTORS, properties: { master_id: id, text: body }, required: ['master_id', 'text'],
      async classify(args, ctx) { return standard((await variants(ctx, (await master(ctx, args.master_id)).id)).length + 1) },
      target: args => ({ kind: 'master', id: String(args.master_id) }),
      async revision(args, ctx) { return (await master(ctx, args.master_id)).revision },
      async run(args, ctx) {
        // Read followers before the revision check so a stale save cannot adopt a competing master's new item revisions.
        const rows = await variants(ctx, String(args.master_id))
        const current = await master(ctx, args.master_id), text = String(args.text)
        if (ctx.checkedRevision !== undefined && ctx.checkedRevision !== current.revision) refuse('revision_conflict', { current_revision: current.revision })
        mayWrite(ctx, current.person_id)
        const brand = await loadBrand(ctx.db), statements: D1PreparedStatement[] = []
        statements.push(ctx.db.prepare('UPDATE stump_masters SET text=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?').bind(text, ctx.now(), current.id, current.revision))
        // Variants nobody edited follow the master; edited ones keep their text and stay marked as differing (STUMP-DRAFT-010.4).
        const waiting = rows.filter(row => Number(row.differs_from_master) === 0 && !['posting', 'posted', 'partly_posted', 'uncertain', 'cancelled'].includes(String(row.state)))
        // A variant for an account this person does not write for keeps its words and its slot, and is marked as differing.
        const following = waiting.filter(row => canWriteItem(ctx, row.person_id))
        for (const row of waiting.filter(row => !following.includes(row))) {
          statements.push(ctx.db.prepare('UPDATE stump_items SET differs_from_master=1 WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM stump_masters WHERE id=? AND revision=?)').bind(row.id, row.revision, current.id, Number(current.revision) + 1))
        }
        const afterSaves: AfterSave[] = []
        for (const row of following) {
          const saved = await prepareSave(ctx, brand, row, { text, parts: null, differs_from_master: 0 }, 'master changed')
          statements.push(...saved.statements)
          if (saved.after_save) afterSaves.push(saved.after_save)
        }
        const [update] = await commitEffect(ctx, statements)
        if (!update!.meta.changes) refuse('revision_conflict', { current_revision: (await master(ctx, current.id)).revision })
        return { master: await master(ctx, current.id), variants: await Promise.all(rows.map(row => itemView(ctx, String(row.id)))), followed: following.map(row => row.id),
          ...(afterSaves.length ? { after_save: afterSaves } : {}) }
      },
    },
  },
}, {
  name: 'stump.drafts.check', title: 'Check drafts',
  description: 'Inspect an outside-thread reply with answer_review. An independent agent with editor authority can use decide_answer under company policy. Explain the exact decision or withdrawal. Only the member posts. Run the claim, limit, disclosure, vote-request and near-duplicate checks on an item (link_results says whether the clicks or visits from the post can be counted, and how to fix that before it goes out), count a text the way each network counts, back an unmatched claim with a claim on record, and change how many days a near-duplicate is held against earlier posts, for the whole company, with set_duplicate_window (days 1 to 365, 30 until changed; owner, admin or editor).',
  scope: 'stump:drafts', classes: ['standard', 'live'], clauses: ['STUMP-BRAND-004', 'STUMP-DRAFT-005', 'STUMP-VENUE-002', 'STUMP-TRUTH-002', 'STUMP-TRUTH-004'],
  actions: {
    answer_review: {
      roles: CONTRIBUTORS, read: true, properties: { item_id: id }, required: ['item_id'],
      classify: () => standard(0), target: itemTarget, run: inspectAnswer,
    },
    decide_answer: {
      roles: EDITORS,
      properties: { item_id: id, revision: revisionNumber, fingerprint: id, decision: { enum: ['noncommercial', 'promotion', 'withdrawn'] },
        reason: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['item_id', 'revision', 'fingerprint', 'decision', 'reason'],
      async classify(args, ctx, completed) {
        if (ctx.agent && !completed) await prepareDecision(args, ctx)
        return standard()
      },
      target: itemTarget, revision: itemRevision,
      summary: args => ({ target: { id: String(args.item_id), name: `Community answer · revision ${args.revision} · ${args.decision}` }, items: [String(args.reason)] }),
      run: decideAnswer,
    },
    run: {
      roles: CONTRIBUTORS, properties: { item_id: id }, required: ['item_id'],
      classify: () => standard(),
      target: itemTarget,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id), review = await reviewForRow(ctx, row)
        const check = await storeCheck(ctx, row, await checkSaved(ctx, row, review))
        const item = itemRecord(row)
        const results = await linkResults(ctx, { id: item.id, utm_content: item.utm_content, network: item.network as string | null, campaign: item.campaign as string | null, text: itemText(item) })
        return { item_id: row.id, revision: Number(row.revision), ...checkView(check), ...(results ? { link_results: results } : {}), ...(review ? { answer_review: answerStatus(review) } : {}) }
      },
    },
    count: {
      roles: EVERYONE, read: true, properties: { text: body, networks: { type: 'array', minItems: 1, maxItems: 8, items: { enum: [...COUNTED] } },
        draft_for: { type: 'object', additionalProperties: false, required: ['venue_id', 'product_id', 'draft_plan'],
          properties: { venue_id: id, product_id: id, campaign: writeFields.campaign, draft_plan: planFields } } }, required: ['text', 'networks'],
      classify: () => standard(0),
      // Each network's count keyed by network; the limit, unit and fit of each are in details (STUMP-DRAFT-001.1).
      async run(args, ctx) {
        const networks = args.networks as Network[]
        const details = Object.fromEntries(networks.map(item => [item, countText({ network: item }, String(args.text))]))
        const counts = Object.fromEntries(Object.entries(details).map(([item, count]) => [item, count.count]))
        if (!args.draft_for) return plain({ counts, details })
        // Preview one written row through the same checks as create. Never execute the prepared writes.
        if (networks.length !== 1) refuse('invalid_arguments', { field: 'networks', reason: 'Choose one network for this draft.' })
        const target = args.draft_for as { product_id: string; venue_id: string; campaign?: string; draft_plan: PlanInput }
        const { check, plan } = await prepareInsert(ctx, await loadBrand(ctx.db), {
          id: crypto.randomUUID(), format: 'post', text: String(args.text), parts: null, person_id: ctx.person.id,
          network: networks[0]!, account_id: null, master_id: null, ...target,
        })
        if (plan?.source && await sheetRowTaken(ctx.db, plan.source)) {
          check.passed = false
          check.flags.push({ code: 'sheet_conflict', blocking: true,
            reason: 'This reference or original row was already saved. Discarded drafts stay discarded. Leave it out, or for a separate draft use a new ref and change the note, date or text.' })
        }
        return plain({ counts, details, check: checkView(check), plan })
      },
    },
    back: {
      roles: CONTRIBUTORS, properties: { item_id: id, claim_id: id, text: body }, required: ['item_id', 'claim_id'],
      classify: () => standard(),
      target: itemTarget,
      async run(args, ctx) {
        const row = await readItem(ctx, args.item_id)
        mayWrite(ctx, row.person_id)
        const claimRow = await ctx.db.prepare('SELECT * FROM stump_claims WHERE id=?').bind(String(args.claim_id)).first<Row>()
        if (!claimRow) refuse('not_found', { claim_id: String(args.claim_id) })
        const claim = claimRecord(claimRow)
        // Only a current claim with proof backs a sentence (STUMP-BRAND-004.4).
        if (claim.kind === 'banned' || claim.retired_at || !isCurrentRecord(libClaim(claim)) || claimStaleness({ review_on: claim.review_on ?? undefined }, today(ctx.now())).stale) refuse('claim_not_current', { claim_id: claim.id, kind: claim.kind })
        const before = await checkRow(ctx, row)
        // The claim already covers the sentence (recorded with proof after the draft was flagged): the item is backed as it stands.
        const covered = before.claims.filter(finding => finding.status === 'matched' && finding.claim_id === claim.id && (typeof args.text !== 'string' || finding.text === args.text))
        if (covered.length) {
          await ctx.db.prepare('UPDATE stump_items SET flags=?,claims_used=? WHERE id=? AND revision=?').bind(JSON.stringify(before.flags), JSON.stringify(before.claims_used), row.id, row.revision).run()
          return { item_id: row.id, backed: { claim_id: claim.id, text: covered[0]!.text }, ...checkView(before) }
        }
        const unmatched = before.claims.filter(finding => finding.status === 'unmatched')
        const chosen = typeof args.text === 'string' ? unmatched.filter(finding => finding.text === args.text) : unmatched
        if (chosen.length !== 1) refuse('invalid_arguments', { field: 'text', reason: chosen.length ? 'Name the sentence to back.' : 'Nothing in the item is unmatched.', unmatched: unmatched.map(finding => finding.text) })
        // The wording joins the claim's aliases, so it matches here and in later drafts: an edit, which its owner or an editor makes (STUMP-BRAND-003).
        if (!EDITORS.includes(ctx.person.role) && claim.owner_id !== ctx.person.id) refuse('forbidden', { role: ctx.person.role, claim_id: claim.id, owner_id: claim.owner_id })
        await ctx.db.prepare('UPDATE stump_claims SET aliases=?,revision=revision+1,updated_at=? WHERE id=?').bind(JSON.stringify([...new Set([...claim.aliases, chosen[0]!.text])]), ctx.now(), claim.id).run()
        const check = await checkRow(ctx, row)
        await ctx.db.prepare('UPDATE stump_items SET flags=?,claims_used=? WHERE id=? AND revision=?').bind(JSON.stringify(check.flags), JSON.stringify(check.claims_used), row.id, row.revision).run()
        return { item_id: row.id, backed: { claim_id: claim.id, text: chosen[0]!.text }, ...checkView(check) }
      },
    },
    set_duplicate_window: {
      roles: EDITORS, properties: { days: { type: 'integer', ...WINDOW_DAYS } }, required: ['days'],
      // A shorter window lets the same words go out sooner on every account, so company policy decides it as a change to what publishes.
      classify: async (args, ctx, completed) => completed ? [...completed] : Number(args.days) < (await loadBrand(ctx.db)).window_days ? [{ class: 'live', facts: { measure: 1, service: 'the repeat check' } }] : standard(),
      summary: async (args, ctx) => ({ target: { name: `Repeat check for every account: hold the same words for ${Number(args.days)} days instead of ${(await loadBrand(ctx.db)).window_days}` } }),
      async run(args, ctx) {
        await ctx.db.prepare('UPDATE stump_drafting_settings SET duplicate_window_days=?,updated_by=?,updated_at=? WHERE id=1').bind(Number(args.days), ctx.person.id, ctx.now()).run()
        return { duplicate_window_days: Number(args.days) }
      },
    },
  },
}, {
  name: 'stump.drafts.preview', title: 'Preview items',
  description: 'Preview an item or each master variant, including its utm_content and tagged_text and, for one item, the link_card its network will show with it, or list the accounts a person can draft for.',
  scope: 'stump:drafts', untrusted: true, classes: ['standard'], clauses: ['STUMP-DRAFT-004'],
  actions: {
    master: {
      roles: EVERYONE, read: true, properties: { master_id: id }, required: ['master_id'],
      async classify(args, ctx) { return standard((await visibleMaster(ctx, args.master_id)).rows.length) },
      target: args => ({ kind: 'master', id: String(args.master_id) }),
      async run(args, ctx) {
        const { record, rows } = await visibleMaster(ctx, args.master_id)
        const items = await Promise.all(rows.map(async row => {
          const item = itemRecord(row), text = itemText(row)
          const [sent, media] = await Promise.all([
            previewText(ctx.db, { id: item.id, utm_content: item.utm_content, state: String(item.state), network: item.network as string | null, campaign: item.campaign as string | null, text }),
            ctx.db.prepare('SELECT id,name,type,size,alt,sha256 FROM stump_media WHERE item_id=? ORDER BY created_at,id').bind(item.id).all<ImageSummary>(),
          ])
          return { item_id: item.id, person_id: item.person_id, network: item.network, account_id: item.account_id, venue_id: item.venue_id, product_id: item.product_id, handle: row.handle ?? null, account_name: row.account_name ?? null, text,
            utm_content: item.utm_content, ...sent, media: media.results,
            count: counted(item.network) ? countText({ network: item.network }, sent.tagged_text) : null, flags: item.flags, source_changed: item.source_changed, sources: item.sources, state: item.state, revision: item.revision, differs_from_master: item.differs_from_master }
        }))
        return plain({ master: record, items, total: items.length })
      },
    },
    item: {
      roles: EVERYONE, read: true, properties: { item_id: id }, required: ['item_id'],
      classify: () => standard(),
      target: itemTarget,
      async run(args, ctx) {
        const item = itemRecord(await readItem(ctx, args.item_id))
        const items = previewParts(item.network, item.text, item.parts)
        const outgoing = { id: item.id, utm_content: item.utm_content, state: String(item.state), network: item.network as string | null, campaign: item.campaign as string | null }
        const [preview, link_card] = await Promise.all([previewText(ctx.db, { ...outgoing, text: itemText(item) }), previewCard(ctx.db, { ...outgoing, options: item.options as DueItem['options'] })])
        return plain({ item_id: item.id, items, total: items.length, utm_content: item.utm_content, ...preview, link_card })
      },
    },
    targets: {
      roles: EVERYONE, read: true,
      classify: () => standard(0),
      async run(_args, ctx) {
        // The accounts a person drafts for: the company's, and their own. A poster sees only their own (STUMP-TEAM-001.2).
        const own = ['owner', 'admin', 'editor'].includes(ctx.person.role) ? '' : ctx.person.role === 'poster' ? " WHERE owner_kind='person' AND owner_person_id=?" : " WHERE owner_kind='company' OR owner_person_id=?"
        const rows = await ctx.db.prepare(`SELECT id,network,handle,display_name,owner_kind,owner_person_id,state FROM stump_accounts${own} ORDER BY owner_kind='person',network,handle`)
          .bind(...(own ? [ctx.person.id] : [])).all<Row>()
        return { items: rows.results, total: rows.results.length }
      },
    },
  },
}, {
  name: 'stump.drafts.share', title: 'Share draft previews',
  description: 'Create or revoke a link to one saved item revision for outside review, or read its links and review history. The page shows the words, not the pictures.',
  scope: 'stump:drafts', untrusted: true, classes: ['standard', 'external'], clauses: ['STUMP-DRAFT-014'],
  actions: {
    create: {
      roles: CONTRIBUTORS, properties: { item_id: id, revision: revisionNumber, expires_at: { type: 'string', maxLength: 40 }, allow_comments: { type: 'boolean' } },
      required: ['item_id', 'revision', 'expires_at'],
      target: itemTarget,
      async classify(args, ctx) {
        mayWrite(ctx, (await readItem(ctx, args.item_id)).person_id)
        return [{ class: 'external', facts: { measure: 1, counterparty: 'public' } }]
      },
      // Whoever approves reads the words that leave the team, for how long, and whether answers come back.
      async summary(args, ctx) {
        const shared = itemText(await readRevision(ctx.db, String((await readItem(ctx, args.item_id)).id), Number(args.revision)))
        return { target: { id: String(args.item_id), name: `Share revision ${args.revision} with anyone who has the link` },
          text: `${shared}\n\nOpen until ${args.expires_at}. ${args.allow_comments === true ? 'Readers may comment.' : 'Readers cannot comment.'}` }
      },
      async run(args, ctx) {
        mayWrite(ctx, (await readItem(ctx, args.item_id)).person_id)
        return createReviewLink(ctx, String(args.item_id), Number(args.revision), String(args.expires_at), args.allow_comments === true)
      },
    },
    list: {
      roles: EVERYONE, read: true, properties: { item_id: id }, required: ['item_id'],
      classify: () => standard(0),
      target: itemTarget,
      async run(args, ctx) {
        const item = await readItem(ctx, args.item_id)
        return { ...await listReviewLinks(ctx, String(item.id)), can_manage: canWriteItem(ctx, item.person_id) }
      },
    },
    revoke: {
      roles: CONTRIBUTORS, properties: { item_id: id, link_id: id }, required: ['item_id', 'link_id'],
      target: itemTarget,
      classify: () => standard(),
      async run(args, ctx) {
        mayWrite(ctx, (await readItem(ctx, args.item_id)).person_id)
        return revokeReviewLink(ctx, String(args.item_id), String(args.link_id))
      },
    },
  },
}]

