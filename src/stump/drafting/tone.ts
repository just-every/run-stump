import { commitEffect, guardedWrite } from '../actions/commit.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { variantReservation } from '../venues/limits.ts'
import { iso, localPost, type Row } from './records.ts'

export type ToneStatus = 'pending' | 'changes_requested' | 'approved' | 'released' | 'stale'

// No request means the ordinary path. Once requested, only an explicit
// release of this exact revision counts, even after a restore of the words.
export const toneStatus = (item: 'i' | 'stump_items') => `(SELECT CASE
  WHEN t.revision<>${item}.revision THEN 'stale'
  WHEN t.released_at IS NOT NULL THEN 'released'
  ELSE COALESCE(t.decision,'pending') END
  FROM stump_tone_reviews t WHERE t.item_id=${item}.id ORDER BY t.revision DESC LIMIT 1)`

export const TONE_CLEAR = `COALESCE(${toneStatus('stump_items')},'released')='released'`

export function requireToneRelease(item: { id?: unknown; revision?: unknown; tone_status?: unknown }) {
  const status = item.tone_status
  if (status && status !== 'released') refuse('held', {
    item_id: item.id, revision: item.revision, rule: 'tone_review', tone_status: status,
    reason: status === 'approved' ? 'Tone approved. An editor must release this revision in Compose.'
      : status === 'stale' ? 'The draft changed. Request a new tone review in Compose.'
      : status === 'changes_requested' ? 'Revise the wording and request another tone review in Compose.'
      : 'Waiting for an independent editor to review the tone in Compose.',
  })
}

/** Read the exact copy only for requested revisions, alongside the usual revision list. */
export function reviewedRevisions(db: D1Database, id: string) {
  return db.prepare(`SELECT r.revision,r.saved_by,r.agent_id,r.at,CASE WHEN t.id IS NOT NULL THEN r.text END AS text,
    t.id,t.requested_by,t.agent_id AS request_agent_id,t.requested_at,t.reviewer_id,t.decision,t.comment,t.decided_at,t.released_by,t.released_at
    FROM stump_item_revisions r LEFT JOIN stump_tone_reviews t ON t.item_id=r.item_id AND t.revision=r.revision
    WHERE r.item_id=? ORDER BY r.revision`).bind(id)
}

export function toneRecord(row: Row) {
  return {
    id: String(row.id), revision: Number(row.revision), text: String(row.text), saved_by: String(row.saved_by),
    requested_by: String(row.requested_by), agent_id: row.request_agent_id as string | null, requested_at: iso(row.requested_at),
    reviewer_id: row.reviewer_id as string | null, decision: row.decision as 'approved' | 'changes_requested' | null,
    comment: row.comment as string | null, decided_at: iso(row.decided_at),
    released_by: row.released_by as string | null, released_at: iso(row.released_at),
  }
}
export type ToneReview = ReturnType<typeof toneRecord>

const insert = 'INSERT INTO stump_tone_reviews(item_id,revision,id,requested_by,agent_id,requested_at)'
const requestValues = (ctx: ActionContext, id: unknown, revision: unknown) =>
  [id, revision, crypto.randomUUID(), ctx.person.id, ctx.agent?.id ?? null, ctx.now()]

/** Part of the original draft batch, before any other request can see it. */
export function firstToneReview(ctx: ActionContext, id: string) {
  return ctx.db.prepare(`${insert} VALUES(?,?,?,?,?,?)`).bind(...requestValues(ctx, id, 1))
}

/** Review is independent of venue holds, queue reservations and account sign-off. */
export async function changeToneReview(ctx: ActionContext, item: Row, args: Args) {
  if (item.revision !== args.revision) refuse('revision_conflict', { current_revision: item.revision })
  if (!localPost(item) || !['draft', 'held', 'ready'].includes(String(item.state)))
    refuse('not_editable', { item_id: item.id, state: item.state, reason: 'Choose a standalone draft post without an account.' })
  const now = ctx.now()
  // Preparing a job checks the review in its INSERT. Check for that same
  // reservation here so competing requests can never commit both effects.
  const current = `EXISTS(SELECT 1 FROM stump_items i JOIN stump_item_revisions r ON r.item_id=i.id AND r.revision=i.revision
    WHERE i.id=? AND i.revision=? AND i.state=? AND i.account_id IS NULL AND i.text=r.text)
    AND NOT EXISTS(${variantReservation})`
  const values = [item.id, item.revision, item.state, item.id, item.id]
  let write: D1PreparedStatement
  if (args.action === 'request_tone_review') {
    write = guardedWrite(ctx, `${insert} SELECT ?,?,?,?,?,? WHERE ${current}
      AND NOT EXISTS(SELECT 1 FROM stump_tone_reviews WHERE item_id=? AND revision=?)`,
      ...requestValues(ctx, item.id, item.revision), ...values, item.id, item.revision)
  } else {
    const match = `item_id=? AND revision=? AND id=? AND ${current}`
    const bound = [item.id, item.revision, args.review_id, ...values]
    if (args.action === 'decide_tone') {
      const comment = String(args.comment).trim()
      if (!comment) refuse('invalid_arguments', { field: 'comment', reason: 'Explain your tone decision.' })
      const review = await ctx.db.prepare(`SELECT t.requested_by,r.saved_by FROM stump_tone_reviews t JOIN stump_item_revisions r
        ON r.item_id=t.item_id AND r.revision=t.revision WHERE t.id=? AND t.item_id=? AND t.revision=?`)
        .bind(args.review_id, item.id, item.revision).first()
      if (review && [review.requested_by, review.saved_by].includes(ctx.person.id))
        refuse('forbidden', { reason: 'Another editor must review this revision.' })
      write = guardedWrite(ctx, `UPDATE stump_tone_reviews SET reviewer_id=?,decision=?,comment=?,decided_at=?
        WHERE ${match} AND decision IS NULL`, ctx.person.id, args.decision, comment, now, ...bound)
    } else if (args.action === 'release_tone') {
      if (item.tone_status !== 'approved') refuse('revision_conflict', {
        item_id: item.id, reason: 'Only a current revision with an independent approval can be released.',
      })
      write = guardedWrite(ctx, `UPDATE stump_tone_reviews SET released_by=?,released_at=?
        WHERE ${match} AND decision='approved' AND released_at IS NULL`, ctx.person.id, now, ...bound)
    } else refuse('invalid_arguments', { field: 'action' })
  }
  const [written] = await commitEffect(ctx, [
    write,
    ctx.db.prepare('UPDATE stump_items SET updated_at=? WHERE id=? AND changes()=1').bind(now, item.id),
  ])
  if (!written!.meta.changes) refuse('revision_conflict', {
    item_id: item.id, reason: 'Check the current draft, tone decision and any existing hand-off in Compose.',
  })
}
