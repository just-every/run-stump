import type { ApprovalSummary, ClassAndFacts } from '../../modules/agent-door/index.ts'
import type { ActionContext } from '../actions/types.ts'

export interface Asked { summary: ApprovalSummary; classes: ClassAndFacts[]; /** The new way of writing to customers the owner was asked about, where they were. */ kind: string | null }

/**
 * What a person was shown for this very call, while its request waits or is carried out; null when nobody was asked yet. A request for many
 * posts reads the same until it is answered: the yes then covers the posts it named that are still as they were, and no other.
 */
export async function askedRequest(ctx: ActionContext): Promise<Asked | null> {
  if (!ctx.agent) return null
  const saved = await ctx.db.prepare(`SELECT json_extract(saved,'$.summary') AS summary,json_extract(saved,'$.classes') AS classes,json_extract(saved,'$.standing.surface') AS kind FROM agent_door_approvals
    WHERE state IN ('pending','executing') AND json_extract(saved,'$.decision_id')=?`).bind(ctx.operationId).first<{ summary: string | null; classes: string; kind: string | null }>()
  if (!saved?.summary) return null
  const { target, recipients, amount, payee, role, text, items } = JSON.parse(saved.summary) as ApprovalSummary
  // The door adds its own parts, such as the record's address, to what the action said.
  return { summary: JSON.parse(JSON.stringify({ text, target, recipients, amount, payee, role, items })) as ApprovalSummary, classes: JSON.parse(saved.classes) as ClassAndFacts[], kind: saved.kind }
}
