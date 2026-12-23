import type { Matter } from './matters.ts'

// While somebody holds publishing back, Stump mails nobody about it: they know, and what is still open is told once it goes on.

export interface Quiet {
  /** Everything is held: a Pause over all publishing, or a stop from the company's Business. */
  all: 'paused' | 'stopped' | null
  accounts: ReadonlySet<string>
  /** Agents are paused, so no request of theirs can go out on a yes. */
  agents: boolean
}

export async function readQuiet(db: D1Database): Promise<Quiet> {
  const [pauses, business, door] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT scope_key,account_id FROM stump_pause'),
    db.prepare('SELECT stopped FROM bs_settings WHERE singleton=1'),
    db.prepare("SELECT local_paused=1 OR COALESCE(json_extract(envelope,'$.paused'),0)=1 AS paused FROM agent_door_state WHERE id=1"),
  ])
  const rows = pauses!.results
  return { all: rows.some(row => row.scope_key === 'all') ? 'paused' : business!.results[0]?.stopped === 1 ? 'stopped' : null,
    accounts: new Set(rows.flatMap(row => typeof row.account_id === 'string' ? [row.account_id] : [])), agents: door!.results[0]?.paused === 1 }
}

/** Whether a mail about this waits until somebody lets publishing go on. */
export const heldBack = (quiet: Quiet, matter: Pick<Matter, 'account_id' | 'kind'>) =>
  quiet.all !== null || (matter.account_id !== null && quiet.accounts.has(matter.account_id)) || (quiet.agents && matter.kind === 'approval')
