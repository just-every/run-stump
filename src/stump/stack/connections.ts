import type { StumpEnv } from '../env.ts'
import { open, seal } from './seal.ts'

export type Seed = 'orbit' | 'vane'
export const SEEDS: readonly Seed[] = ['orbit', 'vane']

interface ConnectionRow {
  seed: Seed; origin: string; external_id: string; secret_sealed: string; state: 'connected' | 'disconnected'
  stats_key_sealed: string | null; signup_goal: string | null
  connected_by: string; connected_at: number; disconnected_at: number | null; last_sent_at: number | null; last_error: string | null
}

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
const binding = (seed: Seed, origin: string, id: string) => `stump-stack|${seed}|${origin}|${id}`
const statsBinding = (origin: string, id: string) => `${binding('vane', origin, id)}|stats`
export const DEFAULT_SIGNUP_GOAL = 'signup'

/** What the doors show of a connection: never the secret. */
export interface ConnectionView {
  seed: Seed; origin: string; source_id?: string; site_id?: string; state: 'connected' | 'disconnected'; secret_set: boolean
  stats_key_set?: boolean; signup_goal?: string
  connected_by: string; connected_at: string | null; disconnected_at: string | null; last_sent_at: string | null; last_error: string | null
}

export function publicConnection(row: ConnectionRow): ConnectionView {
  return { seed: row.seed, origin: row.origin, ...(row.seed === 'orbit' ? { source_id: row.external_id } : {
    site_id: row.external_id, stats_key_set: row.state === 'connected' && !!row.stats_key_sealed, signup_goal: row.signup_goal ?? DEFAULT_SIGNUP_GOAL,
  }), state: row.state, secret_set: row.state === 'connected' && !!row.secret_sealed,
    connected_by: row.connected_by, connected_at: iso(row.connected_at), disconnected_at: iso(row.disconnected_at), last_sent_at: iso(row.last_sent_at), last_error: row.last_error }
}

export async function listConnections(db: D1Database) {
  return (await db.prepare('SELECT * FROM stump_stack_connections ORDER BY seed').all<ConnectionRow>()).results.map(publicConnection)
}

export async function readConnection(db: D1Database, seed: Seed): Promise<ConnectionRow | null> {
  return db.prepare('SELECT * FROM stump_stack_connections WHERE seed=?').bind(seed).first<ConnectionRow>()
}

export async function saveConnection(env: StumpEnv, input: { seed: Seed; origin: string; id: string; secret?: string; statsKey?: string; signupGoal?: string; by: string; now: number }) {
  // A goal edit may reuse the key on this exact connected site.
  if (!input.secret && !input.statsKey) {
    const row = await env.DB.prepare(`UPDATE stump_stack_connections SET signup_goal=?
      WHERE seed='vane' AND origin=? AND external_id=? AND state='connected' AND stats_key_sealed IS NOT NULL RETURNING *`)
      .bind(input.signupGoal ?? null, input.origin, input.id).first<ConnectionRow>()
    return row ? publicConnection(row) : null
  }
  const sealed = input.secret ? await seal(env, binding(input.seed, input.origin, input.id), input.secret) : ''
  const stats = input.statsKey ? await seal(env, statsBinding(input.origin, input.id), input.statsKey) : null
  const row = await env.DB.prepare(`INSERT INTO stump_stack_connections(seed,origin,external_id,secret_sealed,stats_key_sealed,signup_goal,state,connected_by,connected_at,disconnected_at,last_sent_at,last_error)
    VALUES(?,?,?,?,?,?,'connected',?,?,NULL,NULL,NULL) ON CONFLICT(seed) DO UPDATE SET
    secret_sealed=CASE WHEN excluded.secret_sealed='' AND origin=excluded.origin AND external_id=excluded.external_id THEN secret_sealed ELSE excluded.secret_sealed END,
    stats_key_sealed=COALESCE(excluded.stats_key_sealed,CASE WHEN origin=excluded.origin AND external_id=excluded.external_id THEN stats_key_sealed END),
    signup_goal=COALESCE(excluded.signup_goal,CASE WHEN origin=excluded.origin AND external_id=excluded.external_id THEN signup_goal END),
    origin=excluded.origin,external_id=excluded.external_id,
    state='connected',connected_by=excluded.connected_by,connected_at=excluded.connected_at,disconnected_at=NULL,last_sent_at=NULL,last_error=NULL RETURNING *`)
    .bind(input.seed, input.origin, input.id, sealed, stats, input.signupGoal ?? null, input.by, input.now).first<ConnectionRow>()
  return row ? publicConnection(row) : null
}

/** Disconnecting stops reads and sends and drops both sealed credentials. */
export async function dropConnection(db: D1Database, seed: Seed, now: number) {
  await db.prepare("UPDATE stump_stack_connections SET state='disconnected',disconnected_at=?,secret_sealed='',stats_key_sealed=NULL WHERE seed=? AND state='connected'").bind(now, seed).run()
  const row = await readConnection(db, seed)
  return row ? publicConnection(row) : null
}

export async function secretOf(env: StumpEnv, row: ConnectionRow): Promise<string> {
  return open(env, binding(row.seed, row.origin, row.external_id), row.secret_sealed)
}

export async function openStatsKey(env: StumpEnv, row: ConnectionRow, sealed: string): Promise<string> {
  return open(env, statsBinding(row.origin, row.external_id), sealed)
}

export async function noteSend(db: D1Database, seed: Seed, now: number, error: string | null) {
  await db.prepare('UPDATE stump_stack_connections SET last_sent_at=?,last_error=? WHERE seed=?').bind(now, error, seed).run()
}
export type { ConnectionRow }
