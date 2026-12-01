import { canonicalUrl, isRedditHost, parseHttpUrl, type Finding } from '../lib/discovery/index.ts'
import { normalizeVenueUrl } from '../lib/imports/index.ts'

export type Route = 'publish' | 'handoff_draft' | 'handoff_brief' | 'dismiss'
export interface FindingRoutes { routes: Route[]; venue: { id: string; name: string } | null }

export interface VenueRow { id: string; name: string; url: string | null; url_key: string | null; status: string; rules: string }
/** A venue rule as the venues area stores it (STUMP-VENUE-002): its value and the page and date it was read from. */
interface Rule { value?: unknown; source_url?: string | null; read_at?: string | null }

const ruleOf = (rules: Record<string, unknown>, key: string): Rule | null => { const rule = rules[key]; return rule && typeof rule === 'object' ? rule as Rule : null }
const says = (rule: Rule | null, ...values: string[]) => rule !== null && values.includes(String(rule.value))

/**
 * The routes a venue's rules open, read as the venues area reads them (D-3, STUMP-VENUE-002.1, .2):
 * publish needs a rule that lets software post from the company's account; a hand-off with a draft
 * is open unless a rule bans AI-written text; a banned self-promotion rule
 * closes both. Each rule decides by its value, sourced or not. A hand-off with a brief and facts is always open.
 */
export function venueRoutes(rulesJson: string): Route[] {
  const rules = JSON.parse(rulesJson) as Record<string, unknown>
  const posting = ruleOf(rules, 'posting'), ai = ruleOf(rules, 'ai_text')
  if (says(ruleOf(rules, 'self_promotion'), 'banned')) return ['handoff_brief']
  return [
    ...(says(posting, 'api', 'company_account') ? ['publish' as const] : []),
    ...(says(ai, 'banned') ? [] : ['handoff_draft' as const]),
    'handoff_brief',
  ]
}

/**
 * The routes a finding may take, computed from the rules of the venue it lives in (D-3, STUMP-VENUE-002.6)
 * and from nothing the finding says (D-7). A finding in no recorded venue gets a hand-off with a brief.
 * Stump has no write door to Hacker News and never generates HN comment text, so an HN finding offers
 * only the hand-off with a brief, whatever its venue records (STUMP-WATCH-001.3).
 * Every finding can also be dismissed.
 */
export function routesFor(findVenue: ReturnType<typeof venueFinder>, finding: FindingAddress): FindingRoutes {
  const venue = findVenue(finding)
  const routesAtVenue: Route[] = venue && finding.source !== 'hn' ? venueRoutes(venue.rules) : ['handoff_brief']
  const open = finding.source === 'discourse' ? routesAtVenue.filter(route => route !== 'publish') : routesAtVenue
  const routes: Route[] = [...open, 'dismiss']
  return { routes, venue: venue ? { id: venue.id, name: venue.name } : null }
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
  return (await db.prepare("SELECT id,name,url,url_key,status,rules FROM stump_venues WHERE archived=0 AND status<>'excluded' ORDER BY priority IS NULL,priority DESC,name,id").all<VenueRow>()).results
}
