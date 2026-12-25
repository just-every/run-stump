import type { ActionContext } from '../actions/types.ts'
import { decide, scopeMatches } from '../../modules/agent-door/policy/decide.ts'
import type { PolicyDocument, Rule } from '../../modules/agent-door/policy/document.ts'
import { answersSends } from '../../modules/agent-door/standing.ts'
import type { ClassId } from '../../modules/agent-door/policy/catalogue.ts'
import { localAuthority, localCredential } from '../agent-door/credentials.ts'
import type { StumpEnv } from '../env.ts'
import { originOf } from '../imports/origin.ts'
import { NOT_PAUSED } from '../items/state.ts'
import { EDITORS } from '../people/roles.ts'
import { SIGNOFF_PENDING } from '../signoff/store.ts'

// The claim that sends an item (STUMP-PUBLISH-006.2), and for an agent's
// send the authority and per-day limits it goes out under, checked at the
// moment it goes out. An agent's authority is checked again at the claim
// itself: the claim only succeeds while everything the decision read is
// unchanged, so a revocation, a Pause, a new policy or another send that
// lands between the check and the claim makes it decide again.

const DAY = 86_400_000
const TRIES = 5
const strictness = { autonomous: 0, review: 1, approval: 2, blocked: 3, unset: 4 } as const
const SENT_STATES = "('posting','posted','partly_posted','uncertain')"

/** Who sends: a person's own act, or an agent acting for its person; `approved` when people approved this very send, `standing` the lasting yes it runs on. A send with no person is the scheduler's. */
export interface Sender { person: string | null; agent: { id: string; consent: string | null } | null; approved?: boolean; standing?: string }
export interface Stop { kind: string; code: string; reason: string }
export type Claim = { claimed: true } | { claimed: false; stop: Stop | null }

export interface SendRow {
  id: string; revision: number; scheduled_at: number | null; account_id: string | null; person_id: string
  scheduled_by: string | null; agent: string | null; options: string
}

export const SENT_ELSEWHERE = 'SELECT id,url,posted_at FROM stump_ledger WHERE id=?'
/**
 * The ledger entry of an imported post that the tool it came from sent itself, as a later file showed. It is
 * read by the entry's own id: an Undo that keeps an edited entry no longer lists it as imported.
 */
export async function sentElsewhere(db: D1Database, row: Pick<SendRow, 'options'>) {
  const origin = originOf(parse(row.options))
  if (!origin) return null
  const sent = await db.prepare(SENT_ELSEWHERE).bind(origin.sent)
    .first<{ id: string; url: string | null; posted_at: number | null }>()
  return sent && { ...sent, tool: origin.tool, posted_at: sent.posted_at === null ? null : new Date(sent.posted_at).toISOString() }
}

interface ScheduledBy { standing?: string; person_id?: string; agent?: { id?: string } | null; consent?: string | null; approved_by?: unknown[] }
const parse = <T>(text: string | null): T | null => text ? JSON.parse(text) as T : null

/** The agent whose authority sends an item the scheduler picks up: the one that scheduled it, else the one that prepared it. */
export function scheduledSender(item: Pick<SendRow, 'scheduled_by' | 'agent'>): Sender {
  const by = parse<ScheduledBy>(item.scheduled_by)
  const agent = item.scheduled_by ? by?.agent : parse<{ id?: string }>(item.agent)
  return { person: null, agent: typeof agent?.id === 'string' && agent.id ? { id: agent.id, consent: by?.consent ?? null } : null }
}

const stops = {
  agent_revoked: 'The agent that scheduled this no longer has access. Review it, then schedule it yourself or drop it.',
  agent_unproven: 'Stump cannot show that the agent that scheduled this still has the company\'s access. Review it, then schedule it yourself or drop it.',
  business_stopped: 'The company\'s Business is stopped, so its agents cannot publish. Review it, then schedule it yourself or drop it.',
  sponsor_unavailable: 'The person this agent acts for can no longer publish to this account. Review it, then schedule it yourself or drop it.',
  agents_paused: 'Its time passed while agents were paused. Reschedule or drop it.',
  policy_unavailable: 'The company\'s agent policy has expired or is not set, so agents cannot publish. Reschedule it once it is renewed, or send it yourself.',
  policy_blocked: 'The company\'s agent policy no longer lets an agent send this. Review it, then schedule it yourself or drop it.',
  standing_withdrawn: 'The owner took back the lasting yes this was scheduled on. Ask again, or schedule it yourself or drop it.',
  policy_approval: 'The company\'s agent policy now needs a person to approve this. Review it, then schedule it yourself or drop it.',
} as const
const stop = (code: keyof typeof stops | 'policy_day_limit', reason: string = stops[code as keyof typeof stops]): Stop => ({ kind: code, code, reason })

interface Snapshot {
  state: { envelope: string | null; local_document: string | null; local_paused: number } | null
  agent: { revoked: number } | null
  specialists: Map<string, string | null>
  credential: { person_id: string; ended: number } | null
  sponsor: { status: string; role: string } | null
  account: { follower_count: number | null; owner_kind: string; owner_person_id: string | null } | null
  stopped: number | null
  sent: Array<{ item_id: string; agent_id: string | null; person_id: string | null; scheduled_by: string | null; agent: string | null; follower_count: number | null; known_reply: number }>
  knownReply: boolean
  claims: number
  /** False once the owner took back the lasting yes this item was scheduled on. */
  standing: boolean
}

const reach = (known: boolean, followers: number | null) => known ? { measure: 1, counterparty: 'known' } : { measure: followers ?? 0, counterparty: 'public' }
/** Whether agent policy comes signed from the Business this installation is paired with, rather than from its own settings. */
export const paired = (env: StumpEnv) => [env.RER_OWNER_CLAIM_ISSUER, env.RER_OWNER_CLAIM_INSTALLATION_ID, env.RER_OWNER_CLAIM_APP_ORIGIN, env.RER_OWNER_CLAIM_PUBLIC_KEYS].some(Boolean)
/** Keep the door's live authority through a queue edit, including a long
 * batch. Policy decisions stay in the door. A concurrent change fences out
 * the write and its history entry, just as it does at the send claim. */
export async function queueGuard(ctx: ActionContext) {
  const { agent, person } = ctx
  if (!agent) return { sql: '1', values: [] }
  const state = await ctx.db.prepare('SELECT local_revision,envelope FROM agent_door_state WHERE id=1')
    .first<{ local_revision: number; envelope: string | null }>()
  const business = paired(ctx.env)
  const policy = business ? `envelope=? AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?)` : 'local_revision=?'
  const authority = ctx.consent && business
    ? { sql: 'EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)', values: [] }
    : localAuthority(agent.id, person.id)
  return {
    sql: `EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0 AND ${policy})
      AND EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)
      AND EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role=?) AND ${authority.sql}`,
    get values() {
      return [...(business ? [state?.envelope ?? null, ctx.now(), agent.id, ctx.consent ?? null] : [state?.local_revision ?? null]),
        agent.id, person.id, person.id, person.role, ...authority.values]
    },
  }
}

/** An inbox reply to someone who engaged first: the door counts it as one known person, not the account's public (inbox/reply.ts replyClasses). */
export const KNOWN_REPLY = (item: string) => `EXISTS(SELECT 1 FROM stump_inbox_items x WHERE x.reply_item_id=${item}.id AND x.engaged_first=1)`
/** A lasting yes counts while it is not taken back and the person who gave it is still the owner. */
const STANDING_YES = `agent_door_standing_approvals WHERE id=? AND revoked_at IS NULL
  AND native_owner IN (SELECT id FROM stump_people WHERE role='owner' AND status='active')`
const claimsToday = 'SELECT COUNT(*) AS n FROM stump_item_history WHERE to_state=\'posting\' AND at>=? AND at<?'

/** Everything an agent's send is decided on, read in one batch so it is one consistent view. */
async function snapshot(db: D1Database, row: SendRow, agentId: string, sponsor: string, day: number, standing: string | undefined): Promise<Snapshot> {
  const [state, agent, agents, credential, person, account, business, sent, reply, claims] = await db.batch([
    db.prepare('SELECT envelope, local_document, local_paused FROM agent_door_state WHERE id=1'),
    db.prepare('SELECT revoked FROM agent_door_agents WHERE id=?').bind(agentId),
    db.prepare('SELECT id, specialist FROM agent_door_agents'),
    localCredential(db, agentId),
    db.prepare('SELECT status, role FROM stump_people WHERE id=?').bind(sponsor),
    db.prepare('SELECT follower_count, owner_kind, owner_person_id FROM stump_accounts WHERE id=?').bind(row.account_id),
    db.prepare('SELECT stopped FROM bs_settings WHERE singleton=1'),
    // Every item that went to its network this UTC day and may be out there, other than this one: one that
    // posted, partly posted or is unconfirmed, and one any part of which the network took before it held or failed.
    db.prepare(`SELECT h.item_id, h.agent_id, h.person_id, i.scheduled_by, i.agent, a.follower_count, ${KNOWN_REPLY('i')} AS known_reply FROM stump_item_history h
      JOIN stump_items i ON i.id=h.item_id LEFT JOIN stump_accounts a ON a.id=i.account_id
      WHERE h.to_state='posting' AND h.at>=? AND h.at<? AND h.item_id<>?
        AND (i.state IN ${SENT_STATES} OR EXISTS(SELECT 1 FROM stump_item_parts p WHERE p.item_id=i.id)) ORDER BY h.at, h.id`).bind(day, day + DAY, row.id),
    db.prepare(`SELECT ${KNOWN_REPLY('i')} AS known_reply FROM stump_items i WHERE i.id=?`).bind(row.id),
    db.prepare(`${claimsToday}`).bind(day, day + DAY),
  ])
  const first = <T>(result: D1Result | undefined) => (result?.results?.[0] as T | undefined) ?? null
  return {
    state: first(state), agent: first(agent), credential: first(credential), sponsor: first(person), account: first(account),
    specialists: new Map((agents!.results as Array<{ id: string; specialist: string | null }>).map(entry => [entry.id, entry.specialist])),
    stopped: first<{ stopped: number }>(business)?.stopped ?? null,
    sent: sent!.results as Snapshot['sent'],
    knownReply: first<{ known_reply: number }>(reply)?.known_reply === 1,
    claims: first<{ n: number }>(claims)?.n ?? 0,
    standing: !standing || !!await db.prepare(`SELECT 1 FROM ${STANDING_YES}`).bind(standing).first(),
  }
}

/**
 * Whether an agent may send this item now. Its access must still stand (its
 * register entry and credential, the Business's revocations, consent and Stop,
 * the person it acts for), agents must not be paused, the company's current
 * policy must let an agent send it, and the public it reaches, added to every
 * agent post already sent this UTC day, must stay within the per-day limits.
 *
 * Each item sent today counts once, measured as admission measures it: a
 * reply to someone who engaged first as one known person, any other post as
 * its account's follower count as Stump last recorded it (refreshed from the
 * network after every post).
 */
function decideSend(env: StumpEnv, row: SendRow, agent: NonNullable<Sender['agent']>, sponsor: string, approved: boolean, view: Snapshot, now: number): Stop | null {
  const pairedInstall = paired(env)
  const envelope = pairedInstall ? parse<{ revoked?: { agents?: string[]; consents?: string[] }; paused?: boolean; exp?: number; document?: PolicyDocument | null }>(view.state?.envelope ?? null) : null
  const local = view.credential
  if (!view.agent || view.agent.revoked || envelope?.revoked?.agents?.includes(agent.id) || (local && (local.ended || local.person_id !== sponsor))
    || (agent.consent && envelope?.revoked?.consents?.includes(agent.consent))) return stop('agent_revoked')
  if (!local) {
    // A Business agent's authority is its consent, which ends with a revocation or a Business stop.
    if (!pairedInstall || !agent.consent) return stop('agent_unproven')
    if (view.stopped !== 0) return stop('business_stopped')
  }
  const person = view.sponsor, account = view.account
  if (person?.status !== 'active' || !EDITORS.includes(person.role as typeof EDITORS[number])
    || (account?.owner_kind === 'person' && account.owner_person_id !== sponsor)) return stop('sponsor_unavailable')
  if (view.state?.local_paused === 1 || envelope?.paused) return stop('agents_paused')
  if (pairedInstall && (!envelope || !envelope.exp || envelope.exp * 1000 <= now)) return stop('policy_unavailable')
  const document = pairedInstall ? envelope?.document ?? null : parse<PolicyDocument>(view.state?.local_document ?? null)
  if (!document) return stop('policy_unavailable')

  const sent = new Map<string, { seed: string; specialist: string | null; agent: string; facts: { measure: number; counterparty: string } }>()
  for (const entry of view.sent) {
    // A send recorded before 0.1.27 names no sender; the scheduler's agent sent it if one scheduled it.
    const by = entry.agent_id ?? (entry.person_id === null ? scheduledSender(entry).agent?.id ?? null : null)
    if (by && !sent.has(entry.item_id)) sent.set(entry.item_id, { seed: 'stump', specialist: view.specialists.get(by) ?? null, agent: by, facts: reach(entry.known_reply === 1, entry.follower_count) })
  }
  const usageToday = (rule: Rule, cls: ClassId) => cls !== 'external' ? 0
    : [...sent.values()].filter(entry => scopeMatches(rule, entry, entry.facts)).reduce((sum, entry) => sum + entry.facts.measure, 0)
  const call = { seed: 'stump', specialist: view.specialists.get(agent.id) ?? null, agent: agent.id,
    classes: [{ class: 'external' as const, facts: reach(view.knownReply, account?.follower_count ?? null) }] }
  const alone = decide({ document, revision: null, call, usageToday: () => 0 })
  if (alone.result === 'blocked' || alone.result === 'unset') return stop('policy_blocked')
  if (alone.result === 'approval' && !approved) return stop('policy_approval')
  // A rule that names sends outside the company is the owner's yes itself; a lasting yes taken back is their no.
  if (!view.standing && !approved && !answersSends(document, call)) return stop('standing_withdrawn')
  const today = decide({ document, revision: null, call, usageToday })
  if (strictness[today.result] <= strictness[alone.result]) return null
  return stop('policy_day_limit', `Sending it now would take agents past one of the company's daily limits (rule ${today.deciding?.rule ?? 'unset'}). Schedule it again or send it yourself.`)
}

/** Why the agent that scheduled this item may not send it unasked as the company's policy stands now, or null when it may. A daily limit is weighed on the day it goes out. */
export async function agentMaySend(env: StumpEnv, row: SendRow, now: number): Promise<Stop | null> {
  const { agent } = scheduledSender(row), by = parse<ScheduledBy>(row.scheduled_by), sponsor = by?.person_id ?? row.person_id
  if (!agent) return null
  const stopped = decideSend(env, row, agent, sponsor, false, await snapshot(env.DB, row, agent.id, sponsor, Math.floor(now / DAY) * DAY, by?.standing), now)
  return stopped?.code === 'policy_day_limit' ? null : stopped
}

/**
 * Claims one item for sending: only while it is still in the state and at the
 * exact revision, time and account that were read, and while no Pause covers it. Two workers
 * firing for the same item make one post (STUMP-PUBLISH-006.2). For an agent's send the
 * decision above is made first and bound into the same write, and the claim records the
 * sending agent, so a second send racing this one counts it or decides again.
 */
export async function claimToSend(env: StumpEnv, row: SendRow, from: 'scheduled' | 'partly_posted', sender: Sender, now: number, reason: string, prefix?: { count: number; accountRevision: number }): Promise<Claim> {
  const db = env.DB
  // The old tool may have sent it after its release here: a file imported since shows that, and it holds instead of going out twice.
  const elsewhere = from === 'scheduled' ? await sentElsewhere(db, row) : null
  if (elsewhere) return { claimed: false, stop: { kind: 'already_posted', code: 'already_posted',
    reason: `${elsewhere.tool} already sent this post${elsewhere.posted_at ? ` at ${elsewhere.posted_at}` : ''}, so it is not sent again. Discard this copy; the ledger holds the one that went out (${elsewhere.id}).` } }
  const base = `id=? AND state=? AND revision=? AND scheduled_at IS ? AND account_id IS ? AND ${NOT_PAUSED('stump_items')}
    AND NOT ${SIGNOFF_PENDING('stump_items', 'stump_items.account_id')}${prefix ? `
    AND (SELECT COUNT(*) FROM stump_item_parts WHERE item_id=stump_items.id)=?
    AND EXISTS(SELECT 1 FROM stump_accounts WHERE id=stump_items.account_id AND revision=? AND state='connected')` : ''}`
  const values = [row.id, from, row.revision, row.scheduled_at, row.account_id, ...(prefix ? [prefix.count, prefix.accountRevision] : [])]
  const write = (gate: string, gateValues: unknown[]) => db.batch([
    db.prepare(`UPDATE stump_items SET state='posting',updated_at=? WHERE ${base}${gate}`).bind(now, ...values, ...gateValues),
    db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1')
      .bind(crypto.randomUUID(), row.id, from, 'posting', sender.person, sender.agent?.id ?? null, reason, now),
  ])
  const agent = sender.agent
  if (!agent) return (await write('', []))[0]!.meta.changes ? { claimed: true } : { claimed: false, stop: null }

  const sponsor = sender.person ?? parse<ScheduledBy>(row.scheduled_by)?.person_id ?? row.person_id
  const approved = !!sender.approved || (from === 'scheduled' && !!parse<ScheduledBy>(row.scheduled_by)?.approved_by?.length)
  // The lasting yes this send runs on, else the one its schedule ran on (schedule.ts commit).
  const standing = sender.standing ?? (from === 'scheduled' ? parse<ScheduledBy>(row.scheduled_by)?.standing : undefined)
  const day = Math.floor(now / DAY) * DAY
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const view = await snapshot(db, row, agent.id, sponsor, day, standing)
    const stopped = decideSend(env, row, agent, sponsor, approved, view, now)
    if (stopped) return { claimed: false, stop: stopped }
    // A local agent keeps its live credential; a Business agent keeps a running Business and gains no local one.
    const authority = view.credential
      ? localAuthority(agent.id, sponsor)
      : { sql: 'NOT EXISTS(SELECT 1 FROM stump_agent_credentials c WHERE c.client_id=?) AND EXISTS(SELECT 1 FROM bs_settings b WHERE b.singleton=1 AND b.stopped=0)', values: [agent.id] }
    const [claimed] = await write(`
      AND EXISTS(SELECT 1 FROM agent_door_state s WHERE s.id=1 AND s.envelope IS ? AND s.local_document IS ? AND s.local_paused=?)
      AND EXISTS(SELECT 1 FROM agent_door_agents g WHERE g.id=? AND g.revoked=0) AND ${authority.sql}
      AND EXISTS(SELECT 1 FROM stump_people p WHERE p.id=? AND p.status='active' AND p.role IN (${EDITORS.map(() => '?').join(',')}))
      AND (${claimsToday})=?${standing && view.standing ? ` AND EXISTS(SELECT 1 FROM ${STANDING_YES})` : ''}`,
    [view.state!.envelope, view.state!.local_document, view.state!.local_paused, agent.id, ...authority.values, sponsor, ...EDITORS, day, day + DAY, view.claims, ...(standing && view.standing ? [standing] : [])])
    if (claimed!.meta.changes) return { claimed: true }
    // Lost: either the item moved (another send, an edit, a Pause) or something the decision read changed.
    if (!await db.prepare(`SELECT 1 FROM stump_items WHERE ${base}`).bind(...values).first()) break
  }
  return { claimed: false, stop: null }
}
