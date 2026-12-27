import { readAccount } from '../accounts/store.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { keepReturnReason } from '../drafting/editorial.ts'
import { CONTRIBUTORS, type Role } from '../people/roles.ts'
import { listPeople } from '../people/store.ts'
import { readItem, type FullItemRow } from '../publish/items.ts'

export type SignoffStep = { mode: 'one' | 'all' } & ({ person_ids: string[] } | { role: Role })
interface Path { id: string; steps: SignoffStep[] }
interface Review {
  id: string; account_id: string; path_id: string; revision: number; next_step: number; signed_by: string; comment: string | null
}

export interface SignoffStatus {
  account_id: string | null
  revision: number
  review_id: string | null
  state: 'off' | 'unsubmitted' | 'pending' | 'approved' | 'returned'
  next_step: number | null
  total_steps: number
  remaining: string[]
  may_submit: boolean
  may_sign: boolean
  comment: string | null
}

export async function signoffPath(db: D1Database, accountId: string | null): Promise<Path | null> {
  const row = await db.prepare('SELECT id,steps FROM stump_signoff_paths WHERE account_id=?').bind(accountId).first<{ id: string; steps: string }>()
  return row ? { id: row.id, steps: JSON.parse(row.steps) as SignoffStep[] } : null
}

export async function companyAccount(ctx: ActionContext, id: string) {
  const account = await readAccount(ctx.db, id)
  if (account?.owner_kind !== 'company') refuse('not_found', { account_id: id })
  return account
}

export async function checkedSteps(ctx: ActionContext, steps: SignoffStep[]) {
  const people = await listPeople(ctx.db)
  for (const [index, step] of steps.entries()) {
    if ('person_ids' in step && step.person_ids.some(id => !people.some(person => person.id === id && CONTRIBUTORS.includes(person.role)))) {
      refuse('invalid_arguments', { field: 'steps', step: index + 1, reason: 'Choose reviewers on the team who can work on drafts.' })
    }
  }
  return steps.map(step => 'role' in step ? { role: step.role, mode: step.mode } : { person_ids: [...step.person_ids].sort(), mode: step.mode })
}

export function sameSteps(current: SignoffStep[], proposed: unknown[]) {
  return current.length === proposed.length && current.every((step, index) => {
    const next = proposed[index] as Partial<{ mode: string; role: string; person_ids: unknown[] }> | null
    if (step.mode !== next?.mode) return false
    if ('role' in step) return step.role === next.role
    const ids = next.person_ids
    return Array.isArray(ids) && ids.length === step.person_ids.length && step.person_ids.every(id => ids.includes(id))
  })
}

/** The posts that already stand on the account's schedule. Their yes is not one of the new steps, so each is held at its time. */
export const scheduledOn = async (db: D1Database, accountId: string) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM stump_items WHERE account_id=? AND state IN ('scheduled','paused')").bind(accountId).first<{ n: number }>())!.n
export const heldForSignoff = (posts: number) => `${posts === 1 ? 'One post already stands' : `${posts} posts already stand`} on this account's schedule. New steps hold ${posts === 1 ? 'it at its time' : 'each at its time'}, until it is signed off and scheduled again.`

export async function savePath(ctx: ActionContext, accountId: string, current: Path | null, steps: SignoffStep[]) {
  if (sameSteps(current?.steps ?? [], steps)) return
  const id = crypto.randomUUID()
  const write = !current
    ? ctx.db.prepare('INSERT INTO stump_signoff_paths(account_id,id,steps) VALUES(?,?,?) ON CONFLICT DO NOTHING').bind(accountId, id, JSON.stringify(steps))
    : steps.length
      ? ctx.db.prepare('UPDATE stump_signoff_paths SET id=?,steps=? WHERE account_id=? AND id=?').bind(id, JSON.stringify(steps), accountId, current.id)
      : ctx.db.prepare('DELETE FROM stump_signoff_paths WHERE account_id=? AND id=?').bind(accountId, current.id)
  const action = steps.length ? 'signoff_path_set' : 'signoff_path_cleared'
  const [changed] = await ctx.db.batch([
    write,
    ctx.db.prepare(`INSERT INTO stump_team_history(id,action,actor_id,agent_id,detail,at)
      SELECT ?,?,?,?,?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), action, ctx.person.id, ctx.agent?.id ?? null, JSON.stringify({ account_id: accountId, steps }), ctx.now()),
  ])
  if (!changed!.meta.changes) refuse('conflict', { reason: 'The sign-off path changed. Reload and try again.' })
  ctx.emit('account.signoff_changed', `stump://accounts/${accountId}`, { enabled: steps.length > 0 })
}

const REVIEWABLE = ['draft', 'ready', 'held', 'failed', 'paused']
export const REVIEW = 'SELECT * FROM stump_item_signoff WHERE item_id=?'
const savedReview = (db: D1Database, itemId: string) => db.prepare(REVIEW).bind(itemId).first<Review>()

async function loadReview(ctx: ActionContext, args: Args) {
  const item = await readItem(ctx.db, String(args.item_id))
  if (!item) refuse('not_found', { item_id: String(args.item_id) })
  const stored = await savedReview(ctx.db, item.id)
  const accountId = typeof args.account_id === 'string' ? args.account_id : item.account_id ?? stored?.account_id ?? null
  const path = await signoffPath(ctx.db, accountId)
  const review = path && stored?.account_id === accountId && stored.path_id === path.id && stored.revision === item.revision ? stored : null
  return { item, accountId, path, review }
}

async function waitingFor(ctx: ActionContext, step: SignoffStep, signed: string[]) {
  const people = await listPeople(ctx.db)
  const required = 'role' in step ? people.filter(person => person.role === step.role && person.status === 'active').map(person => person.id) : step.person_ids
  const remaining = required.filter(id => !signed.includes(id))
  const eligible = people.filter(person => remaining.includes(person.id) && person.status === 'active' && CONTRIBUTORS.includes(person.role))
  return { remaining, eligible }
}

/** An agent may review another author's work for its sponsor, but cannot
 * provide the independent sign-off for a revision it prepared itself. */
async function preparedByAgent(ctx: ActionContext, item: FullItemRow) {
  if (!ctx.agent) return false
  return !!await ctx.db.prepare('SELECT 1 FROM stump_item_revisions WHERE item_id=? AND revision=? AND agent_id=?')
    .bind(item.id, item.revision, ctx.agent.id).first()
}

export async function reviewStatus(ctx: ActionContext, args: Args): Promise<SignoffStatus> {
  const { item, accountId, path, review } = await loadReview(ctx, args)
  const step = review && !review.comment ? path?.steps[review.next_step - 1] : null
  const waiting = step ? await waitingFor(ctx, step, JSON.parse(review!.signed_by) as string[]) : null
  const canAct = REVIEWABLE.includes(item.state)
  return {
    account_id: accountId, revision: item.revision, review_id: review?.id ?? null,
    state: !path ? 'off' : !review ? 'unsubmitted' : review.comment ? 'returned' : step ? 'pending' : 'approved',
    next_step: step ? review!.next_step : null, total_steps: path?.steps.length ?? 0,
    remaining: waiting?.eligible.map(person => person.display_name) ?? [],
    may_submit: !!path && !review && canAct && (item.person_id === ctx.person.id || ctx.person.role !== 'contributor'),
    may_sign: canAct && !!waiting?.eligible.some(person => person.id === ctx.person.id) && !await preparedByAgent(ctx, item), comment: review?.comment ?? null,
  }
}

const reviewHistory = (ctx: ActionContext, item: FullItemRow, reason: string, id = crypto.randomUUID()) =>
  ctx.db.prepare(`INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at)
    SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`)
    .bind(id, item.id, item.state, item.state, ctx.person.id, ctx.agent?.id ?? null, reason, ctx.now())

const currentItem = 'EXISTS(SELECT 1 FROM stump_items WHERE id=? AND revision=? AND state=? AND account_id IS ?)'
const currentPath = 'EXISTS(SELECT 1 FROM stump_signoff_paths WHERE account_id=? AND id=?)'
const itemGuard = (item: FullItemRow) => [item.id, item.revision, item.state, item.account_id]

function checkRevision(item: FullItemRow, revision: unknown) {
  if (item.revision !== revision) refuse('revision_conflict', { item_id: item.id, current_revision: item.revision })
  if (!REVIEWABLE.includes(item.state)) refuse('invalid_state', { item_id: item.id, state: item.state })
}

export async function submitReview(ctx: ActionContext, args: Args) {
  const { item, accountId, path, review } = await loadReview(ctx, args)
  if (item.person_id !== ctx.person.id && ctx.person.role === 'contributor') refuse('forbidden', { item_id: item.id })
  checkRevision(item, args.revision)
  if (!accountId || !path) refuse('signoff_unconfigured', { account_id: accountId, reason: 'Choose an account with a sign-off path.' })
  const account = await companyAccount(ctx, accountId)
  if (item.network && account.network !== item.network) refuse('network_mismatch', { item_network: item.network, account_network: account.network })
  if (review) return reviewStatus(ctx, args)
  const id = crypto.randomUUID()
  const [changed] = await ctx.db.batch([
    ctx.db.prepare(`INSERT INTO stump_item_signoff(item_id,account_id,path_id,revision,id)
      SELECT ?,?,?,?,? WHERE ${currentItem} AND ${currentPath}
      ON CONFLICT(item_id) DO UPDATE SET account_id=excluded.account_id,path_id=excluded.path_id,revision=excluded.revision,
        id=excluded.id,next_step=1,signed_by='[]',comment=NULL
      WHERE stump_item_signoff.path_id<>excluded.path_id OR stump_item_signoff.account_id<>excluded.account_id OR stump_item_signoff.revision<>excluded.revision`)
      .bind(item.id, accountId, path.id, item.revision, id, ...itemGuard(item), accountId, path.id),
    reviewHistory(ctx, item, `submitted revision ${item.revision} for sign-off`),
    ...await keepReturnReason(ctx.db, { ...item }),
  ])
  if (changed!.meta.changes) ctx.emit('item.submitted', `stump://items/${item.id}`, { account_id: accountId, revision: item.revision })
  const status = await reviewStatus(ctx, args)
  if (!status.review_id || status.revision !== item.revision) refuse('conflict', { reason: 'The draft or sign-off path changed. Reload and try again.' })
  return status
}

export async function decideReview(ctx: ActionContext, args: Args) {
  const { item, accountId, path, review } = await loadReview(ctx, args)
  checkRevision(item, args.revision)
  if (!path || !review || review.id !== args.review_id || review.comment) {
    refuse('conflict', { item_id: item.id, reason: 'This review changed. Reload the draft to see the current sign-off.' })
  }
  const step = path.steps[review.next_step - 1]
  if (!step || review.next_step !== args.step) refuse('signoff_out_of_order', { item_id: item.id, next_step: step ? review.next_step : null, reason: 'Sign-off steps must be completed in order.' })
  const signed = JSON.parse(review.signed_by) as string[]
  const { remaining, eligible } = await waitingFor(ctx, step, signed)
  if (!eligible.some(person => person.id === ctx.person.id)) refuse('signoff_out_of_order', {
    item_id: item.id, next_step: review.next_step, reason: 'A reviewer assigned to the current step must sign off.',
  })
  const comment = typeof args.comment === 'string' ? args.comment.trim() : null
  if (comment === '') refuse('invalid_arguments', { field: 'comment' })
  if (!comment && await preparedByAgent(ctx, item)) refuse('self_escalation', { item_id: item.id, reason: 'An agent cannot sign off its own revision.' })
  const advanced = !comment && (step.mode === 'one' || remaining.length === 1)
  const eventId = crypto.randomUUID()
  const [changed] = await ctx.db.batch([
    ctx.db.prepare(`UPDATE stump_item_signoff SET next_step=?,signed_by=?,comment=?
      WHERE item_id=? AND id=? AND next_step=? AND signed_by=? AND comment IS NULL AND ${currentItem} AND ${currentPath}
      AND EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role=?)`)
      .bind(review.next_step + Number(advanced), JSON.stringify(advanced ? [] : [...signed, ctx.person.id]), comment,
        item.id, review.id, review.next_step, review.signed_by, ...itemGuard(item), accountId, path.id, ctx.person.id, ctx.person.role),
    reviewHistory(ctx, item, comment ? `returned revision ${item.revision} for changes` : `signed off revision ${item.revision}, step ${review.next_step}`, eventId),
    ...(comment && item.account_id ? await keepReturnReason(ctx.db, { ...item }, { id: eventId, comment }) : []),
  ])
  if (!changed!.meta.changes) refuse('conflict', { reason: 'The review changed. Reload and try again.' })
  ctx.emit(comment ? 'item.returned' : 'item.signed_off', `stump://items/${item.id}`, { account_id: accountId, revision: item.revision, step: review.next_step })
  return reviewStatus(ctx, args)
}

/** The current path must have a completed review for the exact item, revision and destination. */
export const SIGNOFF_PENDING = (item: string, account: string) => `EXISTS(
  SELECT 1 FROM stump_signoff_paths path WHERE path.account_id=${account}
    AND NOT EXISTS(SELECT 1 FROM stump_item_signoff review WHERE review.item_id=${item}.id
      AND review.account_id=path.account_id AND review.path_id=path.id AND review.revision=${item}.revision
      AND review.next_step>json_array_length(path.steps) AND review.comment IS NULL))`

export async function requireSignoff(db: D1Database, item: FullItemRow, accountId: string) {
  const path = await signoffPath(db, accountId)
  if (!path) return false
  const review = await savedReview(db, item.id)
  if (review?.path_id !== path.id || review.account_id !== accountId || review.revision !== item.revision || review.next_step <= path.steps.length || review.comment) {
    refuse('signoff_required', { item_id: item.id, account_id: accountId, revision: item.revision, reason: 'Complete sign-off on this revision before scheduling.' })
  }
  return true
}
