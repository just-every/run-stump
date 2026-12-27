import { createAgentDoor, operatorAuthPeople, prepareBearerWrite, type PeopleAdapter, type Person, type ToolContext, type Trust } from '../../modules/agent-door/index.ts'
import { withMoneyDisplay } from '../../modules/agent-door/page-words.ts'
import { queueCursor } from '../../modules/agent-door/queue.ts'
import { priceReviver, validateXPriceTable } from '../lib/x/charge.ts'
import { headerName, versions } from '../../modules/agent-door/wire.ts'
import { operatorAuth, runtimeBindings } from '../../auth.server'
import { doorTool, mayUse } from '../actions/runner.ts'
import type { ActionContext } from '../actions/types.ts'
import { refuse } from '../actions/refusals.ts'
import { stumpAnswers } from './answers.ts'
import type { StumpEnv } from '../env.ts'
import { isRole } from '../people/roles.ts'
import { readPerson, resolvePerson } from '../people/store.ts'
import { stumpTools } from '../tools/index.ts'
import { accessVersion, authenticateCredential, currentScopes, OWN_KEYS, SPECIALIST } from './credentials.ts'
import { agentDoorTrust } from './trust.ts'
import { outsideList } from '../inbox/outside.ts'
import { baseInvite } from '../people/invite.ts'
import { seal, unseal } from '../accounts/seal.ts'
import { docsUrl } from '../docs.ts'

export const capabilities = ['tools', 'policy', 'pause', 'audit', 'idempotency'] as const
const nativeTools = new Map(stumpTools.map(tool => [tool.name, tool]))
export const toolScopes = () => [...new Set(stumpTools.map(tool => tool.scope))].sort()

export { agentDoorTrust }

/**
 * Base people, seen through Stump's team: an operator acts only while they are
 * an active Stump person, with their Stump role. Owners and admins and editors
 * map to the Business roles the policy's approver references name.
 */
export function stumpPeople(env: StumpEnv): PeopleAdapter {
  const base = operatorAuthPeople({ db: env.DB, session: request => operatorAuth(env).getSession(request),
    // Paired, a session that only shows somebody holds the deployment reads and never decides; the Business's signed Open
    // proves the owner without mail. An installation with no Business has nobody to open it, so its owner's session decides.
    ...agentDoorTrust(env) ? { provesPerson: (request: Request) => operatorAuth(env).provesPerson!(request) } : {},
    // A key outlives the session that makes it, so an owner whom mail reaches shows once more that it is them.
    provenNow: request => operatorAuth(env).provenWhereMailReaches!(request) })
  const overlay = async (person: Person | null): Promise<Person | null> => {
    if (!person) return null
    const member = person.active ? await resolvePerson(env.DB, { id: person.id, email: person.email, displayName: person.name, role: person.role, status: 'active' }) : null
    return member ? { ...person, name: member.display_name, role: member.role } : { ...person, active: false }
  }
  return {
    person: async id => overlay(await base.person(id)),
    sponsor: async claims => overlay(await base.sponsor(claims)),
    session: async request => overlay(await base.session(request)),
    ...base.provesPerson ? { provesPerson: base.provesPerson } : {},
    provenNow: base.provenNow!,
    accessVersion: id => accessVersion(env.DB, id),
    businessMember: base.businessMember,
    businessStopped: base.businessStopped,
    businessRunningSql: base.businessRunningSql,
    businessRole: person => person.role === 'owner' ? 'owner' : person.role === 'admin' || person.role === 'editor' ? 'editor' : null,
  }
}

/** The native context every Stump action runs with when an agent calls it. */
async function agentContext(env: StumpEnv, toolContext: ToolContext): Promise<ActionContext> {
  const person = await readPerson(env.DB, toolContext.person.id)
  if (!person || person.status !== 'active') refuse('unauthenticated')
  const agent = { id: toolContext.agent.id, name: toolContext.agent.name }
  return {
    db: env.DB, env, person, agent, consent: toolContext.consent ?? null, scopes: toolContext.scopes, door: toolContext.door === 'embedded' ? 'embedded' : 'mcp', approvers: toolContext.approvers,
    standing: toolContext.standing ?? null,
    // The door checks the agent, tool, exact request digest and original policy facts.
    // Read only the original job and version markers, including an approved result.
    // Never identify a completed job by its words, due time or a later reservation.
    completedHandoff: () => env.DB.prepare(`WITH prior AS (
      SELECT COALESCE(a.result,c.outcome) AS answer FROM agent_door_calls c
      LEFT JOIN agent_door_approvals a ON a.id=json_extract(c.outcome,'$.approval.id')
      WHERE c.agent=? AND c.key=?)
      SELECT json_extract(answer,'$.result.id') AS id,json_extract(answer,'$.result.revision') AS revision,
        json_extract(answer,'$.result.item_id') AS item_id,json_extract(answer,'$.result.checked_revision') AS checked_revision,
        json_extract(answer,'$.result.current_item_revision') AS current_item_revision,json_extract(answer,'$.result.step.may_post') AS may_post
      FROM prior WHERE json_extract(answer,'$.outcome')='done'`).bind(agent.id, toolContext.idempotencyKey).first(),
    bearerWrite: (sql, ...values) => prepareBearerWrite(toolContext, sql, ...values),
    approvalBatch: toolContext.approvalBatch, confirmRead: toolContext.confirmRead,
    operationId: toolContext.operationId, now: toolContext.now, emit: toolContext.emit,
    admin: baseInvite(env, operatorAuth(env).delegatedAdministration({ personId: person.id, agentId: agent.id, auditLabel: toolContext.actor.label })),
  }
}

/** What a company's agent reads first: what Stump is for, the routine work it does here, where that work waits, and the guide. */
const INSTRUCTIONS = `the company's earned channels: its posts, the places worth showing up in, and the replies that come back. Check your scopes and sponsor role before using the catalog. With a key that only looks, read with stump.desk.read and ask the owner for a key that works before you promise a change. For what waits for the person, read stump.desk.read approvals and inbox. On a new installation read stump.desk.read accounts and tracking_rules first, then follow First post in the guide. Start from a connected changelog or a sourced opportunity. Read a new venue's rules page with stump.venues.rules check_page and record what it says before drafting there. Check the exact venue, account and act, draft with stump.drafts.write and check it with stump.drafts.check. Use stump.items.schedule to deliver an eligible post under the company's policy and Pause. Read back the result. For X or LinkedIn member posts use stump.engagement.read history, collect if authorized, then history. Check the inbox and answer relevant replies when permitted. To move a company in from another tool, use stump.data.import: preview, apply, read back, and undo if asked. It is listed once the owner presses Allow imports beside you under Settings, Agents. Read the guide for that tool first: ${docsUrl('switch-from-buffer')} for Buffer, ${docsUrl('switch-from-metricool')} for Metricool, Later or any tool without a guide of its own. Use stump.calendar.plan release_import only with the recorded clearance of the old tool's queue. Each day read stump.calendar.notices list, or stump.desk.read notices with a key that only looks: posts that failed, are not confirmed or are held, and requests to post that wait for a yes. Every other request that waits is only in stump.desk.read approvals, so read that too. Tell your person yourself what it says no mail has told them. Stump tells nobody when a hand-off is due or a reply comes in, so do the daily check in the guide and report it. For an uncertain send, reconcile existing delivery evidence first. Resume a verified partial Bluesky thread or cancel its remainder with stump.drafts.revise discard and after_post under company policy. If the venue or provider reserves a permitted step for a person, give the named person that step and its source, then verify and continue. For a saved draft, read stump.drafts.revise get. Pass its id as item_id and revision as expected_revision to stump.handoffs.prepare with the same member, venue and product. Leave out text and generate. Reopen any existing job with stump.handoffs.manage get before retrying. Where the author must write their own words, prepare facts only. Skip forbidden promotion. For an outside-thread community reply inspect stump.drafts.check answer_review, have an independent authorized reviewer use decide_answer with reasons under company policy or escalate to an editor in Compose, then recheck and pass the current answer_review_id to stump.handoffs.prepare. For a company's Facebook Page and Instagram account follow ${docsUrl('local-company')}. Guide: ${docsUrl('agents')}.`

// The door's own request limit (Base modules/agent-door/README.md). A file argument keeps its own lower limit.
export const MCP_BODY_BYTES = 8 * 1024 * 1024

// Keep the original spelling for price edits. Base authenticates, caps and
// parses the request first. Only the setup tool needs the raw numeric tokens.
// Older MCP clients may omit the name header.
export async function handleAgentDoor(env: StumpEnv, request: Request) {
  const name = headerName(request.headers.get('mcp-name'))
  const input = request.body
  if (!input || new URL(request.url).pathname !== '/mcp' || request.method !== 'POST' ||
      name && name !== 'stump.setup.apps' || Number(request.headers.get('content-length')) > MCP_BODY_BYTES)
    return stumpAgentDoor(env).handle(request)

  // Observe only bytes the authenticated, capped reader pulls. A second
  // branch from Request.clone() could stall cancellation of a large upload.
  const chunks: Uint8Array[] = []
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= input.getReader()
      const part = await reader.read()
      if (part.done) controller.close()
      else { chunks.push(part.value); controller.enqueue(part.value) }
    },
    cancel(reason) { return reader?.cancel(reason) },
  }, { highWaterMark: 0 })
  let checked = false
  function checkPrices() {
    if (checked) return
    const decoder = new TextDecoder()
    const text = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
    const args = JSON.parse(text, priceReviver)?.params?.arguments
    if (args?.action === 'set_prices') {
      const result = validateXPriceTable(args.prices)
      if (!result.ok) refuse('invalid_arguments', { field: result.field, reason: result.error })
    }
    checked = true
  }
  return stumpAgentDoor(env, checkPrices).handle(new Request(request, { body }))
}

export function stumpAgentDoor(original: StumpEnv, checkPrices?: () => void) {
  const env = runtimeBindings(original)
  return createAgentDoor({
    seed: 'stump', name: 'Stump', specialist: SPECIALIST, instructions: INSTRUCTIONS, origin: env.AUTH_ORIGIN, db: env.DB, trust: agentDoorTrust(env),
    capabilities: [...capabilities],
    // Beside the owner's switch for all agents ("Records coming in"), an agent still needs leave of its own: the
    // owner's "Allow imports" on its key, or stump:import in a Business agent's token (credentials.ts).
    imports: { setting: env.RER_IMPORT_DOOR },
    limits: { maxBodyBytes: MCP_BODY_BYTES },
    answers: stumpAnswers,
    tools: [...stumpTools.map(tool => withMoneyDisplay(doorTool(tool, toolContext => {
      if (tool.name === 'stump.setup.apps') checkPrices?.()
      return agentContext(env, toolContext)
    }), {
      money: { USD: 'major' }, summary: { USD: 'major' },
    })), outsideList],
    ownKeys: OWN_KEYS,
    people: stumpPeople(env),
    // stumpPeople already resolved the live native role. Base owns scopes and built-ins.
    filterTools({ person }, names) {
      const role = person.role
      return names.filter(name => {
        // What waits from outside is the inbox's, so only its readers are offered the list.
        const tool = nativeTools.get(name === outsideList.name ? 'stump.inbox.triage' : name)
        return !tool || (isRole(role) && mayUse(tool, role, 'mcp'))
      })
    },
    localCredentials: request => authenticateCredential(env.DB, request, toolScopes()),
    currentScopes: principal => currentScopes(env.DB, principal),
    // A key, password or webhook an agent's held call carries waits sealed under the installation key.
    sealing: { seal: (purpose, value) => seal(env, purpose, value), open: (purpose, sealed) => unseal(env, purpose, sealed) },
    notTools: [
      { clauses: ['STUMP-INBOX-005'], reason: 'screen' },
      { clauses: ['STUMP-MOBILE-001', 'STUMP-MOBILE-002', 'STUMP-DRAFT-013'], reason: 'device' },
    ],
  })
}

const PROTOCOL_HINT = `Set MCP-Protocol-Version to 2026-07-28, 2025-11-25 or 2025-06-18. Initialize can name its version in params.protocolVersion. Other headerless requests use 2025-06-18. With 2026-07-28, send Mcp-Method and params._meta["io.modelcontextprotocol/protocolVersion"] after initialization, plus Mcp-Name for tools/call. See ${docsUrl('agents')}.`

/**
 * The door refuses a request whose protocol headers are missing or disagree
 * (-32020 HeaderMismatch) or whose version it does not speak (-32022). The code
 * and message stay Base's; Stump adds data.hint saying exactly what to send.
 */
export async function withProtocolHint(response: Response): Promise<Response> {
  if (response.status < 400 || !(response.headers.get('content-type') ?? '').includes('json')) return response
  const body = await response.clone().json().catch(() => null) as { error?: { code?: number; data?: Record<string, unknown> } } | null
  if (!body?.error || (body.error.code !== -32020 && body.error.code !== -32022)) return response
  body.error.data = { ...(body.error.data ?? {}), supported: versions, hint: PROTOCOL_HINT }
  const headers = new Headers(response.headers); headers.delete('content-length')
  return new Response(JSON.stringify(body), { status: response.status, statusText: response.statusText, headers })
}

// Validate the raw query before the app router can coerce an ambiguous cursor.
export function agentPageError(url: URL): Response | null {
  if (queueCursor(url.searchParams, 'approvalsAfter') === null || queueCursor(url.searchParams, 'reviewsAfter') === null) {
    return new Response('Invalid page. Open /agents to start again.', { status: 400, headers: { 'cache-control': 'no-store' } })
  }
  return null
}

/** One path scheme (U17): Base's /agents dashboard is Settings · Agents in the app; its approval pages and doors stay at /agents/... */
export function agentsPageRedirect(request: Request): Response | null {
  const url = new URL(request.url)
  if ((url.pathname !== '/agents' && url.pathname !== '/agents/') || !['GET', 'HEAD'].includes(request.method)) return null
  return agentPageError(url) ?? new Response(null, { status: 302, headers: { location: '/app/settings/agents' + url.search, 'cache-control': 'no-store' } })
}
