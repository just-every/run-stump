import { usdFromMicros } from '../lib/x/charge.ts'
import { guardedWrite } from '../actions/commit.ts'
import { linkedInFor, xFor } from '../accounts/clients.ts'
import { openCredentials, readAccount } from '../accounts/store.ts'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { NOT_PAUSED } from '../items/state.ts'
import { queueGuard } from '../publish/dispatch.ts'
import { accessProblem, checkedPlan, engagementPlan, requiredScopes, uniquePost } from './engagement-plan.ts'
import { MEMBER_REQUESTS, readEngagement } from './engagement-provider.ts'

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
interface Observation {
  operation_id: string; sequence: number; started_at: number; read_at: number | null; status: string; retry_at: number | null
  metrics: string | null; requests: number; charge_micro: number | null
}
const columns = 'operation_id,sequence,started_at,read_at,status,retry_at,metrics,requests,charge_micro'
function observation(row: Observation) {
  return {
    operation_id: row.operation_id, sequence: row.sequence, started_at: iso(row.started_at), read_at: iso(row.read_at), status: row.status, retry_at: iso(row.retry_at),
    metrics: row.metrics ? JSON.parse(row.metrics) : null, requests: row.requests,
    estimated_charge_usd: row.charge_micro === null ? null : usdFromMicros(row.charge_micro),
  }
}

export async function history(args: Args, ctx: ActionContext) {
  const { post, price, blocked, collect } = await engagementPlan(ctx, args)
  const { entry_id, account_id, network, network_id } = post
  const { results } = await ctx.db.prepare(`SELECT ${columns} FROM stump_post_engagement
    WHERE entry_id=? AND account_id=? AND network_id=? AND posted_at=? AND sequence<?
    ORDER BY sequence DESC LIMIT 21`)
    .bind(entry_id, account_id, network_id, post.posted_at, args.before ?? post.sequence + 1).all<Observation>()
  return {
    entry_id, account_id, network, network_id, posted_at: iso(post.posted_at), required_scopes: requiredScopes[network],
    source: network === 'x' ? 'X Post lookup' : 'LinkedIn memberCreatorPostAnalytics TOTAL',
    observations: results.slice(0, 20).map(observation), next_before: results.length > 20 ? results[19]!.sequence : null,
    blocked_by: blocked?.status ?? null, retry_at: iso(blocked?.retry_at ?? null),
    max_requests: network === 'x' ? 1 : MEMBER_REQUESTS, post_read_usd: network === 'x' ? usdFromMicros(price) : null,
    collect: blocked ? null : collect,
  }
}

/** A month of posts on one account fits, and one call stays short: each post is a read of its own. */
export const MANY_POSTS = 25
type Named = { entry_id: string; account_id: string }

/** Every named post with its own plan, the ones that cannot be read now with the reason, and what X charges for the rest together. */
export async function manyPlan(ctx: ActionContext, args: Args) {
  const readable: Array<Awaited<ReturnType<typeof engagementPlan>>> = [], skipped: Array<Named & { reason: string; retry_at: string | null }> = []
  for (const named of args.posts as Named[]) {
    const plan = await engagementPlan(ctx, named)
    if (plan.blocked) skipped.push({ ...named, reason: plan.blocked.status, retry_at: iso(plan.blocked.retry_at) })
    else readable.push(plan)
  }
  return { readable, skipped, price: readable.reduce((sum, plan) => sum + plan.price, 0) }
}

/** Reads each post as collect does, one after another. A post this same operation has already read is not read, or paid for, again. */
export async function collectMany(args: Args, ctx: ActionContext) {
  const read: unknown[] = [], skipped: unknown[] = []
  // The authority this call was decided under holds for every read: a pause, a new policy or a withdrawal stops the rest.
  const guard = await queueGuard(ctx)
  let approvalBatch = ctx.approvalBatch
  for (const named of args.posts as Named[]) {
    const { post, blocked, collect: exact } = await engagementPlan(ctx, named)
    const done = await ctx.db.prepare(`SELECT ${columns} FROM stump_post_engagement WHERE entry_id=? AND operation_id=? AND read_at IS NOT NULL`).bind(named.entry_id, ctx.operationId).first<Observation>()
    if (done) { read.push({ ...named, network: post.network, network_id: post.network_id, posted_at: iso(post.posted_at), observation: observation(done) }); continue }
    if (blocked) { skipped.push({ ...named, reason: blocked.status, retry_at: iso(blocked.retry_at) }); continue }
    try { read.push(await collect(exact, { ...ctx, approvalBatch }, guard)) }
    catch (error) {
      // What was read before is paid for and is still told.
      if (!read.length || !(error instanceof ToolRefusal)) throw error
      skipped.push({ ...named, reason: error.code, retry_at: null })
    }
    // The approval is spent on the first read; the rest are the same decision.
    approvalBatch = undefined
  }
  return { read, skipped }
}

export async function collect(args: Args, ctx: ActionContext, decided?: Awaited<ReturnType<typeof queueGuard>>) {
  const guard = decided ?? await queueGuard(ctx)
  const { account, post, price } = await checkedPlan(ctx, args)
  const { network, network_id, account_id, entry_id, item_id } = post
  const sequence = post.sequence + 1
  // Recheck the same native authority and receipt before dispatch, after any
  // refresh, between LinkedIn requests and at the final write.
  const valid = `EXISTS(SELECT 1 FROM stump_ledger l JOIN stump_accounts a ON a.id=l.account_id
    JOIN stump_network_apps app ON app.network=l.network
    JOIN stump_item_parts p ON p.item_id=l.item_id AND p.account_id=l.account_id AND p.part=0
    WHERE l.id=? AND l.updated_at=? AND l.network_id=? AND l.state='posted' AND l.confirmation='network'
      AND p.network_id=l.network_id AND p.url=l.url AND ${uniquePost}
      AND a.id=? AND a.state='connected' AND a.revision=? AND a.credentials=? AND app.revision=?
      AND ${NOT_PAUSED('l')} AND ${guard.sql})`
  let sealed = account.credentials
  const values = () => [entry_id, post.updated_at, network_id, account_id, account.revision, sealed, post.app_revision, ...guard.values]
  const current = async () => !!await guardedWrite(ctx, `SELECT 1 WHERE ${valid}`, ...values()).first()
  const insert = guardedWrite(ctx, `INSERT OR IGNORE INTO stump_post_engagement
    (entry_id,sequence,account_id,account_revision,network,network_id,posted_at,started_at,operation_id)
    SELECT ?,?,?,?,?,?,?,?,? WHERE ${valid}
    AND NOT EXISTS(SELECT 1 FROM stump_post_engagement WHERE account_id=? AND retry_at>?)`, entry_id, sequence, account_id, account.revision, network, network_id, post.posted_at,
    ctx.now(), ctx.operationId, ...values(), account_id, ctx.now())
  // Claim the operation under the original Business authority before any paid read.
  const claim = ctx.approvalBatch ? (await ctx.approvalBatch(insert))[0]! : await insert.run()
  if (!claim.meta.changes) refuse('revision_conflict', { entry_id })

  const read = async () => {
    const opened = network === 'x' ? await xFor(ctx.env, ctx.db, account, ctx.now) : await linkedInFor(ctx.env, ctx.db, account, ctx.now)
    if (!opened.ok) return 'access_unavailable'
    const live = await readAccount(ctx.db, account_id)
    if (!live || live.revision !== account.revision) return 'stale'
    sealed = live.credentials
    const credentials = await openCredentials(ctx.env, live)
    const problem = accessProblem(live, credentials, ctx.now())
    if (problem) return problem
    if ((credentials?.network !== 'x' && credentials?.network !== 'linkedin')
      || credentials.tokens.accessToken !== opened.client.accessToken) return 'stale'
    return readEngagement(ctx, { ...post, author: account.network_user_id! }, opened.client.accessToken, current)
  }
  const result = await read().catch(() => 'network_error')
  const reading = typeof result === 'string' ? { status: result, metrics: null, retry_at: null, returned: false, requests: 0 } : result
  const charge = reading.returned ? price : null
  const at = ctx.now()
  const statements = [
    ctx.db.prepare(`UPDATE stump_post_engagement SET read_at=?,requests=?,charge_micro=?,retry_at=?,
      status=CASE WHEN ${valid} THEN ? ELSE 'stale' END,metrics=CASE WHEN ${valid} THEN ? END
      WHERE entry_id=? AND sequence=? AND read_at IS NULL RETURNING ${columns}`)
      .bind(at, reading.requests, charge, reading.retry_at, ...values(), reading.status, ...values(),
        reading.metrics && JSON.stringify(reading.metrics), entry_id, sequence),
  ]
  if (reading.returned || network === 'linkedin' && reading.requests) {
    statements.push(ctx.db.prepare(`INSERT INTO stump_network_calls(id,network,account_id,item_id,act,units,usd_micro,at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`).bind(crypto.randomUUID(), network, account_id, item_id,
      network === 'x' ? 'read' : 'member_analytics', reading.requests, charge ?? 0, at))
  }
  const [saved] = await ctx.db.batch<Observation>(statements)
  const row = saved!.results[0]!
  ctx.emit('ledger.engagement', `stump://ledger/${entry_id}`, { sequence, status: row.status })
  return { entry_id, account_id, network, network_id, posted_at: iso(post.posted_at), observation: observation(row) }
}
