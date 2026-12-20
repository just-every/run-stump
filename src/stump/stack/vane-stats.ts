import type { StumpEnv } from '../env.ts'
import { stumpFetch } from '../net/fetch.ts'
import { readConnection, statsKeyOf } from './connections.ts'

/** Vane Stats v1 reports visits whose entry had this exact content tag.
 * A goal filter further narrows them to visits that reached the named goal.
 * Share the connection and key within a read, never the measurement.
 * Never pass the service's response, errors or credentials through to a reader. */
export async function vaneVisitReader(env: StumpEnv) {
  const connection = await readConnection(env.DB, 'vane')
  const missing = { visits: null, signups: null, revenue: null }
  if (connection?.state !== 'connected' || !connection.stats_key_sealed) {
    return async () => ({ ...missing, status: 'needs_stats_key', message: 'Connect Vane Stats to see visits and configure a signup goal to measure visits reaching it.' })
  }
  const { origin, external_id: site, signup_goal: goal } = connection
  const fetcher = stumpFetch(env, undefined, { named: [origin], maxBytes: 64 * 1024 })
  async function visits(key: string, filters: string[]): Promise<number | null> {
    const url = new URL('/api/v1/stats', origin)
    url.search = new URLSearchParams({ site_id: site, metrics: 'visits', period: 'all', imported: 'off' }).toString()
    for (const filter of filters) url.searchParams.append('filter', filter)
    try {
      const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { accept: 'application/json', authorization: `Bearer ${key}` } })
      if (!response.ok) { await response.body?.cancel(); return null }
      const answer = await response.json() as { site_id?: string; filters?: unknown; results?: { visits?: unknown } }
      const total = answer.results?.visits
      return answer.site_id === site && JSON.stringify(answer.filters) === JSON.stringify(filters)
        && typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? total : null
    } catch { return null }
  }
  let access: Promise<string | null> | undefined
  return async (content: string) => {
    if (/\d[\d-]{5,}\d/.test(content)) {
      return { ...missing, status: 'filtered', message: 'Vane drops this older tag because it resembles a phone number.' }
    }
    const key = await (access ??= statsKeyOf(env, connection).catch(() => null))
    const contentFilter = 'utm_content:is:' + content
    const [total, signups] = key ? await Promise.all([visits(key, [contentFilter]),
      goal ? visits(key, [contentFilter, 'goal:is:' + goal]) : null]) : [null, null]
    if (total === null) return { ...missing, status: 'unavailable', message: 'Vane visits are unavailable. Check the site and Stats key, then read again.' }
    return { visits: total, signups, revenue: null, status: goal && signups === null ? 'partial' : 'available',
      message: !goal ? 'Set the Vane signup goal to count visits that reached it.' : signups === null ? 'Vane could not report visits reaching the signup goal.' : null }
  }
}
