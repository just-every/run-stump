import { decide } from '../../modules/agent-door/policy/decide.ts'
import type { PolicyDocument } from '../../modules/agent-door/policy/document.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { paired } from '../publish/dispatch.ts'

/**
 * Refuses an agent's read of an address it chose where the company's policy blocks this agent from contact outside the
 * company. A policy that has no answer for it, or asks for a yes, leaves the read as the door decided it.
 */
export async function refuseOutside(ctx: ActionContext, url: string): Promise<void> {
  if (!ctx.agent) return
  const row = await ctx.db.prepare(`SELECT envelope,local_document,local_revision,(SELECT specialist FROM agent_door_agents WHERE id=?) AS specialist
    FROM agent_door_state WHERE id=1`).bind(ctx.agent.id).first<{ envelope: string | null; local_document: string | null; local_revision: number; specialist: string | null }>()
  const signed = paired(ctx.env) && row?.envelope ? JSON.parse(row.envelope) as { document?: PolicyDocument | null; revision?: number } : null
  const document = paired(ctx.env) ? signed?.document ?? null : row?.local_document ? JSON.parse(row.local_document) as PolicyDocument : null
  const { result, deciding, revision } = decide({ document, revision: paired(ctx.env) ? signed?.revision ?? null : row?.local_revision ?? null, usageToday: () => 0,
    call: { seed: 'stump', specialist: row?.specialist ?? null, agent: ctx.agent.id, classes: [{ class: 'external', facts: { measure: 1, counterparty: 'public' } }] } })
  if (result === 'blocked') refuse('policy_blocked', { class: 'external', rule: deciding!.rule, revision, url,
    reason: 'Reading a web address contacts its server, and the company\'s policy blocks this agent from outside contact. Nothing was fetched. Ask a person for what the page says.' })
}
