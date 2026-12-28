import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpAction, StumpTool } from '../actions/types.ts'
import { CONTRIBUTORS, EVERYONE } from '../people/roles.ts'
import { classes, plan, prepare, savedItem } from '../handoffs/prepare.ts'
import { linkClasses, record } from '../handoffs/posted.ts'
import { edit, get, hold, queue, release, skip } from '../handoffs/manage.ts'
import { handoffOrRefuse } from '../handoffs/model.ts'
import { disclosureFor } from '../handoffs/brief.ts'
import { LAPSES, type Lapse } from '../profile.ts'
import { one } from '../handoffs/view.ts'
import { wallTime } from '../publish/time.ts'

// The hand-off queue (STUMP-HANDOFF-001 to -003): a brief and a draft for the
// named member who posts by hand, the posted link recorded and checked, and
// nothing left waiting in silence.
const id = { type: 'string', minLength: 1, maxLength: 80 }
const handoffId = id
const when = { type: 'string', format: 'date-time' }
const reason = { type: 'string', minLength: 1, maxLength: 500 }
const url = { type: 'string', minLength: 1, maxLength: 2048 }
const standard = (measure = 1) => [{ class: 'standard' as const, facts: { measure } }]
const target = (args: Args) => ({ kind: 'handoff', id: String(args.handoff_id) })
const revision = async (args: Args, ctx: ActionContext) => (await handoffOrRefuse(ctx, args.handoff_id)).revision
/** An argument the action does not take is refused by name, never dropped, before anything is decided. */
const DOOR_KEYS = new Set(['action', 'idempotency_key', 'expected_revision'])
const strict = (action: StumpAction): StumpAction => ({
  ...action,
  classify(args, ctx, completed) {
    for (const key of Object.keys(args)) if (!DOOR_KEYS.has(key) && !Object.hasOwn(action.properties ?? {}, key)) refuse('invalid_arguments', { field: key, reason: `${String(args.action)} takes no ${key}.` })
    return action.classify(args, ctx, completed)
  },
})
const LAPSED: Record<Lapse, string> = { expire: 'it expires', reassign: 'the next member gets it, or it expires if there is none', next_slot: 'it moves to the next open time' }
/** Everyone who may post by hand works a hand-off; a viewer only reads. */
const WORKERS = EVERYONE.filter(role => role !== 'viewer')

// Completed writes can carry checked copy, target and attachment metadata.
// The current sponsor must still be able to work this exact revision. A
// fresh get can explain a withdrawal without returning the obsolete pack.
async function checkReceipt(args: Args, ctx: ActionContext) {
  const prior = await ctx.completedHandoff?.()
  if (!prior?.id || args.handoff_id && args.handoff_id !== prior.id) refuse('variant_unavailable', { reason: 'Check the current hand-off queue before retrying.' })
  const job = await one(ctx, prior.id)
  if (job.person_id !== ctx.person.id && !['owner', 'admin', 'editor'].includes(ctx.person.role)) refuse('forbidden')
  if (job.revision !== prior.revision || job.item_id !== prior.item_id || job.checked_revision !== prior.checked_revision
    || prior.current_item_revision !== null && job.current_item_revision !== prior.current_item_revision
    || Boolean(prior.may_post) !== job.step.may_post) {
    refuse('variant_unavailable', { handoff_id: job.id, reason: 'Read the current hand-off and its holds.' })
  }
}

const mutation: StumpAction['classify'] = async (args, ctx, completed) => {
  if (completed) await checkReceipt(args, ctx)
  return standard()
}

export const handoffTools: StumpTool[] = [{
  name: 'stump.handoffs.prepare', title: 'Prepare a hand-off for a named member',
  description: 'Use item_id and expected_revision from the saved draft for this person, venue and product. Text or generation starts a separate draft. Internal preparation leaves posting to the member. For a reviewed noncommercial reply include item_id and the current answer_review_id from stump.drafts.check. Decide whether a specific post can use a connected account, should be skipped, or needs the named person. When a person must act, the named person gets the venue\'s rules, the facts with their proof, the disclosure for their connection and a draft in their voice, or talking points only where the venue bans AI-written text or the person is an outside voice recommending the product. Someone not yet a member gets the venue\'s join steps first. The hand-off waits in the person\'s Hand-offs list; Stump sends them no reminder.',
  scope: 'stump:handoffs', classes: ['standard', 'external'], clauses: ['STUMP-HANDOFF-001', 'STUMP-SURFACE-002', 'STUMP-SURFACE-003', 'STUMP-SURFACE-005'],
  actions: {
    prepare: strict({
      roles: CONTRIBUTORS,
      properties: {
        venue_id: id, person_id: id, product_id: id, item_id: { ...id, description: 'Pass its revision as expected_revision. If tone_status is present, wait for released. Its pictures go with it. A person not recorded as founder or employee gets talking points in place of an agent\'s draft.' }, answer_review_id: id, account_id: id, format: { enum: ['post', 'reply', 'thread'] }, thread_url: url,
        due_at: { ...when, description: 'When it lapses if it is not posted. For a post that belongs at 18:00 give a later time, such as the end of that day, and tell the person the hour.' }, lapse: { enum: [...LAPSES] },
        text: { type: 'string', minLength: 1, maxLength: 25_000 }, generate: { type: 'boolean' }, recommends: { type: 'boolean' }, campaign: { type: 'string', minLength: 1, maxLength: 120 },
      },
      required: ['venue_id', 'person_id', 'product_id', 'due_at', 'lapse'],
      async revision(args, ctx) { return (await savedItem(args, ctx))?.revision ?? null },
      async classify(args, ctx, completed) {
        if (!completed) return classes(args, ctx)
        await checkReceipt(args, ctx)
        // Base still evaluates the original decision, including legacy gated facts.
        return standard()
      },
      // Show the member, venue and exact revision alongside the words and files.
      async summary(args, ctx) {
        const planned = await plan(ctx, args)
        const carries = planned.d8 && planned.item ? `Talking points only, not the draft or its pictures: ${planned.person.display_name} is not recorded as a founder or employee (Settings → Team)`
          : planned.route === 'handoff_brief' || !planned.writes && !planned.item ? 'Talking points and facts; the member writes the post'
          : args.generate === true ? 'A draft written through the AI provider' : planned.item && !planned.item.agent ? 'The draft already written for them'
          : `A draft written by ${(planned.item?.agent ? JSON.parse(planned.item.agent) as { name: string } : ctx.agent ?? { name: ctx.person.display_name }).name}`
        // The words the member is given to post, where the call or its checked variant already holds them.
        const words = planned.route !== 'handoff_draft' ? null : planned.item ? planned.item.text : planned.writes && typeof args.text === 'string' ? args.text : null
        const pictures = planned.route === 'handoff_draft' && planned.item
          ? (await ctx.db.prepare('SELECT name,alt FROM stump_media WHERE item_id=? ORDER BY created_at,rowid').bind(planned.item.id).all<{ name: string; alt: string | null }>()).results : []
        const campaign = planned.item?.campaign ?? args.campaign
        return { ...(words && !planned.review ? { text: words } : {}), target: { id: String(args.venue_id), name: `Hand ${planned.person.display_name} a post on ${planned.venue.name}` }, items: [`For ${planned.product.name}`, carries, planned.step.step,
          `${planned.thread ?? planned.venue.url ?? planned.venue.name} · ${wallTime(planned.due, null)}`, `If it is not posted by then: ${LAPSED[args.lapse as Lapse]}`,
          // The words are written with the member's connection in front when the check finds it missing.
          ...(planned.writes ? [`Opens with "${disclosureFor(planned.venue, planned.person, planned.brand, planned.product.name)}" unless the words already say it`] : []),
          ...pictures.map(picture => picture.alt ? `Picture ${picture.name}, described as "${picture.alt}"` : `Picture ${picture.name}, without a description`),
          ...(campaign ? [`Campaign ${String(campaign)}`] : []),
          ...(planned.review ? [`Reviewed noncommercial reply · ${planned.review.decision!.reviewer}`, planned.review.context.text] : []),
          ...(planned.item?.tone_status === 'released' ? ['Tone review released in Compose'] : []),
          ...(planned.item ? [`Draft ${planned.item.id} · Revision ${planned.item.revision}`] : [])] }
      },
      target: args => ({ kind: 'venue', id: String(args.venue_id) }),
      async run(args, ctx) {
        const handoff = await one(ctx, await prepare(ctx, args, await plan(ctx, args)))
        return { ...handoff, delivery: handoff.history.find(entry => entry.action === 'prepared')?.detail.delivery }
      },
    }),
  },
}, {
  name: 'stump.handoffs.check_link', title: 'Record and check a posted link',
  description: 'Record the link to a hand-off\'s post. Stump checks the link is on the venue, confirms the post and its author through the network where it has a public API (Bluesky, Mastodon, X, Hacker News), records Reddit, LinkedIn and members-only links as confirmed by the person, writes the ledger entry and marks the hand-off posted.',
  scope: 'stump:handoffs', classes: ['standard', 'external'], clauses: ['STUMP-HANDOFF-002'],
  actions: {
    record: strict({
      roles: WORKERS, properties: { handoff_id: handoffId, url, own_words: { type: 'string', minLength: 1, maxLength: 25_000 }, attest_own_words: { type: 'boolean' }, late_evidence: { type: 'boolean', description: 'Record evidence of a post already made after the hand-off closed or was held.' } },
      required: ['handoff_id', 'url'],
      classify: linkClasses, target, revision,
      async summary(args, ctx) { const row = await handoffOrRefuse(ctx, args.handoff_id); return { target: { id: row.id, name: `Record ${String(args.url)}` } } },
      run: record,
    }),
  },
}, {
  name: 'stump.handoffs.manage', title: 'Work the hand-off queue',
  description: 'Read the queue (your own hand-offs first) and one hand-off; edit its draft; skip it with a reason, keeping any newer Compose revision; hold it until a review date; release a hold.',
  scope: 'stump:handoffs', classes: ['standard'], clauses: ['STUMP-HANDOFF-001', 'STUMP-HANDOFF-003'],
  actions: {
    queue: strict({ roles: EVERYONE, read: true, classify: () => standard(0), run: (_args, ctx) => queue(ctx) }),
    get: strict({ roles: EVERYONE, read: true, properties: { handoff_id: handoffId }, required: ['handoff_id'], classify: () => standard(0), target, run: get }),
    edit: strict({ roles: WORKERS, properties: { handoff_id: handoffId, draft_text: { type: 'string', minLength: 1, maxLength: 25_000 } }, required: ['handoff_id', 'draft_text'], classify: mutation, target, revision, run: edit }),
    skip: strict({ roles: WORKERS, properties: { handoff_id: handoffId, reason }, required: ['handoff_id', 'reason'], classify: mutation, target, revision, run: skip }),
    hold: strict({ roles: WORKERS, properties: { handoff_id: handoffId, reason, review_at: when }, required: ['handoff_id', 'reason', 'review_at'], classify: mutation, target, revision, run: hold }),
    release: strict({ roles: WORKERS, properties: { handoff_id: handoffId }, required: ['handoff_id'], classify: mutation, target, revision, run: release }),
  },
}]
