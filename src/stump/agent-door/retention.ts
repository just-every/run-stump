/** Retain outcomes and claims. Never touch an executing approval during cleanup. */
export async function expireAuthority(db: D1Database, now: number) {
  const deadline = new Date(now).toISOString()
  await db.batch([
    db.prepare(`UPDATE agent_door_approvals SET state='expired'
      WHERE state='pending' AND json_extract(saved,'$.expires_at')<=?
        AND json_type(saved,'$.tombstone') IS NULL`).bind(deadline),
    db.prepare(`UPDATE agent_door_approvals SET saved=json_remove(saved,'$.businessAuthority')
      WHERE state='executed' AND json_extract(saved,'$.businessAuthority') IS NOT NULL
        AND json_extract(saved,'$.expires_at')<=?`).bind(deadline),
  ])
}
