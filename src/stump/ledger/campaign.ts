interface MemberKey { product_id: string; utm_campaign: string }

/**
 * Join by native IDs so a corrected ledger tag and the two IDs on a hand-off's
 * entry cannot change or double its contribution. Each ledger row counts once.
 */
export async function campaignResults(db: D1Database, campaign: MemberKey) {
  const entries = `WITH entries AS (
    SELECT l.state, l.results
    FROM stump_campaign_work w JOIN stump_ledger l ON l.item_id=w.id
    WHERE w.kind='item' AND w.product_id=? AND w.campaign=? AND l.route='published'
    UNION ALL
    SELECT l.state, l.results
    FROM stump_campaign_work w JOIN stump_ledger l ON l.handoff_id=w.id
    WHERE w.kind='handoff' AND w.product_id=? AND w.campaign=?
  )`
  const params = [campaign.product_id, campaign.utm_campaign, campaign.product_id, campaign.utm_campaign]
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
