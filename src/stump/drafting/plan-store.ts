import { refuse } from '../actions/refusals.ts'
import { draftTurns, turnName } from '../calendar/turns.ts'
import { limitOf, rulesOf, type Rule, type VenueRow } from '../venues/model.ts'
import { NETWORK_LIMITS } from '../lib/text/index.ts'
import { planWeekday } from '../venues/rules.ts'
import type { Brand, Draft } from './check.ts'
import { canPlanPost, draftPlan, planTime, preference, sheetRow, webUrl, type DraftPlan, type PlanInput } from './plan.ts'
import { itemRecord, type Row } from './records.ts'

const invalid = (reason: string) => refuse('invalid_arguments', { field: 'draft_plan', reason })
const stale = () => refuse('revision_conflict', { reason: 'The draft plan changed. Review the current dates and rules before saving.' })

// Discarded drafts keep their sheet history. Preview and the conditional
// insert must look for the same original contribution, even after later edits.
const priorRow = `SELECT 1 FROM stump_items WHERE json_extract(options,'$.draft_plan.source.row')=?
  OR json_extract(options,'$.draft_plan.source.ref')=?`
const rowValues = (source: NonNullable<DraftPlan['source']>) => [source.row, source.ref ?? null]

export async function sheetRowTaken(db: D1Database, source: NonNullable<DraftPlan['source']>) {
  return !!await db.prepare(priorRow).bind(...rowValues(source)).first()
}

/** Only facts read here, never a pass supplied by a sheet, go on the revision. */
export async function planFor(db: D1Database, brand: Brand, draft: Draft, venue: VenueRow | null, revision: number, now: number, input?: PlanInput) {
  const old = draftPlan(draft.options)
  if (!input && (!old || !canPlanPost(draft))) return null
  if (!canPlanPost(draft) || !draft.text?.trim() || draft.parts)
    return invalid('Plan one written post on a supported network without an account.')
  // Compose can clear either target. Keep the sheet reference and last evidence, but
  // give up the turn until a new product and venue have actually been checked.
  if (!input && old && (!draft.venue_id || !draft.product_id)) {
    const plan: DraftPlan = { ...preference(old), source: old.source, checked: old.checked }
    return { plan, options: { ...draft.options, draft_plan: plan }, guard: '', values: [], unassigned: true }
  }
  const product = brand.products.find(p => p.id === draft.product_id)
  if (!product || !venue) return invalid('Choose a product and a venue for the draft plan.')
  if (input && (venue.revision !== input.venue_revision || product.revision !== input.product_revision)) return stale()
  const fields = preference(input ?? old!)
  if (planTime(fields.time) !== fields.time) return invalid('Give a real UTC date, optionally with a time, such as 2030-06-04T09:00Z.')
  if (fields.thread_url && !webUrl(fields.thread_url)) return invalid('Give the full web address of the thread.')
  const platform = venue.platform?.trim().toLowerCase()
  if (platform && Object.hasOwn(NETWORK_LIMITS, platform) && platform !== draft.network)
    return invalid('Choose a draft network that matches the venue.')
  const ref = input?.ref?.trim()
  if (revision === 1 && !input?.line) return invalid('The sheet row number is missing.')
  const source = revision === 1 ? { line: input!.line!, ...(ref ? { ref } : {}), row: await sheetRow(draft, fields) } : old?.source
  const rules = rulesOf(venue), how = JSON.parse(venue.how_to_post)
  const plan: DraftPlan = {
    ...fields, ...(source ? { source } : {}),
    checked: { at: new Date(now).toISOString(), revision, passed: false,
      venue_id: venue.id, venue_revision: venue.revision, product_id: product.id, product_revision: product.revision,
      rules: Object.fromEntries(Object.entries(rules).filter((pair): pair is [string, Rule] => pair[1] !== null)),
      instructions: Object.fromEntries(Object.entries(how).filter((pair): pair is [string, string] => typeof pair[1] === 'string' && !!pair[1].trim())),
      weekday: planWeekday(venue), shared_limit: limitOf(venue) },
  }
  const guards = [
    'EXISTS(SELECT 1 FROM stump_venues WHERE id=? AND revision=?)',
    'EXISTS(SELECT 1 FROM stump_products WHERE id=? AND revision=?)',
  ]
  const values: unknown[] = [venue.id, venue.revision, product.id, product.revision]
  if (revision === 1 && source) {
    // The duplicate check is part of the INSERT, including when two tabs apply together.
    guards.push(`NOT EXISTS(${priorRow})`)
    values.push(...rowValues(source))
  }
  if (input?.choose_for) {
    if (!old || old.chosen_for || JSON.stringify(preference(old)) !== JSON.stringify(fields)) return invalid('Save any changes before choosing a turn.')
    const atVenue = `FROM stump_items WHERE venue_id=? AND state='draft' AND format='post'
      AND account_id IS NULL AND master_id IS NULL AND json_extract(options,'$.draft_plan') IS NOT NULL ORDER BY id`
    const rows = (await db.prepare(`SELECT * ${atVenue}`).bind(venue.id).all<Row>()).results
    const turns = draftTurns({ ...venue, shared_limit: limitOf(venue) }, rows.map(itemRecord), brand.products)
    if (turns.alternatives.get(String(draft.id)) !== input.choose_for) return stale()
    plan.chosen_for = input.choose_for
    plan.choice_order = turns.chosen.reduce((n, turn) => Math.max(n, turn.plan.choice_order ?? 0), 0) + 1
    const first = turns.suggested[0]
    if (first && first.item.id !== draft.id) plan.ahead_of = turnName(first)
    // A second editor cannot take this place based on the same set of revisions.
    guards.push(`(SELECT json_group_array(json_array(id,revision)) FROM (SELECT id,revision ${atVenue}))=?`)
    values.push(venue.id, JSON.stringify(rows.map(row => [row.id, row.revision])))
  }
  return { plan, options: { ...draft.options, draft_plan: plan }, guard: guards.join(' AND '), values }
}

export function planChange(plan: DraftPlan, before?: DraftPlan, unassigned = false) {
  const date = plan.chosen_for ? `Chose ${plan.chosen_for} for the draft${plan.ahead_of ? ' ahead of ' + plan.ahead_of : ''}` : `Preferred date ${plan.time}`
  const changed = before && before.time !== plan.time ? `Moved from ${before.time}. ` : ''
  const released = before?.chosen_for ? `Released ${before.chosen_for}. ` : ''
  if (unassigned) return `Draft plan · ${released}Waiting for a product and venue. ${plan.note ?? ''}`.trim()
  const rule = plan.checked.passed ? 'Venue check passed' : 'Review venue rules'
  return `Draft plan · Revision ${plan.checked.revision} · ${released}${changed}${date}. ${rule} (venue revision ${plan.checked.venue_revision}). ${plan.note ?? ''}`.trim()
}
