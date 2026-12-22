import { runtimeBindings } from '../../auth.server'
import { allowedTools, runAsPerson } from '../actions/runner.ts'
import { allowImports, issueCredential, listCredentials, revokeCredential } from '../agent-door/credentials.ts'
import { agentOverview } from '../agent-door/overview.ts'
import { policyAnswersResponse } from '../agent-door/policy-answers.ts'
import { checkedAsset } from '../handoffs/asset.ts'
import type { StumpEnv } from '../env.ts'
import type { StumpTool } from '../actions/types.ts'
import type { InvitationDelivery } from '../people/invite.ts'
import { stumpTools } from '../tools/index.ts'
import { priceReviver } from '../lib/x/charge.ts'
import { readJsonObject } from './body.ts'
import { answer, json, personContext, refusal, signedIn } from './person.ts'

const MiB = 1024 * 1024
/** Bodies of a few short fields: an agent credential's name. */
const SMALL_BODY = 16 * 1024
/** The longest string any of a tool's arguments may hold. */
const longest = (value: unknown): number => !value || typeof value !== 'object' ? 0
  : Math.max(typeof (value as { maxLength?: unknown }).maxLength === 'number' ? (value as { maxLength: number }).maxLength : 0, ...Object.values(value).map(longest))
const limits = new Map<StumpTool, number>()
/** A tool's request body cap: 1 MiB or a little over its longest argument (an image's base64) when that is larger. */
function bodyLimit(tool: StumpTool): number {
  let limit = limits.get(tool)
  if (limit === undefined) limits.set(tool, limit = Math.max(MiB, longest(tool.actions) + 64 * 1024))
  return limit
}

/**
 * The person door under /app/api: the UI's own actions, run as the signed-in
 * person with the same arguments, results and refusal codes as the MCP tools,
 * and the agent credentials a person issues for their own agent.
 */
export async function personDoorResponse(request: Request, original: StumpEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname
  if (!path.startsWith('/app/api/')) return null
  const env = runtimeBindings(original)
  const who = await signedIn(request, env)
  if ('refused' in who) return who.refused
  const { person } = who
  return answer(async () => {
    if (path === '/app/api/me') {
      if (request.method !== 'GET') return refusal('method_not_allowed')
      return json({ person: { id: person.id, email: person.email, display_name: person.display_name, role: person.role, connection: person.connection }, actions: allowedTools(stumpTools, person.role) })
    }
    if (path === '/app/api/actions') {
      if (request.method !== 'GET') return refusal('method_not_allowed')
      // `titles` names every action in its own words, so a screen that lists what an agent did never shows a tool id.
      return json({ actions: allowedTools(stumpTools, person.role), titles: Object.fromEntries(stumpTools.map(tool => [tool.name, tool.title])) })
    }
    const asset = /^\/app\/api\/handoffs\/([a-zA-Z0-9_-]+)\/assets\/([a-zA-Z0-9_-]+)$/.exec(path)
    if (asset) {
      if (request.method !== 'GET') return refusal('method_not_allowed')
      const params = new URL(request.url).searchParams
      return checkedAsset(personContext(request, env, person), asset[1]!, asset[2]!, params.get('brief'), params.get('item'))
    }
    const action = /^\/app\/api\/actions\/([a-z0-9._-]+)$/.exec(path)
    if (action) {
      if (request.method !== 'POST') return refusal('method_not_allowed')
      const tool = stumpTools.find(item => item.name === action[1])
      if (!tool) return refusal('unknown_tool', { tool: action[1] })
      const args = await readJsonObject(request, bodyLimit(tool), tool.name === 'stump.setup.apps' ? priceReviver : undefined)
      if (args === 'too_large') return refusal('request_too_large', { max_bytes: bodyLimit(tool) })
      if (!args) return refusal('invalid_arguments')
      // The native owner handoff belongs only to this response, outside the shared tool result.
      const invite = tool.name === 'stump.team.manage' && args.action === 'invite'
      let invitationDelivery: InvitationDelivery | undefined
      const context = personContext(request, env, person, invite ? delivery => { invitationDelivery = delivery } : undefined)
      const result = await runAsPerson(tool, args, context)
      return json({ result, invitationDelivery })
    }
    if (path === '/app/api/agent-credentials') {
      if (request.method === 'GET') {
        const admin = person.role === 'owner' || person.role === 'admin'
        const items = (await listCredentials(env.DB, admin ? null : person.id)).map(row => ({ client_id: row.client_id, name: row.name, person_id: row.person_id,
          created_at: new Date(row.created_at).toISOString(), revoked_at: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(), may_import: row.may_import === 1 }))
        return json({ items, total: items.length })
      }
      if (request.method !== 'POST') return refusal('method_not_allowed')
      const input = await readJsonObject(request, SMALL_BODY)
      if (input === 'too_large') return refusal('request_too_large', { max_bytes: SMALL_BODY })
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 80) return refusal('invalid_arguments', { field: 'name' })
      return json(await issueCredential(env.DB, person.id, name), 201)
    }
    // Settings · Agents for the people who answer for agents: the policy as it stands and this week's counts.
    if (path === '/app/api/agent-overview') {
      if (request.method !== 'GET') return refusal('method_not_allowed')
      if (!['owner', 'admin', 'editor'].includes(person.role)) return refusal('forbidden')
      return json(await agentOverview(env, Date.now()))
    }
    if (path === '/app/api/agent-policy/answers') return policyAnswersResponse(request, env.DB, person)
    const revoke = /^\/app\/api\/agent-credentials\/([A-Za-z0-9_-]{1,80})\/revoke$/.exec(path)
    if (revoke) {
      if (request.method !== 'POST') return refusal('method_not_allowed')
      const owner = await env.DB.prepare('SELECT person_id FROM stump_agent_credentials WHERE client_id=?').bind(revoke[1]).first<{ person_id: string }>()
      if (!owner) return refusal('not_found', { client_id: revoke[1] })
      // A person revokes their own agents; owners and admins revoke anyone's.
      if (owner.person_id !== person.id && person.role !== 'owner' && person.role !== 'admin') return refusal('forbidden')
      await revokeCredential(env.DB, revoke[1]!)
      return json({ client_id: revoke[1], revoked: true })
    }
    // Imports are a permission of their own: the owner gives it to one of their own agents and takes it back.
    const imports = /^\/app\/api\/agent-credentials\/([A-Za-z0-9_-]{1,80})\/import$/.exec(path)
    if (imports) {
      if (request.method !== 'POST') return refusal('method_not_allowed')
      const input = await readJsonObject(request, SMALL_BODY)
      if (input === 'too_large') return refusal('request_too_large', { max_bytes: SMALL_BODY })
      if (typeof input?.allowed !== 'boolean') return refusal('invalid_arguments', { field: 'allowed' })
      const agent = await env.DB.prepare('SELECT person_id FROM stump_agent_credentials WHERE client_id=? AND revoked_at IS NULL').bind(imports[1]).first<{ person_id: string }>()
      if (person.role !== 'owner' || agent && agent.person_id !== person.id) return refusal('forbidden', { reason: 'The owner allows imports, for an agent that acts for them.' })
      if (!agent || !await allowImports(env.DB, imports[1]!, input.allowed)) return refusal('not_found', { client_id: imports[1] })
      return json({ client_id: imports[1], may_import: input.allowed })
    }
    return refusal('not_found')
  })
}
