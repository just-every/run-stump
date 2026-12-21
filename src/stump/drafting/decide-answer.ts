import { commitEffect, guardedWrite } from '../actions/commit.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { variantReservation } from '../venues/limits.ts'
import { readPerson } from '../people/store.ts'
import { checkDraft, checkView, loadBrand } from './check.ts'
import { draftOf, holdOf, readItem, reviewForRow } from './items.ts'
import { answerStatus, decisionHash, liveReviewer, memberGuard } from './answer.ts'

export async function inspectAnswer(args: Args, ctx: ActionContext) {
  const row = await readItem(ctx, args.item_id), review = await reviewForRow(ctx, row)
  if (!review) return { review: null }
  const { context, fingerprint, problem } = review
  const reserved = await ctx.db.prepare(`${variantReservation} LIMIT 1`).bind(row.id, row.id).first<{ id: string }>()
  const history = await ctx.db.prepare(`SELECT id,revision,decision,reason,reviewer_id,agent_id,agent_name,at
    FROM stump_answer_reviews WHERE item_id=? AND sequence<=? ORDER BY sequence DESC LIMIT 20`)
    .bind(row.id, review.sequence).all<{ id: string; revision: number; decision: string; reason: string; reviewer_id: string; agent_id: string | null; agent_name: string | null; at: number }>()
  return { review: { ...answerStatus(review), context, fingerprint, problem, handoff_id: reserved?.id ?? null,
    history: history.results.map(entry => ({ ...entry, at: new Date(entry.at).toISOString() })) } }
}

// Validate before queuing an approval and again when applying the decision.
export async function prepareDecision(args: Args, ctx: ActionContext) {
  const agent = ctx.agent?.id ?? null
  if (ctx.door !== 'person' && !agent) refuse('forbidden')
  const row = await readItem(ctx, args.item_id), review = await reviewForRow(ctx, row)
  if (!review || review.fingerprint !== args.fingerprint || row.revision !== args.revision) {
    refuse('revision_conflict', { reason: 'Reload the exact answer, member and venue rules before deciding.' })
  }
  if (agent) {
    if (!review.authors) refuse('revision_conflict')
    if (review.authors.includes(agent)) refuse('self_escalation', { item_id: row.id, reason: 'A different reviewer must decide this answer.' })
  }
  const reason = String(args.reason).trim(), decision = String(args.decision)
  if (!reason) refuse('invalid_arguments', { field: 'reason' })
  if (review.problem || decision === 'withdrawn' && review.status !== 'noncommercial') {
    refuse('invalid_state', { reason: review.problem ?? 'Only a current noncommercial review can be withdrawn.' })
  }
  return { agent, row, review, reason, decision }
}

export async function decideAnswer(args: Args, ctx: ActionContext) {
  const { agent, row, review, reason, decision } = await prepareDecision(args, ctx)
  const now = ctx.now(), id = crypto.randomUUID(), { context } = review
  const check = await checkDraft(ctx.db, await loadBrand(ctx.db), draftOf(row), await readPerson(ctx.db, String(row.person_id)), now, decision === 'noncommercial' ? context : undefined)
  const hold = holdOf(check, String(row.person_id))
  const state = hold ? 'held' : row.state === 'held' ? 'draft' : row.state
  // Compare the head of the decision log as well as both revisions. A repeated
  // submission cannot replace a withdrawal, even on an unchanged draft.
  const live = memberGuard(context)
  const [insert] = await commitEffect(ctx, [
    guardedWrite(ctx, `WITH r(reviewer_id,agent_id,agent_name,consent_id) AS (VALUES(?,?,?,?))
      INSERT INTO stump_answer_reviews
      (id,item_id,sequence,revision,venue_id,venue_revision,context_hash,decision,reason,reviewer_id,reviewer_revision,at,agent_id,agent_name,consent_id)
      SELECT ?,i.id,?,i.revision,v.id,v.revision,?,?,?,p.id,p.revision,?,r.agent_id,r.agent_name,r.consent_id
      FROM r CROSS JOIN stump_items i JOIN stump_venues v ON v.id=i.venue_id JOIN stump_people p ON p.id=r.reviewer_id
      WHERE ${liveReviewer} AND i.id=? AND i.revision=? AND i.state=? AND i.hold IS ? AND i.text=? AND i.account_id IS NULL
      AND i.person_id=? AND i.product_id=? AND i.reply_to IS ? AND i.options IS ? AND i.sources IS ?
      AND v.id=? AND v.revision=? AND ${live.sql}
      AND p.status='active' AND p.role IN ('owner','admin','editor')
      AND NOT EXISTS(SELECT 1 FROM stump_media WHERE item_id=i.id)
      AND (SELECT count(*) FROM stump_answer_reviews WHERE item_id=i.id)=?`,
        ctx.person.id, agent, ctx.agent?.name ?? null, ctx.consent ?? null,
        id, review.sequence + 1, decisionHash(review.hash, agent), decision, reason, now,
        row.id, row.revision, row.state, row.hold, row.text, row.person_id, row.product_id, row.reply_to, row.options, row.sources,
        context.venue_id, context.venue_revision,
        ...live.values, review.sequence),
    ctx.db.prepare('UPDATE stump_items SET state=?,hold=?,flags=?,claims_used=?,updated_at=? WHERE id=? AND changes()=1')
      .bind(state, hold, JSON.stringify(check.flags), JSON.stringify(check.claims_used), now, row.id),
    ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`).bind(crypto.randomUUID(), row.id, row.state, state, ctx.person.id, agent,
      `Promotion review ${id} · revision ${row.revision} · ${decision} · ${reason}`, now),
  ])
  if (!insert!.meta.changes) refuse('revision_conflict')
  return { item_id: row.id, revision: row.revision, answer_review_id: id, decision, reason, ...checkView(check) }
}
