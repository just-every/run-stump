import type { ActionContext } from '../actions/types.ts'

// Store identities only. A scheduler cannot borrow a later caller's authority.
export interface AlertActor {
  person: string
  role: string
  agent: string | null
  consent: string | null
  revision: number | null
  business: string | null
}

export async function alertActor(ctx: ActionContext): Promise<AlertActor> {
  const policy = ctx.agent ? await ctx.db.prepare(`SELECT
    COALESCE(json_extract(envelope,'$.revision'),local_revision) AS revision,
    json_extract(envelope,'$.business') AS business FROM agent_door_state WHERE id=1`)
    .first<{ revision: number; business: string | null }>() : null
  return { person: ctx.person.id, role: ctx.person.role, agent: ctx.agent?.id ?? null, consent: ctx.consent ?? null,
    revision: policy?.revision ?? null, business: policy?.business ?? null }
}

/** Part of the atomic claim. A changed policy needs fresh authorization. */
export function authorityFor(actors: AlertActor[], now: number) {
  const clauses = [`NOT EXISTS(SELECT 1 FROM stump_pause WHERE scope_key='all')`,
    'NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)']
  const values: (string | number | null)[] = []
  for (const { person, role, agent, consent, business, revision } of actors) {
    clauses.push("EXISTS(SELECT 1 FROM stump_people WHERE id=? AND role=? AND status='active')")
    values.push(person, role)
    if (!agent) continue
    clauses.push('EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)')
    values.push(agent, person)
    if (consent) {
      clauses.push('EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)')
      if (!business) clauses.push('0')
    } else {
      clauses.push('EXISTS(SELECT 1 FROM stump_agent_credentials WHERE client_id=? AND person_id=? AND revoked_at IS NULL)')
      values.push(agent, person)
    }
    if (business) {
      clauses.push(`EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0
        AND json_extract(envelope,'$.business')=? AND json_extract(envelope,'$.revision')=?
        AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')*1000>?
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?))`)
      values.push(business, revision, now, agent, consent)
    } else {
      clauses.push('EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0 AND envelope IS NULL AND local_revision=? AND local_document IS NOT NULL)')
      values.push(revision)
    }
  }
  return { sql: clauses.join(' AND '), values }
}
