import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { readAccount } from '../accounts/store.ts'
import { isListedAuthor, type Finding } from '../lib/discovery/index.ts'
import { EDITORS } from '../people/roles.ts'
import { notActiveReason, readPerson } from '../people/store.ts'
import { blockedAuthors, blockRefs } from './blocks.ts'
import { loadVenues, routesFor, type Route } from './routes.ts'

export const opportunityId = { type: 'string', minLength: 1, maxLength: 80 }
export const opportunityRoutes = ['publish', 'handoff_draft', 'handoff_brief'] as const
type OpportunityRoute = typeof opportunityRoutes[number]

interface FindingRow {
  id: string; watch_id: string; title: string | null; url: string; source: string; raw: string | null; state: string
}
export const findingOf = (db: D1Database, id: string) => db.prepare('SELECT id,watch_id,title,url,source,raw,state FROM stump_findings WHERE id=?').bind(id).first<FindingRow>()

function routesOf(venues: Awaited<ReturnType<typeof loadVenues>>, row: FindingRow) {
  const finding = row.raw ? JSON.parse(row.raw) as Finding : null
  const where = finding ? routesFor(venues, finding) : { venue: null, routes: ['handoff_brief', 'dismiss'] as Route[] }
  return { finding, ...where }
}

const SELECT = `SELECT o.finding_id AS id,f.watch_id,COALESCE(h.person_id,o.owner_id) AS owner_id,p.display_name AS owner_name,
  COALESCE(h.due_at,o.due_at) AS due_at,o.route,h.id AS handoff_id,i.id AS reply_item_id,
  CASE WHEN h.ledger_id IS NOT NULL OR i.state='posted' THEN 'completed' ELSE COALESCE(h.state,i.state,'assigned') END AS state,
  COALESCE(h.ledger_id,l.id) AS ledger_id,h.route AS handoff_route
  FROM stump_opportunities o JOIN stump_findings f ON f.id=o.finding_id
  LEFT JOIN stump_handoffs h ON h.opportunity_id=o.finding_id
  LEFT JOIN stump_items i ON i.opportunity_id=o.finding_id
  LEFT JOIN stump_people p ON p.id=COALESCE(h.person_id,o.owner_id)
  LEFT JOIN stump_ledger l ON l.item_id=i.id AND l.account_id=i.account_id AND l.route='published'`

interface OpportunityRow {
  id: string; watch_id: string; owner_id: string; owner_name: string | null; due_at: number; route: OpportunityRoute
  handoff_id: string | null; reply_item_id: string | null; state: string; ledger_id: string | null; handoff_route: OpportunityRoute | null
}
const view = (row: OpportunityRow) => ({ ...row, due_at: new Date(row.due_at).toISOString() })
export type Opportunity = ReturnType<typeof view>

export async function readOpportunity(db: D1Database, id: string) {
  const row = await db.prepare(`${SELECT} WHERE o.finding_id=?`).bind(id).first<OpportunityRow>()
  return row ? view(row) : null
}

export async function opportunitiesFor(db: D1Database, ids: string[]) {
  if (!ids.length) return new Map<string, Opportunity>()
  const rows = await db.prepare(`${SELECT} WHERE o.finding_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<OpportunityRow>()
  return new Map(rows.results.map(row => [row.id, view(row)]))
}

export async function assignOpportunity(ctx: ActionContext, args: Args) {
  const id = String(args.finding_id), ownerId = String(args.owner_id), due = Date.parse(String(args.due_at)), route = String(args.route)
  if (!EDITORS.includes(ctx.person.role) && ownerId !== ctx.person.id) {
    refuse('forbidden', { field: 'owner_id', reason: 'Contributors assign opportunities to themselves.' })
  }
  const row = await findingOf(ctx.db, id)
  if (!row || row.state === 'dismissed') refuse('not_found', { finding_id: id })
  const person = await readPerson(ctx.db, ownerId)
  if (person?.status !== 'active') refuse('invalid_arguments', { field: 'owner_id', reason: notActiveReason(person) })
  if (person.role === 'viewer' || (route === 'publish' && !EDITORS.includes(person.role))) {
    refuse('person_cannot_act', { person_id: ownerId, role: person.role, reason: 'Choose someone who can work this route.' })
  }
  const current = await readOpportunity(ctx.db, id)
  if (current) return sameAssignment(current)
  if (!Number.isFinite(due) || due <= ctx.now()) refuse('invalid_arguments', { field: 'due_at', reason: 'Give a time in the future.' })
  const where = routesOf(await loadVenues(ctx.db), row)
  if (where.finding && isListedAuthor(where.finding, blockRefs(await blockedAuthors(ctx.db)))) refuse('not_found', { finding_id: id })
  if (!where.routes.includes(route as Route)) refuse('route_closed', { finding_id: id, route, reason: 'The finding does not allow this route.' })
  const result = await ctx.db.prepare(`INSERT INTO stump_opportunities(finding_id,owner_id,due_at,route,created_by,created_at)
    SELECT id,?,?,?,?,? FROM stump_findings WHERE id=? AND state<>'dismissed' ON CONFLICT(finding_id) DO NOTHING`)
    .bind(ownerId, due, route, ctx.person.id, ctx.now(), id).run()
  const saved = await readOpportunity(ctx.db, id)
  if (!saved) refuse('not_found', { finding_id: id })
  if (result.meta.changes) ctx.emit('finding.assigned', `stump://watches/${row.watch_id}/findings/${id}`, { owner_id: ownerId, route })
  return sameAssignment(saved)

  function sameAssignment(opportunity: Opportunity) {
    if (opportunity.owner_id !== ownerId || Date.parse(opportunity.due_at) !== due || opportunity.route !== route) {
      refuse('revision_conflict', { finding_id: id, reason: 'This finding already has an opportunity.' })
    }
    return opportunity
  }
}

/** Re-read the finding and route from stored records, both at classification and at execution. */
export async function workOpportunity(db: D1Database, id: string, kind: 'publish' | 'handoff') {
  const [opportunity, row, venues] = await Promise.all([readOpportunity(db, id), findingOf(db, id), loadVenues(db)])
  if (!opportunity || !row || row.state === 'dismissed') refuse('not_found', { opportunity_id: id })
  const where = routesOf(venues, row)
  if ((kind === 'publish') !== (opportunity.route === 'publish') || !where.routes.includes(opportunity.route)) {
    refuse('route_closed', { opportunity_id: id, route: opportunity.route, reason: 'The finding does not allow this work.' })
  }
  return { ...opportunity, url: row.url, source: row.source, venue: where.venue }
}

export async function opportunityReply(ctx: ActionContext, args: Args): Promise<Args> {
  const work = await workOpportunity(ctx.db, String(args.opportunity_id), 'publish')
  if (work.owner_id !== ctx.person.id) refuse('forbidden', { opportunity_id: work.id, reason: 'The assigned owner replies from a connected account.' })
  const account = await readAccount(ctx.db, String(args.account_id))
  if (!account || account.state !== 'connected' || account.network !== work.source) {
    refuse('invalid_arguments', { field: 'account_id', reason: 'Choose a connected account on the finding’s network.' })
  }
  const target = { format: 'reply', person_id: work.owner_id, venue_id: work.venue?.id }
  const mismatch = Object.entries(target).find(([key, value]) => args[key] !== undefined && args[key] !== value)
  if (mismatch) refuse('invalid_arguments', { field: mismatch[0], reason: 'Use the opportunity’s reply target.' })
  if (args.reply_to !== undefined && (args.reply_to as { url: string }).url !== work.url) {
    refuse('invalid_arguments', { field: 'reply_to', reason: 'Reply to the opportunity’s thread.' })
  }
  return { ...args, ...target, reply_to: { url: work.url } }
}

export async function checkOpportunityReply(db: D1Database, row: { opportunity_id: string | null; venue_id: string | null; person_id: string; reply_to: string | null }, network: string) {
  if (!row.opportunity_id) return
  const work = await workOpportunity(db, row.opportunity_id, 'publish')
  if (work.source !== network || work.venue?.id !== row.venue_id || work.owner_id !== row.person_id
    || (JSON.parse(row.reply_to ?? 'null') as { url?: string } | null)?.url !== work.url) {
    refuse('route_closed', { opportunity_id: work.id, reason: 'The reply must use the opportunity’s venue, owner and thread.' })
  }
}
