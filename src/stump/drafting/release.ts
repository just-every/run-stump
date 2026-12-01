import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { readAccount } from '../accounts/store.ts'
import { releaseBrief, releaseDue } from '../handoffs/brief.ts'
import { ruleHold } from '../handoffs/holds.ts'
import { onVenue } from '../handoffs/link.ts'
import { readPerson } from '../people/store.ts'
import { nextOpen } from '../publish/slots.ts'
import { sharedLimitHold } from '../venues/limits.ts'
import { eligibility, handoffEligibility, type MemberRow } from '../venues/members.ts'
import { readVenue, rulesOf, type VenueRow } from '../venues/model.ts'
import { routesFor } from '../venues/rules.ts'
import { loadBrand } from './check.ts'
import { insertItems } from './items.ts'
import { parse } from './records.ts'
import type { Flag } from './view.ts'
import { screen, sourceItems } from './write.ts'

interface PlanRow {
  id: string; source_url: string; source_title: string | null; product_id: string | null
  drafts: string[]; handoffs: Proposal[]; skipped: Skipped[]
}

interface Proposal { venue_id: string; person_id: string; due_at: string; thread_url: string | null }
interface Skipped { venue_id: string; venue: string; reason: string; next_open_at?: string | null }
type HandoffView = Omit<Proposal, 'person_id'> & { venue: string; person_id: string | null; person: string | null; handoff_id: string | null; state: string | null }
const DAY = 86_400_000
const REVIEWABLE = ['draft', 'ready', 'held', 'failed']

export function releaseUrl(value: unknown) {
  let url: URL
  try { url = new URL(String(value).trim()) } catch { return refuse('invalid_arguments', { field: 'source_url' }) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) refuse('invalid_arguments', { field: 'source_url' })
  return url.href
}

export async function existingPlan(db: D1Database, source: string) {
  return db.prepare('SELECT id FROM stump_release_plans WHERE source_url=?').bind(source).first<{ id: string }>()
}

export async function releaseList(db: D1Database) {
  const { results } = await db.prepare('SELECT id,source_url,source_title FROM stump_release_plans ORDER BY created_at DESC,id LIMIT 50')
    .all<Pick<PlanRow, 'id' | 'source_url' | 'source_title'>>()
  return { items: results }
}

export async function releaseView(ctx: ActionContext, id: string) {
  const row = await ctx.db.prepare('SELECT * FROM stump_release_plans WHERE id=?').bind(id)
    .first<Omit<PlanRow, 'drafts' | 'handoffs' | 'skipped'> & { drafts: string; handoffs: string; skipped: string }>()
  if (!row) refuse('not_found', { plan_id: id })
  const [drafts, handoffs] = await ctx.db.batch([
    ctx.db.prepare(`SELECT i.id,i.account_id,i.network,i.revision,i.state,i.text,i.parts,i.flags,i.claims_used,i.scheduled_at,
      a.handle,a.display_name,a.state AS account_state
      FROM json_each(?) j JOIN stump_items i ON i.id=j.value LEFT JOIN stump_accounts a ON a.id=i.account_id ORDER BY j.key`).bind(row.drafts),
    ctx.db.prepare(`SELECT v.id AS venue_id,v.name AS venue,p.id AS person_id,p.display_name AS person,
      COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',h.due_at/1000.0,'unixepoch'),json_extract(j.value,'$.due_at')) AS due_at,
      json_extract(j.value,'$.thread_url') AS thread_url,
      h.id AS handoff_id,h.state
      FROM json_each(?) j JOIN stump_venues v ON v.id=json_extract(j.value,'$.venue_id')
      LEFT JOIN stump_handoffs h ON h.release_plan_id=?2 AND h.venue_id=v.id
      LEFT JOIN stump_people p ON p.id=COALESCE(h.person_id,json_extract(j.value,'$.person_id')) AND p.status='active'
      ORDER BY j.key`).bind(row.handoffs, row.id),
  ])
  const items = drafts!.results as Array<{ id: string; account_id: string | null; network: string; handle: string | null; display_name: string | null; account_state: string | null
    revision: number; state: string; text: string | null; parts: string | null; flags: string; claims_used: string; scheduled_at: number | null }>
  const proposals = handoffs!.results as HandoffView[]
  const brand = proposals.some(handoff => !handoff.handoff_id) ? await loadBrand(ctx.db) : null
  const product = brand?.products.find(entry => entry.id === row.product_id)
  const now = ctx.now()
  return {
    id, source_url: row.source_url, source_title: row.source_title, product_id: row.product_id,
    drafts: await Promise.all(items.map(async ({ parts, text, flags, claims_used, scheduled_at, account_state, ...item }) => {
      const at = item.account_id && account_state === 'connected' && REVIEWABLE.includes(item.state)
        ? await nextOpen(ctx.db, item.account_id, now + 60_000, item.id) : null
      return { ...item, text: parse<string[] | null>(parts, null)?.join('\n\n') ?? text ?? '', flags: parse<Flag[]>(flags, []),
        claims_used: parse<string[]>(claims_used, []),
        proposed_at: at === null ? null : new Date(at).toISOString(), scheduled_at: scheduled_at === null ? null : new Date(scheduled_at).toISOString() }
    })),
    handoffs: await Promise.all(proposals.map(async handoff => {
      if (handoff.handoff_id) return { ...handoff, brief: null, blocked: null }
      const venue = await readVenue(ctx.db, handoff.venue_id)
      const person = handoff.person_id ? await readPerson(ctx.db, handoff.person_id) : null
      if (!venue || !brand || !product) return { ...handoff, brief: null, blocked: 'The venue or release product is unavailable.' }
      if (!person || person.role === 'viewer' || !(await handoffEligibility(ctx.db, venue, person.id, now)).eligible) {
        return { ...handoff, brief: null, blocked: 'The named member no longer meets this venue’s gates.' }
      }
      const brief = releaseBrief(venue, person, product, brand, now, row.source_url)
      const rule = releaseVenueReason(venue, handoff.thread_url)
      const full = rule ? null : await sharedLimitHold(ctx.db, venue, now, null)
      if (rule || full) return { ...handoff, brief, blocked: rule ?? full!.reason }
      const due = await releaseDue(ctx.db, venue, Date.parse(handoff.due_at), now)
      if (due === null) return { ...handoff, brief, blocked: 'No opening was found for this venue.' }
      return { ...handoff, due_at: new Date(due).toISOString(), brief, blocked: null }
    })),
    skipped: JSON.parse(row.skipped) as Skipped[],
  }
}

export type ReleasePlan = Awaited<ReturnType<typeof releaseView>>

/** Release plans draft only for the installation's connected company accounts. */
export async function releaseTargets(ctx: ActionContext, args: Args) {
  const accounts = [...new Set(args.account_ids as string[])]
  const targets = await Promise.all(accounts.map(async accountId => {
    const account = await readAccount(ctx.db, accountId)
    if (account?.owner_kind !== 'company' || account.state !== 'connected') {
      refuse('invalid_arguments', { field: 'account_ids', account_id: accountId, reason: 'Choose connected company accounts.' })
    }
    return { account_id: accountId, format: account.network === 'x' ? 'thread' : 'post' }
  }))
  const request = { product_id: args.product_id, source_url: releaseUrl(args.source_url), targets }
  await screen(ctx, request, 'from_source')
  return request
}

function releaseVenueReason(venue: VenueRow, thread: string | null) {
  const routes = routesFor(venue)
  if (!routes.routes.length) return routes.reasons[0]!.because
  if (venue.status === 'hold') return 'This venue is on hold.'
  if (routes.routes.includes('publish')) return 'This venue takes direct posts from a connected account.'
  if (rulesOf(venue).posting?.value !== 'members_only') return 'There is no recorded rule for member posting.'
  if (thread) {
    let valid = false
    try {
      const url = new URL(thread)
      valid = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && onVenue(venue, url)
    } catch { /* The plan shows why the malformed thread cannot be used. */ }
    if (!valid) return 'The recorded promotion thread is outside this venue.'
  }
  return ruleHold(venue, { draft_text: null, thread_url: thread })?.reason ?? null
}

async function releaseVenues(ctx: ActionContext, productId: string) {
  const now = ctx.now(), due = now + DAY
  const venues = (await ctx.db.prepare(`SELECT v.* FROM stump_venue_products vp JOIN stump_venues v ON v.id=vp.venue_id
    WHERE vp.product_id=? ORDER BY vp.fit DESC,v.priority DESC,v.name,v.id`).bind(productId).all<VenueRow>()).results
  const handoffs: Proposal[] = [], skipped: Skipped[] = []
  for (const venue of venues) {
    const skip = (reason: string, next_open_at?: string | null) => skipped.push({
      venue_id: venue.id, venue: venue.name, reason, ...(next_open_at === undefined ? {} : { next_open_at }),
    })
    const thread = rulesOf(venue).self_promotion?.thread_url ?? null
    const rule = releaseVenueReason(venue, thread)
    if (rule) { skip(rule); continue }
    const full = await sharedLimitHold(ctx.db, venue, now, null)
    if (full) { skip(full.reason, full.next_open_at); continue }
    const members = (await ctx.db.prepare(`SELECT m.* FROM stump_venue_members m JOIN stump_people p ON p.id=m.person_id
      WHERE m.venue_id=? AND p.status='active' AND p.role<>'viewer'
      ORDER BY (SELECT MAX(h.created_at) FROM stump_handoffs h WHERE h.person_id=m.person_id AND h.venue_id=m.venue_id),m.person_id`)
      .bind(venue.id).all<MemberRow>()).results
    const member = members.find(candidate => eligibility(venue, candidate.person_id, candidate, now).eligible)
    if (!member) { skip('No active member meets this venue’s gates.'); continue }
    const opening = await releaseDue(ctx.db, venue, due, now)
    if (opening === null) { skip('No opening was found for this venue.'); continue }
    handoffs.push({ venue_id: venue.id, person_id: member.person_id, due_at: new Date(opening).toISOString(), thread_url: thread })
  }
  return { handoffs, skipped }
}

export async function createRelease(ctx: ActionContext, args: Args) {
  const url = releaseUrl(args.source_url)
  const existing = await existingPlan(ctx.db, url)
  if (existing) return releaseView(ctx, existing.id)

  const request = await releaseTargets(ctx, args)
  const { drafts, source } = await sourceItems(ctx, request)
  const { handoffs, skipped } = await releaseVenues(ctx, String(args.product_id))
  const id = crypto.randomUUID()
  try {
    await insertItems(ctx, drafts, [
      ctx.db.prepare('INSERT INTO stump_release_plans(id,source_url,source_title,product_id,drafts,handoffs,skipped,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .bind(id, source.url, source.title, args.product_id, JSON.stringify(drafts.map(draft => draft.id)), JSON.stringify(handoffs), JSON.stringify(skipped), ctx.now()),
    ])
  } catch (error) {
    // Another request for this URL may have won while the provider was drafting.
    const winner = await existingPlan(ctx.db, url)
    if (winner) return releaseView(ctx, winner.id)
    throw error
  }
  return releaseView(ctx, id)
}
