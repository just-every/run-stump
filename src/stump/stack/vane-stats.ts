import type { StumpEnv } from '../env.ts'
import { stumpFetch } from '../net/fetch.ts'
import { readConnection, statsKeyOf, type ConnectionRow } from './connections.ts'

export interface VaneRange { from: string; to: string }
export interface VaneWindow extends VaneRange { time_zone: string }

export function isSiteDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function sameWindow(a: VaneWindow, b: VaneWindow) {
  return a.from === b.from && a.to === b.to && a.time_zone === b.time_zone
}

/** Vane Stats v1 reports visits whose entry had this exact content tag.
 * A goal filter further narrows them to visits that reached the named goal.
 * Share the connection and key within a read, never the measurement.
 * Never pass the service's response, errors or credentials through to a reader. */
export async function vaneVisitReader(env: StumpEnv, range: VaneRange | null = null, selected?: ConnectionRow | null) {
  const connection = selected === undefined ? await readConnection(env.DB, 'vane') : selected
  const missing = { window: null, visits: null, signups: null, revenue: null }
  if (connection?.state !== 'connected' || !connection.stats_key_sealed) {
    return async () => ({ ...missing, status: 'needs_stats_key', message: 'Connect Vane Stats to see visits and configure a signup goal to measure visits reaching it. Without it, look up this utm_content in the analytics of the site the link opens.' })
  }
  const { origin, external_id: site, signup_goal: goal } = connection
  const fetcher = stumpFetch(env, undefined, { named: [origin], maxBytes: 64 * 1024 })
  async function visits(key: string, filters: string[]): Promise<{ count: number; window: VaneWindow } | null> {
    const url = new URL('/api/v1/stats', origin)
    url.search = new URLSearchParams({ site_id: site, metrics: 'visits', ...(range ?? { period: 'all' }), imported: 'off' }).toString()
    for (const filter of filters) url.searchParams.append('filter', filter)
    try {
      const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { accept: 'application/json', authorization: `Bearer ${key}` } })
      if (response.status !== 200) { await response.body?.cancel(); return null }
      const answer = await response.json() as {
        site_id?: unknown; imported?: unknown; filters?: unknown; results?: { visits?: unknown }
        from?: unknown; to?: unknown; time_zone?: unknown
      }
      const { from, to, time_zone } = answer
      const count = answer.results?.visits
      if (answer.site_id !== site || answer.imported !== false || JSON.stringify(answer.filters) !== JSON.stringify(filters)
        || !isSiteDate(from) || !isSiteDate(to) || from >= to || (range && (range.from !== from || range.to !== to))
        || typeof time_zone !== 'string' || !time_zone || time_zone.length > 100
        || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null
      // Validate the site's zone without converting its calendar boundaries to UTC.
      new Intl.DateTimeFormat('en-US', { timeZone: time_zone })
      return { count, window: { from, to, time_zone } }
    } catch { return null }
  }
  let access: Promise<string | null> | undefined
  return async (content: string) => {
    if (/\d[\d-]{5,}\d/.test(content)) {
      return { ...missing, status: 'filtered', message: 'Vane drops this older tag because it resembles a phone number.' }
    }
    const key = await (access ??= statsKeyOf(env, connection).catch(() => null))
    const contentFilter = 'utm_content:is:' + content
    const [total, goalVisits] = key ? await Promise.all([visits(key, [contentFilter]),
      goal ? visits(key, [contentFilter, 'goal:is:' + goal]) : null]) : [null, null]
    if (!total) return { ...missing, status: 'unavailable', message: 'Vane visits or their coverage could not be verified. Check the site, dates and Stats access.' }
    const signups = goalVisits && sameWindow(total.window, goalVisits.window) && goalVisits.count <= total.count ? goalVisits.count : null
    return { window: total.window, visits: total.count, signups, revenue: null, status: goal && signups === null ? 'partial' : 'available',
      message: !goal ? 'Set the Vane signup goal to count visits that reached it.' : signups === null ? 'Vane signup goal visits could not be verified for the same window.' : null }
  }
}
