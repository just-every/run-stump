import type { ActionContext, Args } from '../actions/types.ts'
import { tagValue } from '../lib/text/index.ts'
import { vaneSignups } from '../stack/vane-stats.ts'
import { utmContent, type LedgerEntry, type LedgerRow } from './entry.ts'
import { page, select } from './query.ts'

type VenueTotal = { venue_id: string | null; venue_name: string | null; network: string | null; signups: number }
type SignupState = 'connected' | 'disconnected' | 'unavailable'
export type SignupPage = { items: Array<LedgerEntry & { signups?: number | null }>; total: number; attribution?: { state: SignupState; venues: VenueTotal[] } }

type Post = Pick<LedgerEntry, 'route' | 'state' | 'posted_at'>
const isPost = (row: Post) => (row.route === 'published' || row.route === 'handed_off') && row.posted_at !== null && ['posted', 'deleted', 'removed'].includes(row.state)
const contentKey = (content: string | null) => content ? tagValue(content) || null : null

export async function signupPage(args: Args, ctx: ActionContext): Promise<SignupPage> {
  if (!args.include_signups) return page(args, ctx)
  const [view, stats] = await Promise.all([page(args, ctx), vaneSignups(ctx.env)])
  if (stats.state !== 'connected') return { ...view, attribution: { state: stats.state, venues: [] } }

  // Sum the authorized, filtered ledger before pagination. Multiple entries
  // sharing a tag in one venue carry one count from Vane's grouped report.
  const selection = select(args, ctx)
  const where = selection.where ? `${selection.where} AND` : 'WHERE'
  const rows = (await ctx.db.prepare(`SELECT DISTINCT item_id, handoff_id, route, venue_id,
    CASE WHEN venue_id IS NULL THEN network END AS network,
    (SELECT name FROM stump_venues WHERE id=stump_ledger.venue_id) AS venue_name
    FROM stump_ledger ${where} route IN ('published','handed_off') AND state IN ('posted','deleted','removed') AND posted_at IS NOT NULL
    AND (item_id IS NOT NULL OR (route='handed_off' AND handoff_id IS NOT NULL))`).bind(...selection.args).all<LedgerRow>()).results
  const venues = new Map<string, { total: VenueTotal; seen: Set<string> }>()
  for (const row of rows) {
    const content = contentKey(utmContent(row))
    if (!content) continue
    const venue_id = row.venue_id as string | null, venue_name = row.venue_name as string | null, network = row.network as string | null
    const key = JSON.stringify([venue_id, network])
    let venue = venues.get(key)
    if (!venue) {
      venue = { total: { venue_id, venue_name, network, signups: 0 }, seen: new Set() }
      venues.set(key, venue)
    }
    if (venue.seen.has(content)) continue
    venue.seen.add(content)
    venue.total.signups += stats.counts.get(content) ?? 0
  }
  const items = view.items.map(entry => {
    const content = isPost(entry) ? contentKey(entry.utm_content) : null
    return { ...entry, signups: content ? stats.counts.get(content) ?? 0 : null }
  })
  return { ...view, items, attribution: { state: stats.state, venues: [...venues.values()].map(venue => venue.total) } }
}
