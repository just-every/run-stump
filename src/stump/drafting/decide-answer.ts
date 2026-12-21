import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { variantReservation } from '../venues/limits.ts'
import { readPerson } from '../people/store.ts'
import { checkDraft, checkView, loadBrand } from './check.ts'
import { draftOf, holdOf, readItem, reviewForRow } from './items.ts'
import { answerStatus, memberGuard } from './answer.ts'

export async function inspectAnswer(args: Args, ctx: ActionContext) {
  const row = await readItem(ctx, args.item_id), review = await reviewForRow(ctx, row)
  if (!review) return { review: null }
  const { context, fingerprint, problem } = review
  const reserved = await ctx.db.prepare(`${variantReservation} LIMIT 1`).bind(row.id, row.id).first<{ id: string }>()
  return { review: { ...answerStatus(review), context, fingerprint, problem, handoff_id: reserved?.id ?? null } }
}

export async function decideAnswer(args: Args, ctx: ActionContext) {
  if (ctx.door !== 'person' || ctx.agent) refuse('person_only')
  const row = await readItem(ctx, args.item_id), review = await reviewForRow(ctx, row)
  if (!review || review.fingerprint !== args.fingerprint || row.revision !== args.revision) {
    refuse('revision_conflict', { reason: 'Reload the exact answer, member and venue rules before deciding.' })
  }
  const reason = String(args.reason).trim(), decision = String(args.decision)
  if (!reason) refuse('invalid_arguments', { field: 'reason' })
  if (review.problem || decision === 'withdrawn' && review.status !== 'noncommercial') {
    refuse('invalid_state', { reason: review.problem ?? 'Only a current noncommercial review can be withdrawn.' })
  }
  const now = ctx.now(), id = crypto.randomUUID(), { context } = review
  const check = await checkDraft(ctx.db, await loadBrand(ctx.db), draftOf(row), await readPerson(ctx.db, String(row.person_id)), now, decision === 'noncommercial' ? context : undefined)
  const hold = holdOf(check, String(row.person_id))
  const state = hold ? 'held' : row.state === 'held' ? 'draft' : row.state
  // Compare the head of the decision log as well as both revisions. A repeated
  // submission cannot replace a withdrawal, even on an unchanged draft.
  const live = memberGuard(context)
  const [insert] = await ctx.db.batch([
    ctx.db.prepare(`INSERT INTO stump_answer_reviews
      (id,item_id,sequence,revision,venue_id,venue_revision,context_hash,decision,reason,reviewer_id,reviewer_revision,at)
      SELECT ?,i.id,?,i.revision,v.id,v.revision,?,?,?,p.id,p.revision,?
      FROM stump_items i JOIN stump_venues v ON v.id=i.venue_id JOIN stump_people p ON p.id=?
      WHERE i.id=? AND i.revision=? AND i.state=? AND i.hold IS ? AND i.text=? AND i.account_id IS NULL
      AND v.id=? AND v.revision=? AND ${live.sql}
      AND p.status='active' AND p.role IN ('owner','admin','editor')
      AND NOT EXISTS(SELECT 1 FROM stump_media WHERE item_id=i.id)
      AND (SELECT count(*) FROM stump_answer_reviews WHERE item_id=i.id)=?`)
      .bind(id, review.sequence + 1, review.hash, decision, reason, now, ctx.person.id,
        row.id, row.revision, row.state, row.hold, row.text, context.venue_id, context.venue_revision,
        ...live.values, review.sequence),
    ctx.db.prepare('UPDATE stump_items SET state=?,hold=?,flags=?,claims_used=?,updated_at=? WHERE id=? AND changes()=1')
      .bind(state, hold, JSON.stringify(check.flags), JSON.stringify(check.claims_used), now, row.id),
    ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,reason,at)
      SELECT ?,?,?,?,?,?,? WHERE changes()=1`).bind(crypto.randomUUID(), row.id, row.state, state, ctx.person.id,
      `Promotion review ${id} · revision ${row.revision} · ${decision}`, now),
  ])
  if (!insert!.meta.changes) refuse('revision_conflict')
  return { item_id: row.id, revision: row.revision, answer_review_id: id, decision, reason, ...checkView(check) }
}
