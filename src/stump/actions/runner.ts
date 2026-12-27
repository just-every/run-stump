import type { ApprovalSummary, ClassAndFacts, JsonSchema, JsonSchemaObject, ToolContext, ToolDefinition } from '../../modules/agent-door/index.ts'
import { schemaProblems, validateSchema } from '../../modules/agent-door/json-schema.ts'
import { askedReach } from '../agent-door/asked-reach.ts'
import { BANNED_ACTS, refuse, refuseAct } from './refusals.ts'
import type { ActionContext, Args, StumpAction, StumpTool } from './types.ts'

const ACTION = { type: 'string', minLength: 1, maxLength: 64 } satisfies JsonSchema
/** Arguments every door takes on every call, whether or not the action reads them. */
const DOOR_KEYS = ['idempotency_key', 'expected_revision'] as const
const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)

/** One action in a few words for an agent reading the schema: "create (needs format; takes text, parts, ...)". */
function actionWords(name: string, action: StumpAction): string {
  const required = action.required ?? [], optional = Object.keys(action.properties ?? {}).filter(key => !required.includes(key))
  const parts = [required.length ? `needs ${required.join(', ')}` : '', optional.length ? `takes ${optional.join(', ')}` : ''].filter(Boolean)
  return parts.length ? `${name} (${parts.join('; ')})` : name
}

/**
 * The tool's one input schema: `action`, naming the actions the tool runs and what each needs, plus every property any action reads.
 * A banned act asked for by name (`like`, `repost`) is outside the list and still answers act_refused, never a schema error:
 * resolveAction reads every call the schema refuses before anything answers it.
 */
export function toolSchema(tool: StumpTool): JsonSchemaObject {
  const names = Object.keys(tool.actions).filter(name => !tool.actions[name]!.personOnly)
  const properties: Record<string, JsonSchema> = {
    action: { ...ACTION, enum: names, description: `What to do: ${names.map(name => actionWords(name, tool.actions[name]!)).join('. ')}.` },
  }
  for (const name of names) {
    const action = tool.actions[name]!
    for (const [key, schema] of Object.entries(action.properties ?? {})) {
      if (key === 'action' || (DOOR_KEYS as readonly string[]).includes(key)) throw new TypeError(`${tool.name}.${name} declares reserved argument ${key}`)
      if (Object.hasOwn(properties, key) && canonical(properties[key]) !== canonical(schema)) throw new TypeError(`${tool.name} declares ${key} two ways`)
      properties[key] = schema
    }
  }
  // Closed: the agent door refuses an argument no action declares, naming it, before the tool runs.
  return { type: 'object', properties, required: ['action'], additionalProperties: false }
}

/**
 * The action's own arguments, or invalid_arguments naming every place to correct in
 * `problems`, with what fits there. `field` is the first the action does not take, else
 * the first it needs, else the first wrong value. Nothing a caller sends is dropped silently.
 */
function checkArguments(name: string, action: StumpAction, args: Args) {
  const properties = action.properties ?? {}, required = action.required ?? []
  const schema: JsonSchemaObject = { type: 'object', properties: { action: ACTION, ...properties }, required: ['action', ...required], additionalProperties: false }
  if (validateSchema(schema, args)) return
  const { problems, more } = schemaProblems(schema, args)
  const stray = Object.keys(args).find(key => key !== 'action' && !Object.hasOwn(properties, key))
  const missing = required.find(key => args[key] === undefined)
  const wrong = Object.keys(args).find(key => key !== 'action' && Object.hasOwn(properties, key) && !validateSchema(properties[key]!, args[key]))
  refuse('invalid_arguments', { action: name, ...(stray ? { field: stray, reason: `${name} does not take ${stray}.` }
    : missing ? { field: missing, reason: `${name} needs ${missing}.` } : wrong ? { field: wrong } : {}), problems, ...(more ? { more_problems: true } : {}) })
}

const widensOwn = (authority: { subject: string; widens: boolean } | null, ctx: ActionContext) =>
  !!authority?.widens && [ctx.person.id, ctx.person.email, ctx.agent?.id].some(id => id?.toLowerCase() === authority.subject.trim().toLowerCase())

/** A shared tool stays visible while at least one action is available through this door. */
export const mayUse = (tool: StumpTool, role: ActionContext['person']['role'], door: 'person' | 'mcp' = 'person') =>
  Object.values(tool.actions).some(action => (door === 'person' || !action.personOnly) && action.roles.includes(role))

/**
 * The action a call names, after the checks every door applies in the same
 * order: a tool outside the person's list (forbidden), refused acts
 * (act_refused with rule and source), unknown actions, an argument naming a
 * banned act and the action's own product rules (act_refused), a call that would widen
 * the caller's own authority (self_escalation, whatever their role or the
 * company policy), the person's role, then the action's own arguments.
 * `args` holds what the caller sent, without idempotency_key and expected_revision.
 */
export async function resolveAction(tool: StumpTool, args: Args, ctx: ActionContext): Promise<StumpAction> {
  if (!mayUse(tool, ctx.person.role)) refuse('forbidden', { tool: tool.name, role: ctx.person.role })
  const name = String(args.action ?? '')
  const action = Object.hasOwn(tool.actions, name) ? tool.actions[name] : undefined
  if (!action) {
    const rule = tool.refused?.[name] ?? (Object.hasOwn(BANNED_ACTS, name) ? BANNED_ACTS[name] : undefined)
    if (rule) await refuseAct(ctx, tool.name, name, rule, { action: name })
    refuse('unknown_action', { action: name, actions: Object.keys(tool.actions).filter(key => !ctx.agent || !tool.actions[key]!.personOnly) })
  }
  // An argument the action does not take that names a banned act (`auto_reply`, `like`, ...) is that act asked for by name.
  const banned = Object.keys(args).find(key => !Object.hasOwn(action.properties ?? {}, key) && Object.hasOwn(BANNED_ACTS, key))
  if (banned) await refuseAct(ctx, tool.name, name, BANNED_ACTS[banned]!, { action: name, field: banned })
  if (action.personOnly && ctx.agent) refuse('person_only', { action: name })
  if (action.refuses) await action.refuses(args, ctx)
  const allowed = action.roles.includes(ctx.person.role)
  if (action.authority) {
    // A record the person may not act on reads as forbidden, never as found or missing.
    const authority = await action.authority(args, ctx).catch(error => { if (!allowed) refuse('forbidden', { action: name, role: ctx.person.role }); throw error })
    if (widensOwn(authority, ctx)) refuse('self_escalation')
  }
  if (!allowed) refuse('forbidden', { action: name, role: ctx.person.role })
  checkArguments(name, action, args)
  return action
}

/** The person door: the same action, arguments, refusals and result as the MCP tool. */
export async function runAsPerson(tool: StumpTool, input: Args, ctx: ActionContext): Promise<unknown> {
  const { idempotency_key: _key, expected_revision: expected, ...args } = input
  const action = await resolveAction(tool, args, ctx)
  let checkedRevision
  if (expected !== undefined && action.revision) {
    checkedRevision = await action.revision(args, ctx)
    if (expected !== checkedRevision) refuse('revision_conflict', { current_revision: checkedRevision })
  }
  await action.classify(args, ctx)
  return action.run(args, checkedRevision === undefined ? ctx : { ...ctx, checkedRevision })
}

const SHOWN = 1000
const said = (value: string) => value.length > SHOWN ? `${value.slice(0, SHOWN)}… (${value.length} characters in all)` : value

/** One argument in words. A secret stays out; an address given as a secret says which host it reaches. */
function argumentWords(value: unknown, declared: JsonSchema | undefined): string {
  const schema = declared as { writeOnly?: boolean; items?: JsonSchema; properties?: Record<string, JsonSchema> } | undefined
  if (schema?.writeOnly) return typeof value === 'string' && /^https?:/i.test(value) && URL.canParse(value) ? `an address at ${new URL(value).host}` : 'given, not shown'
  if (typeof value === 'string') return /^[A-Za-z0-9+/=_-]{200,}$/.test(value) ? `${value.length} characters of data` : said(value)
  if (Array.isArray(value)) return value.map(item => argumentWords(item, schema?.items)).join(', ') || 'none'
  if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key.replace(/_/g, ' ')} ${argumentWords(item, schema?.properties?.[key])}`).join(', ')
  return String(value)
}

/** What the call asks for beyond the record its summary already names, so whoever decides reads the values that will be set. */
function argumentLines(action: StumpAction, args: Args, target: ApprovalSummary): string[] {
  const named = [target.target?.id, target.target?.name, target.target?.email, target.role]
  return Object.entries(action.properties ?? {}).filter(([key]) => args[key] !== undefined && !named.includes(String(args[key])))
    .map(([key, schema]) => `${key[0]!.toUpperCase()}${key.slice(1).replace(/_/g, ' ')}: ${argumentWords(args[key], schema)}`)
}

/** The summary last computed for a call's arguments: at an approved run, the one compared with the approver's. */
const summaries = new WeakMap<Args, ApprovalSummary>()
/** The classes last computed for a call's arguments: the ones the policy decided it on. */
const decisions = new WeakMap<Args, ClassAndFacts[]>()

/** The MCP door: the Base agent door runs this definition through its policy, approval, idempotency, Pause and audit. */
export function doorTool(tool: StumpTool, context: (ctx: ToolContext) => Promise<ActionContext>): ToolDefinition {
  const actions = Object.values(tool.actions)
  const resolved = async (args: Args, toolContext: ToolContext) => {
    const ctx = await context(toolContext)
    return { ctx, action: await resolveAction(tool, args, ctx) }
  }
  const governs = tool.classes.some(cls => cls === 'access' || cls === 'security')
  const writes = actions.filter(action => !action.read), names = writes.some(action => action.reads)
  if (names && !writes.every(action => action.reads)) throw new TypeError(`${tool.name}: every action that writes names the records it rests on, or none does`)
  return {
    name: tool.name, title: tool.title, description: tool.description, scope: tool.scope, clauses: tool.clauses, classes: tool.classes,
    readOnly: actions.every(action => action.read), inputSchema: toolSchema(tool), outputSchema: { type: 'object' },
    ...(tool.untrusted ? { untrusted: true } : {}),
    // A read action of a tool that also writes reads current records on every call, with or without a key.
    ...(actions.some(action => action.read) && !actions.every(action => action.read)
      ? { readsFor: (args: Args) => { const name = String(args.action ?? ''); return Object.hasOwn(tool.actions, name) && tool.actions[name]!.read === true } } : {}),
    ...(actions.some(action => action.imports) ? { imports: (args: Args) => {
      const name = String(args.action ?? ''), mark = Object.hasOwn(tool.actions, name) ? tool.actions[name]!.imports : undefined
      return typeof mark === 'function' ? mark(args) : mark === true
    } } : {}),
    async classify(args, toolContext, completed) {
      const { ctx, action } = await resolved(args, toolContext), found = await action.classify(args, ctx, completed)
      const classes = completed ? found : await askedReach(ctx, tool.name, found)
      decisions.set(args, classes)
      return classes
    },
    async summary(args, toolContext) {
      const { ctx, action } = await resolved(args, toolContext)
      const own: ApprovalSummary = action.summary ? await action.summary(args, ctx) : { target: { name: `${tool.name} ${String(args.action)}` } }
      // An action that names no facts of its own shows what it was asked to do. As `text`, which the door lets go of when the request closes.
      const asked = own.items || own.text ? [] : argumentLines(action, args, own)
      const summary = asked.length ? { ...own, text: asked.join('\n') } : own
      summaries.set(args, summary)
      return summary
    },
    async target(args, toolContext) { const { ctx, action } = await resolved(args, toolContext); return action.target ? action.target(args, ctx) : null },
    ...(tool.standing ? { standing: { words: tool.standing, async kind(args: Args, toolContext: ToolContext) { const { ctx, action } = await resolved(args, toolContext); return action.kind ? action.kind(args, ctx) : null } } } : {}),
    ...(governs ? { async authority(args: Args, toolContext: ToolContext) { const { ctx, action } = await resolved(args, toolContext); return action.authority ? action.authority(args, ctx) : null } } : {}),
    ...(actions.some(action => action.revision) ? { async revision(args: Args, toolContext: ToolContext) { const { ctx, action } = await resolved(args, toolContext); return action.revision ? action.revision(args, ctx) : null } } : {}),
    ...(names ? { async reads(args: Args, toolContext: ToolContext) { const { ctx, action } = await resolved(args, toolContext); return action.reads!(args, ctx) } } : {}),
    async run(args, toolContext) {
      const { ctx, action } = await resolved(args, toolContext), approved = ctx.approvers.length ? summaries.get(args) : undefined
      const result = await action.run(args, { ...ctx, decided: decisions.get(args), ...(approved ? { approved } : {}) })
      return { result, ...(action.outcome ? { resources: action.outcome(result, ctx) } : {}) }
    },
  }
}

/** The tool names a person may run: those with at least one action their role allows. */
export const allowedTools = (tools: readonly StumpTool[], role: ActionContext['person']['role']) =>
  tools.filter(tool => mayUse(tool, role)).map(tool => tool.name)
