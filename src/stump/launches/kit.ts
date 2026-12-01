import { readAccount } from '../accounts/store.ts'
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { insertItems, mayWrite } from '../drafting/items.ts'
import { ruleHold, ruleHoldJson } from '../handoffs/holds.ts'
import { handoffOrRefuse, history, move, type HandoffRow } from '../handoffs/model.ts'
import { refreshed } from '../handoffs/refresh.ts'
import { one } from '../handoffs/view.ts'
import { bannedAct, screenDraftForVenue } from '../lib/claims/index.ts'
import { extractUrls } from '../lib/text/index.ts'
import { EDITORS } from '../people/roles.ts'
import { notActiveReason, readPerson } from '../people/store.ts'
import { placeKey, type VenueRow } from '../venues/model.ts'
import { PRODUCT_HUNT_FIELDS, PRODUCT_HUNT_GUIDE, PRODUCT_HUNT_HOME, productHuntLaunchUrl, type ProductHuntKit } from './product-hunt.ts'

export const LAUNCH_TOOL = 'stump.launches.kit'
const PLATFORM = 'producthunt'
const builtInVenueId = 'stump-venue-product-hunt'
const venueRules = JSON.stringify({ posting: { value: 'members_only', source_url: PRODUCT_HUNT_GUIDE, read_at: '2026-10-30', sourced: true } })

function nonblank(value: string, field: string) {
  const clean = value.trim()
  if (!clean) refuse('invalid_arguments', { field, reason: 'Fill in ' + field.replace(/_/g, ' ') + '.' })
  return clean
}

function kitUrl(value: string, field: string, label: string) {
  const clean = nonblank(value, field)
  const address = extractUrls(clean, { bare: false }).find(link => link.url === clean)
  if (!address || !/^https:\/\//i.test(clean)) {
    refuse('invalid_arguments', { field, reason: `Give ${label} a full HTTPS address.`, source: PRODUCT_HUNT_FIELDS })
  }
  const url = new URL(clean)
  if (url.username || url.password) refuse('invalid_arguments', { field, reason: `Remove the credentials from ${label}'s address.` })
  return clean
}

export async function screenText(ctx: ActionContext, action: string, field: string, text: string) {
  const finding = screenDraftForVenue(text, PLATFORM)[0]
  if (!finding) return
  const act = bannedAct(finding.act)
  await refuseAct(ctx, LAUNCH_TOOL, action, { rule: 'D-4', source: act.source_url, read_at: act.read_at },
    { field, act: act.id, reason: act.rule })
}

export async function readKit(ctx: ActionContext, args: Args) {
  const input = args.kit as ProductHuntKit
  if (!input.product_url || !input.logo_url) {
    const field = !input.product_url ? 'product_url' : 'logo_url'
    refuse('invalid_arguments', { field, reason: `Add the ${field === 'product_url' ? 'product link' : 'logo link'} required by Product Hunt.`, source: PRODUCT_HUNT_FIELDS })
  }
  const kit: ProductHuntKit = {
    product_url: kitUrl(input.product_url, 'product_url', 'the product'),
    logo_url: kitUrl(input.logo_url, 'logo_url', 'the logo'),
    name: nonblank(input.name, 'name'),
    tagline: nonblank(input.tagline, 'tagline'),
    description: nonblank(input.description, 'description'),
    gallery: input.gallery.map((image, index) => ({ url: kitUrl(image.url, 'gallery', `gallery image ${index + 1}`), alt_text: nonblank(image.alt_text, 'alt_text') })),
    topics: [...new Set(input.topics.map(topic => {
      if (/[\r\n]/.test(topic.trim())) refuse('invalid_arguments', { field: 'topics', reason: 'Put each topic on one line.' })
      return nonblank(topic, 'topics')
    }))],
    maker_comment: nonblank(input.maker_comment, 'maker_comment'),
  }
  for (const field of ['name', 'tagline', 'description', 'maker_comment'] as const) await screenText(ctx, String(args.action), field, kit[field])
  for (const topic of kit.topics) await screenText(ctx, String(args.action), 'topics', topic)
  for (const image of kit.gallery) await screenText(ctx, String(args.action), 'alt_text', image.alt_text)
  return kit
}

async function maker(ctx: ActionContext, id: string) {
  const person = await readPerson(ctx.db, id)
  if (!person || person.status !== 'active' || person.role === 'viewer') {
    const account = person ? null : await readAccount(ctx.db, id)
    const reason = account?.owner_kind === 'company' ? 'Product Hunt requires a maker to use their own personal account. Choose a person on the team.'
      : person?.role === 'viewer' ? 'Choose a team member who can post.' : notActiveReason(person)
    return refuseAct(ctx, LAUNCH_TOOL, 'prepare', { rule: 'D-1', source: PRODUCT_HUNT_GUIDE }, { field: 'person_id', reason })
  }
  mayWrite(ctx, person.id)
  return person
}

export async function plan(ctx: ActionContext, args: Args) {
  const kit = await readKit(ctx, args)
  const person = await maker(ctx, String(args.person_id))
  const due = args.due_at === undefined ? null : Date.parse(String(args.due_at))
  if (due !== null && (!Number.isFinite(due) || due <= ctx.now())) refuse('invalid_arguments', { field: 'due_at', reason: 'Give a reminder time in the future.' })
  return { kit, person, due }
}

export async function prepare(args: Args, ctx: ActionContext) {
  const { kit, person, due } = await plan(ctx, args)
  const now = ctx.now(), id = crypto.randomUUID(), urlKey = placeKey(PRODUCT_HUNT_HOME, 'Product Hunt')
  const venue = await ctx.db.prepare('SELECT * FROM stump_venues WHERE id=?1 OR url_key=?2 ORDER BY archived, id=?1 DESC, id LIMIT 1')
    .bind(builtInVenueId, urlKey).first<VenueRow>()
  const venueId = venue?.id ?? builtInVenueId
  const hold = venue ? ruleHold(venue, { draft_text: null, thread_url: null }) : null
  const state = hold ? 'held' : 'open'
  const rules = venue?.rules ?? venueRules
  await ctx.db.batch([
    ...(!venue ? [ctx.db.prepare(`INSERT INTO stump_venues(id,kind,name,url,url_key,platform,status,rules,created_by,created_at,updated_at)
        VALUES(?,'launch','Product Hunt',?,?,'producthunt','ready',?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .bind(venueId, PRODUCT_HUNT_HOME, urlKey, rules, ctx.person.id, now, now)] : []),
    ctx.db.prepare(`INSERT INTO stump_handoffs(id,venue_id,person_id,state,due_at,rules,hold,route,launch_kit,created_by,created_at,updated_at,agent)
      VALUES(?,?,?,?,?,?,?,'handoff_brief',?,?,?,?,?)`)
      .bind(id, venueId, person.id, state, due, rules, hold ? ruleHoldJson(hold, now) : null, JSON.stringify(kit), ctx.person.id, now, now,
        ctx.agent ? JSON.stringify({ id: ctx.agent.id, name: ctx.agent.name }) : null),
    history(ctx, id, 'prepared', null, state, { provider: 'Product Hunt', step: 'a maker schedules the launch' }),
  ])
  ctx.emit('handoff.prepared', `stump://handoffs/${id}`, { person_id: person.id, venue_id: venueId })
  return one(ctx, id)
}

export async function launchHandoff(ctx: ActionContext, id: unknown): Promise<HandoffRow> {
  const row = await handoffOrRefuse(ctx, id)
  if (!row.launch_kit) refuse('not_found', { handoff_id: String(id) })
  return row
}

export async function edit(args: Args, ctx: ActionContext) {
  const row = await launchHandoff(ctx, args.handoff_id)
  if (row.person_id !== ctx.person.id && !EDITORS.includes(ctx.person.role)) refuse('forbidden', { handoff_id: row.id })
  const [current] = await refreshed(ctx, [row])
  if (!current || !['open', 'held'].includes(current.state)) refuse('not_editable', { handoff_id: row.id, state: current?.state ?? row.state })
  // An automatic status change also advances the revision.
  if (current.revision !== row.revision) refuse('revision_conflict', { current_revision: current.revision })
  const kit = await readKit(ctx, args)
  const [updated] = await ctx.db.batch(move(ctx, row, row.state, 'edited', { launch_kit: JSON.stringify(kit) }))
  if (!updated?.meta.changes) refuse('revision_conflict', { handoff_id: row.id })
  ctx.emit('handoff.changed', `stump://handoffs/${row.id}`)
  return one(ctx, row.id)
}

export async function announcement(args: Args, ctx: ActionContext) {
  const row = await launchHandoff(ctx, args.handoff_id)
  const url = row.url && productHuntLaunchUrl(row.url)
  if (row.state !== 'posted' || !url) refuse('handoff_not_open', { handoff_id: row.id, reason: 'The maker must record the public launch link first.' })
  const account = args.account_id === undefined ? null : await readAccount(ctx.db, String(args.account_id))
  if (args.account_id !== undefined && (!account || account.owner_kind !== 'company' || account.state !== 'connected')) {
    refuse('invalid_arguments', { field: 'account_id', reason: 'Choose a connected company account.' })
  }
  const kit = JSON.parse(row.launch_kit!) as ProductHuntKit
  const body = typeof args.text === 'string' ? nonblank(args.text, 'text') : `${kit.name} is live on Product Hunt. Take a look and tell us what you think.`
  await screenText(ctx, 'announcement', 'text', body)
  const text = extractUrls(body, { bare: false }).some(link => link.url === url) ? body : `${body}\n\n${url}`
  const id = crypto.randomUUID()
  await insertItems(ctx, [{
    id, format: 'post', account_id: account?.id ?? null, network: account?.network ?? null, venue_id: null,
    person_id: ctx.person.id, product_id: null, master_id: null, text, parts: null,
    options: { product_hunt_launch_url: url },
  }])
  return { id, url }
}
