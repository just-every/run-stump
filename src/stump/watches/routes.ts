import { canonicalUrl, isRedditHost, parseHttpUrl, type Finding } from '../lib/discovery/index.ts'
import { normalizeVenueUrl } from '../lib/imports/index.ts'
import type { VenueRow as StoredVenue } from '../venues/model.ts'
import { routesFor as venueRoutes } from '../venues/rules.ts'

export type Route = 'publish' | 'handoff_draft' | 'handoff_brief' | 'dismiss'
export interface FindingRoutes {
  routes: Route[]
  venue: { id: string; name: string } | null
  refusal: { reason: string; source_url: string | null } | null
}

export type VenueRow = Pick<StoredVenue, 'id' | 'name' | 'url' | 'url_key' | 'status' | 'archived' | 'rules'>

/** A finding can only offer routes allowed by its source and the recorded venue. */
export function routesFor(findVenue: ReturnType<typeof venueFinder>, finding: FindingAddress): FindingRoutes {
  const venue = findVenue(finding)
  if (!venue) return { routes: ['handoff_brief', 'dismiss'], venue: null, refusal: null }
  const available = venueRoutes(venue)
  const ban = available.reasons.find(reason => reason.rule === 'self_promotion' && !reason.open)
  const routes = available.routes.filter(route => {
    if (finding.source === 'hn') return route === 'handoff_brief'
    return finding.source !== 'discourse' || route !== 'publish'
  })
  return { routes: [...routes, 'dismiss'], venue: { id: venue.id, name: venue.name },
    refusal: ban ? { reason: ban.because, source_url: ban.source_url ?? null } : null }
}

type FindingAddress = Pick<Finding, 'source_ref' | 'url'> & { source: Finding['source'] | 'brand24' }
const pathOf = (url: URL) => (isRedditHost(url.hostname) ? url.pathname.toLowerCase() : url.pathname).replace(/\/+$/, '')

/** Match the finding's own address first, with the feed or instance as a fallback. */
export function venueFinder(venues: readonly VenueRow[]) {
  const byHost = new Map<string, Array<{ venue: VenueRow; path: string; query: [string, string][] }>>()
  const exact = new Map<string, VenueRow>()
  for (const venue of venues) {
    if (!venue.url) continue
    const url = parseHttpUrl(canonicalUrl(venue.url))
    if (!url) continue
    const key = normalizeVenueUrl(url.href)
    if (key && !exact.has(key)) exact.set(key, venue)
    const matches = byHost.get(url.host) ?? []
    matches.push({ venue, path: pathOf(url), query: [...url.searchParams] })
    byHost.set(url.host, matches)
  }
  for (const matches of byHost.values()) {
    matches.sort((a, b) => b.path.length - a.path.length || b.query.length - a.query.length)
  }

  function match(address: string, exactOnly = false) {
    const url = parseHttpUrl(canonicalUrl(address))
    if (!url) return
    const key = normalizeVenueUrl(url.href)
    const direct = key && exact.get(key)
    if (direct) return direct
    if (exactOnly) return
    const path = pathOf(url)
    return byHost.get(url.host)?.find(candidate =>
      (path === candidate.path || path.startsWith(`${candidate.path}/`)) &&
      candidate.query.every(([name, value]) => url.searchParams.getAll(name).includes(value)),
    )?.venue
  }

  return (finding: FindingAddress) => {
    const source = finding.source === 'hn' ? 'https://news.ycombinator.com'
      : finding.source === 'bluesky' ? 'https://bsky.app'
        : finding.source === 'mastodon' ? `https://${finding.source_ref}` : finding.source_ref
    return match(finding.url) ?? match(source, finding.source === 'rss')
  }
}

/** The venues a finding can live in: every one not archived or excluded, in priority order. */
export async function loadVenues(db: D1Database): Promise<VenueRow[]> {
  return (await db.prepare("SELECT id,name,url,url_key,status,archived,rules FROM stump_venues WHERE archived=0 AND status<>'excluded' ORDER BY priority IS NULL,priority DESC,name,id").all<VenueRow>()).results
}
