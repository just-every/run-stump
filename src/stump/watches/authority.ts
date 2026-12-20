import type { ActionContext } from '../actions/types.ts'

// Store identities only. A scheduler cannot borrow a later caller's authority.
export interface AlertActor {
  person: string
  role: string
  agent: string | null
  consent: string | null
  revision: number | null
  business: string | null
  sequence: number | null
  member: string | null
}

export async function alertActor(ctx: ActionContext): Promise<AlertActor> {
  const policy = ctx.agent ? await ctx.db.prepare(`SELECT
    json_extract(a.row,'$.revision') AS revision,
    json_extract(envelope,'$.business') AS business, json_extract(envelope,'$.seq') AS sequence
    FROM agent_door_state s JOIN agent_door_audit a ON a.agent=?
    WHERE s.id=1 AND json_extract(a.row,'$.operation_id')=? AND json_extract(a.row,'$.outcome')='running'
      AND json_extract(a.row,'$.sponsor.id')=? AND json_extract(a.row,'$.role')=?
      AND json_extract(a.row,'$.consent') IS ? AND json_extract(a.row,'$.tool')='stump.watches.manage'
    ORDER BY a.sequence DESC LIMIT 1`)
    .bind(ctx.agent.id, ctx.operationId, ctx.person.id, ctx.person.role, ctx.consent ?? null)
    .first<{ revision: number; business: string | null; sequence: number | null }>() : null
  const member = ctx.consent ? await ctx.db.prepare(`SELECT ${membership} AS subject`)
    .bind(ctx.person.id, ctx.person.id).first<string>('subject') : null
  return { person: ctx.person.id, role: ctx.person.role, agent: ctx.agent?.id ?? null, consent: ctx.consent ?? null,
    revision: policy?.revision ?? null, business: policy?.business ?? null, sequence: policy?.sequence ?? null, member }
}

// Use the same installation owner and subject mapping as operatorAuthPeople.
const membership = `CASE WHEN ?=(SELECT o.id FROM oa_operators o LEFT JOIN oa_bootstrap b ON b.claim_id=o.id
    WHERE o.role='owner' ORDER BY b.claim_id IS NULL,o.created_at,o.id LIMIT 1)
  THEN (SELECT owner_id FROM bs_settings WHERE singleton=1)
  ELSE (SELECT business_id FROM bs_team WHERE operator_id=? AND state<>'conflict' AND business_id IS NOT NULL) END`

/** Part of the atomic claim. A changed policy needs fresh authorization. */
export function authorityFor(actors: AlertActor[], now: number) {
  const clauses = [`NOT EXISTS(SELECT 1 FROM stump_pause WHERE scope_key='all')`,
    'NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)']
  const values: (string | number | null)[] = []
  for (const { person, role, agent, consent, business, revision, sequence, member } of actors) {
    clauses.push("EXISTS(SELECT 1 FROM stump_people p JOIN oa_operators o ON o.id=p.id WHERE p.id=? AND p.role=? AND p.status='active' AND o.status='active')")
    values.push(person, role)
    if (!agent) continue
    clauses.push('EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)')
    values.push(agent, person)
    if (consent) {
      clauses.push('EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)')
      clauses.push(`(${membership})=?`)
      values.push(person, person, member)
      if (!business) clauses.push('0')
    } else {
      clauses.push('EXISTS(SELECT 1 FROM stump_agent_credentials WHERE client_id=? AND person_id=? AND revoked_at IS NULL)')
      values.push(agent, person)
    }
    if (business) {
      clauses.push(`EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0
        AND json_extract(envelope,'$.business')=? AND json_extract(envelope,'$.revision')=?
        AND json_extract(envelope,'$.seq')=? AND json_type(envelope,'$.document')='object'
        AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')*1000>?
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?))`)
      values.push(business, revision, sequence, now, agent, consent)
    } else {
      clauses.push('EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0 AND envelope IS NULL AND local_revision=? AND local_document IS NOT NULL)')
      values.push(revision)
    }
  }
  return { sql: clauses.join(' AND '), values }
}
