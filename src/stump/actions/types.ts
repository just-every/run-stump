import type { ToolContext, ApprovalSummary, ClassAndFacts, ClassId, JsonSchema, NativeTarget } from '../../modules/agent-door/index.ts'
import type { StumpEnv } from '../env.ts'
import type { StumpPerson } from '../people/store.ts'
import type { Role } from '../people/roles.ts'
import type { RuleSource } from './refusals.ts'

/** Base operator administration, bound to the door the call came through. */
export interface TeamAdmin {
  /** Sends Base's invitation for a new email, or for one whose invitation has run out, and answers the operator id, whether a mail went, and what they already have where none was tried. */
  invite(input: { email: string; displayName: string }): Promise<{ id: string; sent: boolean; has?: 'link' | 'sign_in' }>
  /** A restore holds native sign-in without removing the joined person. Null when this one is not held. */
  reinvite(member: StumpPerson): Promise<{ sent: boolean } | null>
  /** Only the signed-in person door can cancel a native invitation. */
  cancelInvitation?(pending: StumpPerson): Promise<void>
}

/** What every action handler receives, whichever door the call came through. */
export interface ActionContext {
  readonly db: D1Database
  readonly env: StumpEnv
  /** The person acting, or the person an agent acts for, re-read on every call. */
  readonly person: Readonly<StumpPerson>
  /** The agent, when an agent acts for the person. */
  readonly agent: Readonly<{ id: string; name: string }> | null
  /** The Business consent an agent's call came with; absent for a local agent credential and for people. */
  readonly consent?: string | null
  /** The scopes an agent's call came with; absent for people. */
  readonly scopes?: readonly string[]
  readonly door: 'person' | 'mcp' | 'embedded'
  /** People who approved this exact call under the company policy. */
  readonly approvers: readonly Readonly<{ id: string; name: string }>[]
  /** While an approved call runs: the summary those people said yes to, as it still read just before the run. */
  readonly approved?: Readonly<ApprovalSummary>
  /** While an agent's call runs: the classes the company policy decided it on. Records may have changed since; absent for people. */
  readonly decided?: readonly ClassAndFacts[]
  readonly operationId: string
  /** Only for rechecking a completed hand-off mutation before the door returns its receipt. */
  completedHandoff?(): Promise<{ id: string; revision: number; item_id: string | null; checked_revision: number | null;
    current_item_revision: number | null; may_post: number | null } | null>
  /** The expected revision already checked on a person's request, for actions that re-read before writing. */
  readonly checkedRevision?: number | null
  /** During the native run only. Appends the live bearer predicate to trusted SQL. */
  readonly bearerWrite?: (sql: string, ...values: unknown[]) => D1PreparedStatement
  readonly confirmRead?: ToolContext['confirmRead']
  readonly approvalBatch?: ToolContext['approvalBatch']
  /** While an agent's call runs on the owner's lasting yes: the condition its own write carries, false once that yes is taken back. */
  readonly standing?: ToolContext['standing'] | null
  readonly admin: TeamAdmin
  now(): number
  /** Records a change agents can follow (BASE-AGENT-010). */
  emit(type: string, uri: string, data?: Record<string, unknown>): void
}

export type Args = Record<string, unknown>

export interface StumpAction {
  /** Roles that may run this action; an agent has its person's role. */
  roles: readonly Role[]
  /** JSON Schema properties this action reads, and the required ones. */
  properties?: Record<string, JsonSchema>
  required?: string[]
  /** A native attestation that cannot be delegated or advertised to agents. */
  personOnly?: boolean
  /** True when the action changes nothing. */
  read?: boolean
  /** The classes and facts of this exact call, computed from records, never from text in the arguments (D-7). */
  classify(args: Args, ctx: ActionContext, completed?: readonly ClassAndFacts[]): ClassAndFacts[] | Promise<ClassAndFacts[]>
  /** What an approver sees: target, recipients, amount, role or items. */
  summary?(args: Args, ctx: ActionContext): ApprovalSummary | Promise<ApprovalSummary>
  /**
   * The kind of customer send this call is, one of the tool's `standing` words, or null when it sends nothing or carries
   * out what the owner already approved. Read from records, never from the arguments' words.
   */
  kind?(args: Args, ctx: ActionContext): string | null | Promise<string | null>
  /** Access and security actions: whose authority changes and whether it widens. */
  authority?(args: Args, ctx: ActionContext): Promise<{ subject: string; widens: boolean } | null>
  target?(args: Args, ctx: ActionContext): NativeTarget | null | Promise<NativeTarget | null>
  /**
   * Product rules this action meets by what the call asks for (D-1, D-4): checked with the refused acts,
   * before the role and the argument schema, so the call answers act_refused naming its rule (refuseAct).
   */
  refuses?(args: Args, ctx: ActionContext): Promise<void>
  /** The record's current revision; a call with a stale expected_revision answers revision_conflict. */
  revision?(args: Args, ctx: ActionContext): Promise<number | null>
  /**
   * Every record a request for this action rests on, each under a name a person understands: a change to one ends the request
   * while it waits for a yes, and nothing else does. The door asks a whole tool, so either all of its writing actions name theirs or none does.
   */
  reads?(args: Args, ctx: ActionContext): Promise<Record<string, unknown>>
  /**
   * The call brings records in from a file or another service. In a linked Stump the owner's switch "Records coming in" refuses it
   * while it is off. Never on a call that takes an import back or reads how it stands.
   */
  imports?: true | ((args: Args) => boolean)
  run(args: Args, ctx: ActionContext): Promise<unknown>
  /** What the finished call left, each with a link: shown under Result on its approval page. */
  outcome?(result: unknown, ctx: ActionContext): Array<{ uri: string; name: string }>
}

/** One tool, declared once, run by the person door and the MCP door alike. */
export interface StumpTool {
  name: string
  title: string
  description: string
  scope: string
  classes: ClassId[]
  clauses: string[]
  /** The result may contain text supplied by an external source. */
  untrusted?: boolean
  /** The kinds of customer send its actions name in `kind`, each with what the owner's lasting yes to it allows. The first waits for the owner. */
  standing?: Readonly<Record<string, string>>
  actions: Record<string, StumpAction>
  /** Acts this tool never performs, named so a request for one answers act_refused with its rule (D-1, D-4). */
  refused?: Record<string, RuleSource>
}
