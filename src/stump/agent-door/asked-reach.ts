import type { ClassAndFacts } from '../../modules/agent-door/index.ts'
import { decide } from '../../modules/agent-door/policy/decide.ts'
import type { PolicyDocument } from '../../modules/agent-door/policy/document.ts'
import type { ActionContext } from '../actions/types.ts'
import { paired } from '../publish/dispatch.ts'

const publicReach = (classes: readonly ClassAndFacts[]) => classes.find(item => item.class === 'external' && item.facts.counterparty === 'public')

/**
 * How many people follow an account moves with every follower, and says nothing about the post somebody was asked to
 * approve. While a request waits or is carried out, its public keeps the size it had when it was asked, as long as
 * company policy answers both sizes alike. Once policy answers the present size otherwise, that size counts and the
 * request ends. Each send is decided once more on the present size when it goes out (publish/dispatch.ts decideSend).
 */
export async function askedReach(ctx: ActionContext, tool: string, classes: ClassAndFacts[]): Promise<ClassAndFacts[]> {
  const now = ctx.agent && publicReach(classes)
  if (!now) return classes
  const [request, state, agent] = await ctx.db.batch([
    ctx.db.prepare(`SELECT json_extract(saved,'$.classes') AS classes FROM agent_door_approvals
      WHERE state IN ('pending','executing') AND json_extract(saved,'$.decision_id')=? AND json_extract(saved,'$.tool')=?`).bind(ctx.operationId, tool),
    ctx.db.prepare('SELECT envelope,local_document FROM agent_door_state WHERE id=1'),
    ctx.db.prepare('SELECT specialist FROM agent_door_agents WHERE id=?').bind(ctx.agent!.id),
  ])
  const saved = (request!.results[0] as { classes: string } | undefined)?.classes
  const asked = saved && publicReach(JSON.parse(saved) as ClassAndFacts[])
  if (!asked || asked.facts.measure === now.facts.measure) return classes
  const kept = classes.map(item => item === now ? { ...now, facts: { ...now.facts, measure: asked.facts.measure } } : item)
  const held = state!.results[0] as { envelope: string | null; local_document: string | null } | undefined
  const document = paired(ctx.env) ? held?.envelope ? (JSON.parse(held.envelope) as { document?: PolicyDocument | null }).document ?? null : null
    : held?.local_document ? JSON.parse(held.local_document) as PolicyDocument : null
  const specialist = (agent!.results[0] as { specialist: string | null } | undefined)?.specialist ?? null
  const answer = (of: ClassAndFacts[]) => JSON.stringify(decide({ document, revision: null, call: { seed: 'stump', specialist, agent: ctx.agent!.id, classes: of }, usageToday: () => 0 }))
  return answer(kept) === answer(classes) ? kept : classes
}
