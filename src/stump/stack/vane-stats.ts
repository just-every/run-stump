import type { StumpEnv } from '../env.ts'
import { stumpFetch } from '../net/fetch.ts'
import { DEFAULT_SIGNUP_GOAL, openStatsKey, readConnection } from './connections.ts'

type Stats = { state: 'connected'; counts: Map<string, number> } | { state: 'disconnected' | 'unavailable' }

/** Read one site's Vane report. The annotation credential has no Stats API access. */
export async function vaneSignups(env: StumpEnv): Promise<Stats> {
  const connection = await readConnection(env.DB, 'vane')
  if (connection?.state !== 'connected' || !connection.stats_key_sealed) return { state: 'disconnected' }
  try {
    const key = await openStatsKey(env, connection, connection.stats_key_sealed)
    const url = new URL('/api/v1/stats', connection.origin)
    url.search = new URLSearchParams({
      site_id: connection.external_id, dimension: 'utm_content', period: 'all',
      metrics: 'visits,conversion_rate', goal: connection.signup_goal ?? DEFAULT_SIGNUP_GOAL,
    }).toString()
    const response = await stumpFetch(env, undefined, { named: [connection.origin] })(url, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json', authorization: `Bearer ${key}` },
    })
    if (!response.ok) {
      await response.body?.cancel()
      return { state: 'unavailable' }
    }
    const report = await response.json() as { breakdown?: Array<{ value: string | null; conversions: number }> } | null
    if (!Array.isArray(report?.breakdown)) return { state: 'unavailable' }
    const counts = new Map<string, number>()
    for (const row of report.breakdown) {
      if (row?.value === null || row?.value === '') continue
      if (!row || typeof row.value !== 'string' || !Number.isSafeInteger(row.conversions) || row.conversions < 0 || counts.has(row.value)) return { state: 'unavailable' }
      counts.set(row.value, row.conversions)
    }
    return { state: 'connected', counts }
  } catch {
    return { state: 'unavailable' }
  }
}
