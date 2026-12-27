import { draftPlan, type DraftPlan, type PlanItem } from '../drafting/plan.ts'
import type { SharedLimit } from '../venues/model.ts'
import { periodOf } from '../venues/period.ts'

export interface PlanProduct { id: string; name: string; revision: number }
export interface TurnVenue { id: string; revision: number; shared_limit: SharedLimit | null; products?: Array<{ product_id: string }> }
export interface Turn {
  item: PlanItem; plan: DraftPlan; product: string; date: string
}
export const turnName = (turn: Turn) => turn.plan.source?.ref ? `${turn.product} (${turn.plan.source.ref})` : turn.product
export interface DraftTurns {
  chosen: Turn[]
  suggested: Turn[]
  review: Array<Turn & { reason: string }>
  rotation: string[]
  previous?: Turn
  nextProduct?: string
  // Every draft which could take the next turn, with its date if chosen instead.
  alternatives: Map<string, string>
}

const DAY = 86_400_000
const compare = (a: Turn, b: Turn) => a.date.localeCompare(b.date) || a.plan.time.localeCompare(b.plan.time)
  || (a.item.created_at ?? 'new').localeCompare(b.item.created_at ?? 'new')
  || (a.plan.source?.line ?? 0) - (b.plan.source?.line ?? 0) || a.item.id.localeCompare(b.item.id)

/** Move a suggestion only. A weekly preference keeps its weekday and clock time. */
function later(turn: Turn, from: number, weekly: boolean) {
  const day = turn.plan.checked.weekday ?? (weekly ? new Date(turn.plan.time).getUTCDay() : null)
  const wait = day === null ? 0 : (day - new Date(from).getUTCDay() + 7) % 7
  return new Date(from + wait * DAY).toISOString().slice(0, 10) + turn.plan.time.slice(10)
}

/**
 * Drafts do not reserve publishing capacity. Within a venue's UTC periods the editor's
 * saved choices come first. Rotate after the product actually chosen, skipping products
 * without an eligible draft. Suggestions fill the remaining places without moving a record.
 */
export function draftTurns(venue: TurnVenue, items: PlanItem[], products: PlanProduct[]): DraftTurns {
  const chosen: Turn[] = [], suggested: Turn[] = [], pending: Turn[] = [], review: DraftTurns['review'] = []
  const alternatives = new Map<string, string>()
  const profiles = new Map(products.map(product => [product.id, product]))
  const { per, posts } = venue.shared_limit ?? { per: 'day', posts: Infinity }
  for (const item of items) {
    const plan = draftPlan(item.options)
    if (!plan || !item.product_id || item.state !== 'draft' || item.venue_id !== venue.id) continue
    const product = profiles.get(String(item.product_id)), check = plan.checked
    const turn = { item, plan, date: plan.chosen_for ?? plan.time, product: product?.name ?? 'Unknown product' }
    const reason = check.venue_id !== venue.id || check.venue_revision !== venue.revision ? 'Venue changed. Review the current rules.'
      : check.product_id !== product?.id || check.product_revision !== product.revision ? 'Product changed. Check the draft again.'
      : check.revision !== item.revision || !check.passed || item.flags.some(flag => flag.blocking) ? 'Review the draft checks.'
      : posts < 1 ? 'No draft turns under this limit.' : null
    if (reason) review.push({ ...turn, reason })
    else (plan.chosen_for ? chosen : pending).push(turn)
  }

  const participants = new Set(venue.products?.map(p => p.product_id))
  for (const turn of [...chosen, ...pending, ...review]) participants.add(String(turn.item.product_id))
  const order = products.filter(p => participants.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id)).map(p => p.id)
  const placed = new Map<number, number>()
  let last: string | null = null, cursor = 0
  // Two choices in the same period can be made out of sheet order, even for the
  // same date. Neither the source line nor the current revision records that order.
  const periodStart = (turn: Turn) => periodOf(Date.parse(turn.date), per).start
  chosen.sort((a, b) => periodStart(a) - periodStart(b) || (a.plan.choice_order ?? 0) - (b.plan.choice_order ?? 0) || compare(a, b))
  let previous = chosen.at(-1)
  while (pending.length) {
    pending.sort(compare)
    const window = periodOf(Date.parse(pending[0]!.date), per)
    const here = pending.filter(t => Date.parse(t.date) < window.end)
    // A later firm decision must not influence an earlier gap.
    while (cursor < chosen.length && Date.parse(chosen[cursor]!.date) < window.end) {
      const actual = chosen[cursor++]!
      last = String(actual.item.product_id)
      const { start } = periodOf(Date.parse(actual.date), per)
      placed.set(start, (placed.get(start) ?? 0) + 1)
    }
    const used = placed.get(window.start) ?? 0
    if (used >= posts) {
      for (const turn of here) turn.date = later(turn, window.end, per === 'week')
      continue
    }
    if (!suggested.length) {
      previous = chosen[cursor - 1]
      for (const turn of here) alternatives.set(turn.item.id, turn.date)
    }
    // With room for everyone, keep chronological order and rotate simultaneous requests.
    const pool = here.length <= posts - used ? here.filter(t => t.date === here[0]!.date) : here
    const first = last === null ? 0 : order.indexOf(last) + 1
    const cycle = order.slice(first).concat(order.slice(0, first))
    const next = last === null ? pool[0]! : cycle.map(id => pool.find(t => t.item.product_id === id)).find(Boolean)!
    suggested.push(next)
    last = String(next.item.product_id)
    placed.set(window.start, used + 1)
    pending.splice(pending.indexOf(next), 1)
  }
  const rotation = order.map(id => profiles.get(id)!.name)
  const nextProduct = previous ? rotation[(order.indexOf(String(previous.item.product_id)) + 1) % order.length] : suggested[0]?.product
  return { chosen, suggested, review: review.sort(compare), alternatives, previous, nextProduct, rotation }
}
