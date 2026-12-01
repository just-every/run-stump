/**
 * A ledger entry belongs to its hand-off when one is recorded, otherwise to its
 * item. Join on those IDs so corrections to UTM metadata cannot change the totals.
 */
export async function campaignResults(db: D1Database, campaignId: string) {
  const entries = `WITH entries AS (
    SELECT l.state, l.results
    FROM stump_campaign_members w JOIN stump_ledger l ON l.item_id=w.id
    WHERE w.kind='item' AND w.campaign_id=? AND l.handoff_id IS NULL
    UNION ALL
    SELECT l.state, l.results
    FROM stump_campaign_members w JOIN stump_ledger l ON l.handoff_id=w.id
    WHERE w.kind='handoff' AND w.campaign_id=?
  )`
  const params = [campaignId, campaignId]
  const [states, metrics] = await db.batch<{ key: string; total: number }>([
    db.prepare(`${entries} SELECT state AS key, COUNT(*) AS total FROM entries GROUP BY state ORDER BY state`).bind(...params),
    db.prepare(`${entries} SELECT metric.key, SUM(metric.value) AS total
      FROM entries, json_each(entries.results, '$.values') AS metric
      WHERE metric.type IN ('integer', 'real') GROUP BY metric.key ORDER BY metric.key`).bind(...params),
  ])
  return {
    entries: states!.results.reduce((total, state) => total + state.total, 0),
    states: Object.fromEntries(states!.results.map(({ key, total }) => [key, total])),
    metrics: metrics!.results.map(({ key, total }) => ({ key, total })),
  }
}
