import { refuse, NO_PERSONAS } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { ADMINS, CONNECTIONS, CONTRIBUTORS, EDITORS, EVERYONE, OWNER, ROLES, isRole, rank, type Role } from '../people/roles.ts'
import { listPeople, readPerson, type StumpPerson } from '../people/store.ts'
import { answerRemovedPerson } from '../handoffs/lapse.ts'
import { outsideVoice } from '../handoffs/brief.ts'
import { disconnectAccount } from '../accounts/connect.ts'
import type { AccountRow } from '../accounts/store.ts'
import { checkedSteps, companyAccount, heldForSignoff, sameSteps, savePath, scheduledOn, signoffPath, type SignoffStep } from '../signoff/store.ts'
import { IMPORT_HOLD_SQL, moveItem, type ItemState } from '../items/state.ts'
import { releaseInboxAssignments } from '../inbox/triage.ts'
import { endHeldCalls } from '../agent-door/credentials.ts'

const email = { type: 'string', format: 'email', minLength: 3, maxLength: 254 }
const personId = { type: 'string', minLength: 1, maxLength: 64 }
const role = { enum: [...ROLES] }
const lines = { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 280 } }
const access = (direction: 'widens' | 'narrows', measure = 1) => [{ class: 'access' as const, facts: { measure, direction } }]

const normalEmail = (value: unknown) => String(value).trim().toLowerCase()
const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
const publicPerson = (person: StumpPerson) => ({ id: person.id, email: person.email, display_name: person.display_name, role: person.role,
  connection: person.connection, disclosure_lines: person.disclosure_lines, status: person.status, invited_at: iso(person.invited_at), joined_at: iso(person.joined_at) })

async function history(ctx: ActionContext, action: string, person: { id?: string | null; email?: string | null }, detail: Record<string, unknown>) {
  return ctx.db.prepare('INSERT INTO stump_team_history(id,action,person_id,email,actor_id,agent_id,detail,at) VALUES(?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), action, person.id ?? null, person.email ?? null, ctx.person.id, ctx.agent?.id ?? null, JSON.stringify(detail), ctx.now())
}

/** A person on the team: active, or invited and still to sign in. */
async function teammate(ctx: ActionContext, id: unknown): Promise<StumpPerson> {
  const person = await readPerson(ctx.db, String(id))
  if (!person || person.status === 'removed') refuse('not_found', { person_id: String(id) })
  return person
}

/** Owners and admins manage the team; only the owner moves owner authority (STUMP-TEAM-001). */
function mayChange(ctx: ActionContext, target: StumpPerson, role?: Role) {
  if (target.role === 'owner') refuse('owner_protected', { person_id: target.id, reason: 'Transfer ownership to another person first.' })
  if (role === 'owner' && ctx.person.role !== 'owner') refuse('forbidden', { action: 'set_role', role: ctx.person.role })
  if (role === 'owner' && target.status !== 'active') refuse('conflict', { person_id: target.id, reason: 'Ownership moves only to someone who has signed in.' })
  if (ctx.person.role === 'admin' && target.role === 'admin' && target.id !== ctx.person.id) refuse('forbidden', { action: 'set_role', role: ctx.person.role })
}

const sameLines = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, index) => line === b[index])

/**
 * What an update changes for its person, read from their record. Moving an
 * outside voice (a contractor, investor, advisor, friend, family, or nobody
 * recorded) to founder or employee lets Stump write in their voice about the
 * company (D-8), and someone else's disclosure lines decide what counts as
 * their disclosure (D-2): both widen what is done in that person's name.
 * Disclosure lines, and another person's connection, are recorded by a signed-in
 * person, never by an agent; another person's follow the same protection as roles: the
 * owner's are their own, and an admin does not change another admin's.
 */
async function updating(ctx: ActionContext, args: Args) {
  const target = await teammate(ctx, args.person_id)
  const admin = ['owner', 'admin'].includes(ctx.person.role), other = target.id !== ctx.person.id
  // A person keeps their own name and disclosure lines; their connection to the company is recorded by an owner or admin.
  if (!admin && (other || args.connection !== undefined)) refuse('forbidden', { action: 'update', role: ctx.person.role })
  const connection = args.connection === undefined ? target.connection : args.connection as StumpPerson['connection']
  const lines = args.disclosure_lines === undefined ? target.disclosure_lines : args.disclosure_lines as string[]
  const connectionChanged = connection !== target.connection, linesChanged = !sameLines(lines, target.disclosure_lines)
  if (other) {
    if (target.role === 'owner') refuse('owner_protected', { person_id: target.id, reason: 'The owner records their own connection and disclosure lines.' })
    if (ctx.person.role === 'admin' && target.role === 'admin') refuse('forbidden', { action: 'update', role: ctx.person.role })
    if (ctx.agent && (connectionChanged || linesChanged)) refuse('person_only', { field: connectionChanged ? 'connection' : 'disclosure_lines', reason: 'Another person\'s connection and disclosure lines are recorded by a signed-in person.' })
  }
  // Whoever's they are, these words decide what passes as a disclosure (D-2), so an agent does not choose them.
  if (ctx.agent && linesChanged) refuse('person_only', { field: 'disclosure_lines', reason: 'Disclosure lines are recorded by a signed-in person.' })
  const insider = outsideVoice(target) && !outsideVoice({ role: target.role, connection })
  const widens = (connectionChanged && insider) || (other && linesChanged)
  return { target, connection, lines, widens, connectionChanged, linesChanged }
}

export const teamTools: StumpTool[] = [{
  name: 'stump.team.manage', title: 'Manage the team',
  description: 'Invite people with a role and their connection to the company, list the team, change roles and remove people. A person exists only through an accepted invitation.',
  scope: 'stump:team', classes: ['access', 'standard'], clauses: ['STUMP-TEAM-001'],
  refused: { create: NO_PERSONAS, add: NO_PERSONAS, import_person: NO_PERSONAS },
  actions: {
    invite: {
      roles: ADMINS,
      properties: { email, display_name: { type: 'string', minLength: 1, maxLength: 120 }, role, connection: { enum: [...CONNECTIONS] }, disclosure_lines: lines },
      required: ['email', 'display_name', 'role'],
      classify: () => access('widens'),
      summary: args => ({ target: { email: normalEmail(args.email), name: String(args.display_name) }, role: String(args.role), items: [`Invites ${String(args.display_name)} to this team. The invitation goes to ${normalEmail(args.email)}.`, 'While an earlier invitation still works, no new mail is sent.'] }),
      authority: async args => ({ subject: normalEmail(args.email), widens: true }),
      async run(args, ctx) {
        const address = normalEmail(args.email)
        // Owner authority moves only by transfer (set_role), never by invitation.
        if (args.role === 'owner') refuse('invalid_arguments', { field: 'role', reason: 'Invite as admin, then transfer ownership.' })
        const member = await ctx.db.prepare("SELECT id FROM stump_people WHERE email=? AND status='active'").bind(address).first<{ id: string }>()
        let id: string, sent: boolean, has: 'link' | 'sign_in' | undefined
        if (member) {
          // Restore holds native access only. Never replace a joined person's profile or grant.
          const person = await readPerson(ctx.db, member.id)
          const again = person && person.status === 'active' && person.role !== 'owner' && person.email === address ? await ctx.admin.reinvite(person) : null
          if (!again) refuse('already_member', { person_id: member.id })
          id = member.id; sent = again.sent
        } else {
          // A new invitation can change the role a waiting one holds, so it answers to the same rule as set_role.
          const waiting = await ctx.db.prepare("SELECT id FROM stump_people WHERE email=? AND status='invited'").bind(address).first<{ id: string }>()
          const pending = waiting && await readPerson(ctx.db, waiting.id)
          if (pending && pending.role !== args.role) mayChange(ctx, pending, args.role as Role)
          // The person is Base's operator for this email, invited and holding nothing until they sign in (D-1).
          // Inviting someone already invited replaces the invitation, so the newest role and connection apply.
          ;({ id, sent, has } = await ctx.admin.invite({ email: address, displayName: String(args.display_name) }))
          const now = ctx.now()
          const invited = await ctx.db.prepare(`INSERT INTO stump_people(id,email,display_name,role,connection,disclosure_lines,status,invited_at,invited_by,invited_by_agent)
            VALUES(?,?,?,?,?,?,'invited',?,?,?)
            ON CONFLICT(id) DO UPDATE SET email=excluded.email,display_name=excluded.display_name,role=excluded.role,connection=excluded.connection,
              disclosure_lines=excluded.disclosure_lines,status='invited',invited_at=excluded.invited_at,invited_by=excluded.invited_by,
              invited_by_agent=excluded.invited_by_agent,joined_at=NULL,removed_at=NULL,revision=stump_people.revision+1
            WHERE stump_people.status<>'active' RETURNING id`)
            .bind(id, address, String(args.display_name), String(args.role), (args.connection as string | undefined) ?? null, JSON.stringify(args.disclosure_lines ?? []), now, ctx.person.id, ctx.agent?.id ?? null)
            .first<{ id: string }>()
          if (!invited) refuse('already_member', { person_id: id })
          await (await history(ctx, 'invite', { id, email: address }, { role: args.role, connection: args.connection ?? null })).run()
        }
        const invitedPerson = (await readPerson(ctx.db, id))!
        ctx.emit('team.invited', `stump://people/${id}`, { role: invitedPerson.role })
        // How the invitation reaches them: Base emails a sign-in link once deployed; a local installation sends no mail,
        // so they sign in from this computer at /signin.
        const invitation = ctx.env.AUTH_LOCAL === 'true' ? { by: 'this_computer' as const, sign_in: '/signin' } : { by: 'email' as const, sent,
          ...(sent ? {} : { note: has === 'sign_in' ? 'No mail was sent, and none is needed: they have signed in here before. They open /signin and enter this address.'
            : has === 'link' ? 'No new mail was sent: the invitation from before still works. To send another, a person cancels it under Settings, Team, and invites them again.'
              : 'No mail went out. A person cancels the invitation under Settings, Team, looks at the mail settings and invites them again.' }), ...(has === 'sign_in' ? { sign_in: '/signin' } : {}) }
        return { ...publicPerson(invitedPerson), invitation }
      },
    },
    list: {
      roles: EVERYONE, read: true,
      // Reading the team changes no one's access: standard work, so a policy that blocks access changes still lets an agent find the person ids drafts need.
      classify: () => [{ class: 'standard' as const, facts: { measure: 0 } }],
      async run(_args, ctx) {
        // Until when the link in each waiting invitation works. On one computer nobody needs a link, and neither does somebody who signed in before.
        const signIn = new Set((await ctx.db.prepare("SELECT p.id FROM stump_people p JOIN oa_operators o ON o.id=p.id WHERE p.status='invited' AND o.status='active'").all<{ id: string }>()).results.map(row => row.id))
        const ends = ctx.env.AUTH_LOCAL === 'true' ? null : new Map((await ctx.db.prepare(`SELECT o.id,MAX(t.expires_at) AS ends FROM oa_operators o JOIN oa_tokens t ON t.operator_id=o.id AND t.operator_version=o.version
          WHERE o.status='invited' AND t.kind='invite' AND t.revoked_at IS NULL AND t.consumed_at IS NULL GROUP BY o.id`).all<{ id: string; ends: number }>()).results.map(row => [row.id, row.ends]))
        const everyone = (await listPeople(ctx.db)).map(person => ({ ...publicPerson(person), ...(person.status !== 'invited' ? {} : signIn.has(person.id) ? { sign_in: '/signin' } : ends ? { invitation_ends: iso(ends.get(person.id) ?? null) } : {}) }))
        // A poster may be outside the company: they see their teammates' names, not addresses or who is invited.
        const items = ctx.person.role !== 'poster' ? everyone
          : everyone.filter(person => person.status === 'active').map(({ email, ...shown }) => shown.id === ctx.person.id ? { ...shown, email } : shown)
        return { items, total: items.length }
      },
    },
    set_role: {
      roles: ADMINS,
      properties: { person_id: personId, role },
      required: ['person_id', 'role'],
      async classify(args, ctx) { const target = await teammate(ctx, args.person_id); return access(rank(args.role as Role) > rank(target.role) ? 'widens' : 'narrows') },
      async summary(args, ctx) { const target = await teammate(ctx, args.person_id); return { target: { id: target.id, name: target.display_name, email: target.email }, role: String(args.role) } },
      target: args => ({ kind: 'person', id: String(args.person_id) }),
      // Read before the role check, so a caller without the role who would widen their own reach is told self_escalation.
      async authority(args, ctx) {
        const target = await readPerson(ctx.db, String(args.person_id))
        return target && target.status !== 'removed' && isRole(args.role) ? { subject: target.id, widens: rank(args.role) > rank(target.role) } : null
      },
      async run(args, ctx) {
        const target = await teammate(ctx, args.person_id), role = args.role as Role, now = ctx.now()
        mayChange(ctx, target, role)
        if (target.role === role) return publicPerson(target)
        if (role === 'owner') {
          // Ownership moves to another person; the previous owner stays on as an admin, and the transfer is recorded.
          // The installation's sign-in owner moves with it, so installation settings and sign-in administration follow
          // Stump's owner: the new owner is made the sign-in owner before anyone else stops being one. Both people sign in again.
          const signIn = await ctx.db.prepare("SELECT 1 FROM oa_operators WHERE id=? AND status='active'").bind(target.id).first()
          if (!signIn) refuse('conflict', { person_id: target.id, reason: 'Ownership moves only to someone who can sign in.' })
          await ctx.db.batch([
            ctx.db.prepare("UPDATE stump_people SET role='admin',revision=revision+1 WHERE id=? AND role='owner' AND status='active'").bind(ctx.person.id),
            ctx.db.prepare("UPDATE stump_people SET role='owner',revision=revision+1 WHERE id=? AND role=? AND status='active'").bind(target.id, target.role),
            ctx.db.prepare("UPDATE oa_operators SET role='owner' WHERE id=? AND status='active'").bind(target.id),
            ctx.db.prepare("UPDATE oa_operators SET role='member' WHERE role='owner' AND id<>?").bind(target.id),
            ctx.db.prepare("INSERT INTO oa_auth_audit(id,actor_id,action,value,created_at) VALUES(?,?,'operators.role',?,?)")
              .bind(crypto.randomUUID(), ctx.person.id, JSON.stringify({ operatorId: target.id, detail: 'owner', via: 'transfer_ownership' }), now),
            await history(ctx, 'transfer_ownership', target, { from: ctx.person.id, to: target.id }),
          ])
          ctx.emit('team.role_changed', `stump://people/${target.id}`, { role })
          return { ...publicPerson((await readPerson(ctx.db, target.id))!), changed_at: new Date(now).toISOString(), sign_in_again: true }
        } else {
          const [changed] = await ctx.db.batch([
            ctx.db.prepare("UPDATE stump_people SET role=?,revision=revision+1 WHERE id=? AND role=? AND status=? AND role<>'owner'").bind(role, target.id, target.role, target.status),
            releaseInboxAssignments(ctx.db, target.id),
          ])
          if (!changed?.meta.changes) refuse('conflict', { person_id: target.id })
          await (await history(ctx, 'set_role', target, { from: target.role, to: role })).run()
        }
        ctx.emit('team.role_changed', `stump://people/${target.id}`, { role })
        return { ...publicPerson((await readPerson(ctx.db, target.id))!), changed_at: new Date(now).toISOString() }
      },
    },
    update: {
      roles: EVERYONE,
      properties: { person_id: personId, display_name: { type: 'string', minLength: 1, maxLength: 120 }, connection: { enum: [...CONNECTIONS] }, disclosure_lines: lines },
      required: ['person_id'],
      async classify(args, ctx) { return access((await updating(ctx, args)).widens ? 'widens' : 'narrows') },
      async summary(args, ctx) {
        const { target } = await updating(ctx, args)
        return { target: { id: target.id, name: target.display_name } }
      },
      target: args => ({ kind: 'person', id: String(args.person_id) }),
      // Read before the role check, so a caller who would widen their own reach is told self_escalation.
      // The owner already holds every authority, so recording their own connection widens nothing of theirs.
      async authority(args, ctx) {
        const target = await readPerson(ctx.db, String(args.person_id))
        if (!target || target.status === 'removed') return null
        const connection = args.connection === undefined ? target.connection : args.connection as StumpPerson['connection']
        return { subject: target.id, widens: target.role !== 'owner' && connection !== target.connection && outsideVoice(target) && !outsideVoice({ role: target.role, connection }) }
      },
      async run(args, ctx) {
        const { target, connection, lines } = await updating(ctx, args)
        const display_name = (args.display_name as string | undefined) ?? target.display_name
        await ctx.db.batch([
          ctx.db.prepare('UPDATE stump_people SET display_name=?,connection=?,disclosure_lines=?,revision=revision+1 WHERE id=?').bind(display_name, connection, JSON.stringify(lines), target.id),
          await history(ctx, 'update', target, { fields: Object.keys(args).filter(key => key !== 'action' && key !== 'person_id') }),
        ])
        return publicPerson((await readPerson(ctx.db, target.id))!)
      },
    },
    remove: {
      roles: ADMINS,
      properties: { person_id: personId },
      required: ['person_id'],
      classify: () => access('narrows'),
      async summary(args, ctx) { const target = await teammate(ctx, args.person_id); return { target: { id: target.id, name: target.display_name, email: target.email } } },
      target: args => ({ kind: 'person', id: String(args.person_id) }),
      authority: async args => ({ subject: String(args.person_id), widens: false }),
      async run(args, ctx) {
        const target = await teammate(ctx, args.person_id), now = ctx.now()
        mayChange(ctx, target)
        // A restored person keeps their work and membership while the native link is pending.
        const pendingRestore = `SELECT 1 FROM oa_operators o
          JOIN oa_invitation_cancellations c ON c.operator_id=o.id WHERE o.id=? AND o.status='invited'`
        const reissued = target.status === 'active' && await ctx.db.prepare(pendingRestore).bind(target.id).first()
        // Somebody invited back who has signed in before holds no invitation to cancel: they are removed like anybody else.
        const invitation = target.status === 'invited' && !await ctx.db.prepare("SELECT 1 FROM oa_operators WHERE id=? AND status='active'").bind(target.id).first()
        if (invitation || reissued) {
          if (!ctx.admin.cancelInvitation) refuse('person_only', { action: 'cancel_invitation' })
          await ctx.admin.cancelInvitation(target)
          const removed = await readPerson(ctx.db, target.id)
          if (removed?.status !== 'removed') refuse('conflict', { person_id: target.id })
          if (!reissued) {
            ctx.emit('team.removed', `stump://people/${target.id}`)
            return { ...publicPerson(removed), open_handoffs: [], handoffs_answered: [], unscheduled_items: [], disconnected_accounts: [] }
          }
        }
        const handoffs = (await ctx.db.prepare("SELECT id FROM stump_handoffs WHERE person_id=? AND state IN ('open','join_first','held') ORDER BY due_at,id").bind(target.id).all<{ id: string }>()).results.map(row => row.id)
        // Every item of theirs that could still go out goes back to draft: scheduled, paused, and held (a rate-limit or day-limit hold resumes by itself).
        // An imported post waiting for its release keeps waiting: nothing schedules it until a person releases it, and the release checks it again.
        const scheduled = (await ctx.db.prepare(`SELECT id,state FROM stump_items WHERE person_id=? AND state IN ('scheduled','paused','held') AND NOT ${IMPORT_HOLD_SQL} ORDER BY scheduled_at,id`).bind(target.id).all<{ id: string; state: ItemState }>()).results
        const mover = { db: ctx.db, person: ctx.person, agent: ctx.agent, now: () => now }
        // Nothing posts as someone who left: their items return to draft, their agents and sign-in sessions end.
        await ctx.db.batch([
          // If issuance won since our read, leave the person and link together for native cancellation.
          ctx.db.prepare(`SELECT CASE WHEN EXISTS(${pendingRestore}) THEN json_extract('[]', '$[stump_invitation_pending') END`).bind(target.id),
          ctx.db.prepare("UPDATE stump_people SET status='removed',removed_at=?,revision=revision+1 WHERE id=? AND status=? AND role<>'owner'").bind(now, target.id, target.status),
          releaseInboxAssignments(ctx.db, target.id),
          ctx.db.prepare('UPDATE stump_agent_credentials SET revoked_at=? WHERE person_id=? AND revoked_at IS NULL').bind(now, target.id),
          endHeldCalls(ctx.db, 'person_id', target.id),
          ctx.db.prepare('UPDATE oa_sessions SET revoked_at=? WHERE operator_id=? AND revoked_at IS NULL').bind(now, target.id),
          ...scheduled.flatMap(item => moveItem(mover, item, 'draft', 'person removed', { scheduled_at: null, queued: 0, hold: null })),
          await history(ctx, 'remove', target, { open_handoffs: handoffs.length, unscheduled_items: scheduled.length }),
        ]).catch(error => {
          if (String(error).includes('stump_invitation_pending')) refuse('conflict', { person_id: target.id })
          throw error
        })
        // Their personal accounts are disconnected (revoked at the network where it allows), never passed to anyone else;
        // company accounts they connected stay the company's (STUMP-CONNECT-001).
        const personal = (await ctx.db.prepare("SELECT * FROM stump_accounts WHERE owner_kind='person' AND owner_person_id=? AND state<>'disconnected' ORDER BY network,handle").bind(target.id).all<AccountRow>()).results
        const disconnected: Array<{ account_id: string; revoked: string; unscheduled: string[] }> = []
        for (const account of personal) {
          const done = await disconnectAccount(ctx, account)
          disconnected.push({ account_id: account.id, revoked: done.revoked, unscheduled: done.unscheduled.map(item => item.item_id) })
        }
        ctx.emit('team.removed', `stump://people/${target.id}`)
        // The removed person's record, with the open hand-offs and unscheduled items that now need an answer:
        // each hand-off moves to the venue's next member or expires, with its history (STUMP-HANDOFF-003.5).
        return { ...publicPerson((await readPerson(ctx.db, target.id))!), open_handoffs: handoffs, handoffs_answered: await answerRemovedPerson(ctx, target.id),
          unscheduled_items: [...new Set([...scheduled.map(item => item.id), ...disconnected.flatMap(account => account.unscheduled)])], disconnected_accounts: disconnected }
      },
    },
  },
}]

export type { Args }

const signoffSteps = {
  type: 'array', maxItems: 8, items: {
    type: 'object', additionalProperties: false, required: ['mode'],
    properties: {
      mode: { enum: ['one', 'all'] }, role: { enum: [...CONTRIBUTORS] },
      person_ids: { type: 'array', minItems: 1, maxItems: 12, uniqueItems: true, items: personId },
    },
    oneOf: [{ required: ['role'] }, { required: ['person_ids'] }],
  },
}

teamTools.push({
  name: 'stump.team.signoff', title: 'Configure account sign-off',
  description: 'Read or set the ordered sign-off steps for a company account. An empty path turns off sign-off for that account.',
  scope: 'stump:team', classes: ['access', 'standard'], clauses: ['STUMP-TEAM-002'],
  actions: {
    get: {
      roles: EDITORS, read: true, properties: { account_id: personId }, required: ['account_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      async run(args, ctx) {
        const { id } = await companyAccount(ctx, String(args.account_id))
        const posts = await scheduledOn(ctx.db, id)
        return { account_id: id, steps: (await signoffPath(ctx.db, id))?.steps ?? [], scheduled: posts, ...(posts ? { note: heldForSignoff(posts) } : {}) }
      },
    },
    set: {
      roles: OWNER, properties: { account_id: personId, steps: signoffSteps }, required: ['account_id', 'steps'],
      target: args => ({ kind: 'account', id: String(args.account_id) }),
      async classify(args, ctx) {
        const { id } = await companyAccount(ctx, String(args.account_id))
        const current = await signoffPath(ctx.db, id)
        return access(current && !sameSteps(current.steps, args.steps as unknown[]) ? 'widens' : 'narrows')
      },
      async authority(args, ctx) {
        if (!ctx.agent || !Array.isArray(args.steps) || typeof args.account_id !== 'string') return null
        const current = await signoffPath(ctx.db, args.account_id)
        if (current && sameSteps(current.steps, args.steps)) return null
        const namesSponsor = args.steps.some(step => step?.role === ctx.person.role || (Array.isArray(step?.person_ids) && step.person_ids.includes(ctx.person.id)))
        return { subject: ctx.person.id, widens: !!current || namesSponsor }
      },
      async summary(args, ctx) {
        const account = await companyAccount(ctx, String(args.account_id)), people = new Map((await listPeople(ctx.db)).map(person => [person.id, person.display_name]))
        // Said of any number of them: a post that goes out before the yes leaves the request as it was.
        const waiting = !sameSteps((await signoffPath(ctx.db, account.id))?.steps ?? [], args.steps as unknown[]) && await scheduledOn(ctx.db, account.id) > 0
        const who = (step: SignoffStep) => 'role' in step ? `${step.mode === 'all' ? 'every' : 'one'} ${step.role}` : `${step.mode === 'all' ? 'all' : 'one'} of ${step.person_ids.map(id => people.get(id) ?? id).join(', ')}`
        return { target: { id: account.id, name: account.display_name || account.handle },
          items: (args.steps as SignoffStep[]).length ? (args.steps as SignoffStep[]).map((step, index) => `Sign-off step ${index + 1}: ${who(step)}`).concat(waiting ? ['Posts that already stand on its schedule are held at their time, until each is signed off and scheduled again.'] : []) : ['No sign-off from now on'] }
      },
      async run(args, ctx) {
        const { id } = await companyAccount(ctx, String(args.account_id))
        const current = await signoffPath(ctx.db, id)
        const steps = await checkedSteps(ctx, args.steps as SignoffStep[])
        if (ctx.agent && current && !sameSteps(current.steps, steps)) refuse('self_escalation')
        await savePath(ctx, id, current, steps)
        return { account_id: id, steps }
      },
    },
  },
})
