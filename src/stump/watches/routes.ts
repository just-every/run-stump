import { canonicalUrl, parseHttpUrl, type Finding } from '../lib/discovery/index.ts'

import type { VenueRow } from '../venues/model.ts'
import { routesFor as venueRoutes, type Route as VenueRoute } from '../venues/rules.ts'

export type Route = VenueRoute | 'dismiss'
export interface FindingRoutes { routes: Route[]; venue: { id: string; name: string } | null }

type FindingVenue = Pick<VenueRow, 'id' | 'name' | 'url' | 'url_key' | 'status' | 'rules' | 'archived'>

const hostOf = (url: string | null | undefined) => (url ? parseHttpUrl(url)?.hostname.replace(/^www\./, '').toLowerCase() ?? null : null)

/** Where a finding lives, as venue addresses name it. */
function homes(finding: Pick<Finding, 'source' | 'source_ref' | 'url'>): { exact: string[]; hosts: string[] } {
  if (finding.source === 'hn') return { exact: [], hosts: ['news.ycombinator.com'] }
  if (finding.source === 'bluesky') return { exact: [], hosts: ['bsky.app'] }
  if (finding.source === 'mastodon') return { exact: [], hosts: [finding.source_ref.toLowerCase()] }
  return { exact: [canonicalUrl(finding.source_ref)], hosts: [hostOf(finding.source_ref), hostOf(finding.url)].filter((host): host is string => host !== null) }
}

/**
 * The routes a finding may take, computed from the rules of the venue it lives in (D-3, STUMP-VENUE-002.6)
 * and from nothing the finding says (D-7). A finding in no recorded venue gets a hand-off with a brief.
 * Stump has no write door to Hacker News and never generates HN comment text, so an HN finding offers
 * only the hand-off with a brief, whatever its venue records (STUMP-WATCH-001.3).
 * Every finding can also be dismissed.
 */
export function routesFor(venues: readonly FindingVenue[], finding: Pick<Finding, 'source' | 'source_ref' | 'url'>): FindingRoutes {
  const place = homes(finding)
  const venue = venues.find(row => place.exact.includes(canonicalUrl(row.url ?? '')) || (row.url_key !== null && place.exact.includes(row.url_key)))
    ?? venues.find(row => { const host = hostOf(row.url); return host !== null && place.hosts.includes(host) })
  const canReply = finding.source === 'bluesky' || finding.source === 'mastodon'
  const open = venue ? venueRoutes(venue).routes : ['handoff_brief' as const]
  // A feed can link to any site, including X. The feed itself never gives a native reply target.
  const allowed = open.filter(route => route === 'handoff_brief' || (finding.source !== 'hn' && (route !== 'publish' || canReply)))
  const routes: Route[] = [...allowed, 'dismiss']
  return { routes, venue: venue ? { id: venue.id, name: venue.name } : null }
}

/** The venues a finding can live in: every one not archived or excluded, in priority order. */
export async function loadVenues(db: D1Database): Promise<FindingVenue[]> {
  return (await db.prepare("SELECT id,name,url,url_key,status,rules,archived FROM stump_venues WHERE archived=0 AND status<>'excluded' ORDER BY priority IS NULL,priority DESC,name,id").all<FindingVenue>()).results
}
