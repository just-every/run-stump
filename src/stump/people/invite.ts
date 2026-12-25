import { refuse } from '../actions/refusals.ts'
import type { AuthHooks } from '../../modules/operator-auth/index.mjs'
import type { TeamAdmin } from '../actions/types.ts'
import type { StumpEnv } from '../env.ts'

interface NativeInvitation { status: 'accepted'; delivery?: 'failed' | 'none'; inviteUrl?: string; expiresAt?: number }
interface Sender { invite(input: { email: string; displayName: string; role?: 'admin' | 'member'; returnTo?: string }, restoredId?: string): Promise<NativeInvitation> }

export type InvitationDelivery =
  | { state: 'submitted' | 'none' | 'existing' | 'refused' }
  | { state: 'refused'; handoff: { url: string; expiresAt: number } }

function delivery(outcome: NativeInvitation, origin: string, owner: boolean): InvitationDelivery {
  if (outcome.delivery === 'none') return { state: 'none' }
  if (outcome.delivery !== 'failed') return { state: 'submitted' }
  const { inviteUrl, expiresAt } = outcome
  if (owner && inviteUrl && typeof expiresAt === 'number' && Number.isFinite(expiresAt) && URL.canParse(inviteUrl)) {
    const url = new URL(inviteUrl)
    if (url.origin === origin && url.pathname === '/auth/confirm' && url.searchParams.get('token')) {
      return { state: 'refused', handoff: { url: inviteUrl, expiresAt } }
    }
  }
  return { state: 'refused' }
}

/** Base appends these checks to the same batch as the new link, before delivery.
 * The raw invitation route must enforce the same owner restriction as Team. */
export function invitationHooks(restoredId?: string): AuthHooks {
  return {
    audit({ subjectId, actorId, now }) {
      // Use the native audit assertion so a changed grant rolls back as a conflict.
      return [
        [`SELECT CASE WHEN
          (? IS NULL AND NOT EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active'))
          OR (EXISTS(SELECT 1 FROM stump_people WHERE id=? AND role='owner' AND status='active')
            AND EXISTS(SELECT 1 FROM stump_people p JOIN oa_operators o ON o.id=p.id AND o.email=p.email
              JOIN oa_invitation_cancellations c ON c.operator_id=o.id AND c.operator_version=o.version-1
              WHERE p.id=? AND p.id=COALESCE(?,p.id) AND p.status='active' AND p.joined_at IS NOT NULL
                AND p.role<>'owner' AND o.role='member' AND o.status='invited'))
          THEN 1 ELSE json_extract('[]', '$[oa_audit_refused') END`,
          [restoredId ?? null, subjectId, actorId, subjectId, restoredId ?? null]],
        [`INSERT INTO stump_team_history(id,action,person_id,email,actor_id,detail,at)
          SELECT ?,'invite',id,email,?,json_object('role',role,'connection',connection),?
          FROM stump_people WHERE id=? AND status='active'`, [crypto.randomUUID(), actorId, now, subjectId]],
      ]
    },
  }
}

/**
 * Whether an active sign-in that names this address may be invited as its holder.
 * A signed-in person can put any address on their sign-in without proving it, so
 * only the address they joined Stump with counts as theirs. Any other goes back
 * to being nobody's, and Base invites its real holder afresh. Whoever is invited
 * signs in again: nothing opened before the invitation carries over into it.
 */
async function holdsAddress(db: D1Database, id: string, email: string): Promise<boolean> {
  const known = await db.prepare(`SELECT o.role='owner' OR p.status='active' AS settled,p.email FROM oa_operators o
    LEFT JOIN stump_people p ON p.id=o.id WHERE o.id=?`).bind(id).first<{ settled: number | null; email: string | null }>()
  if (known?.settled) return true
  const theirs = known?.email === email, now = Date.now()
  await db.batch([
    db.prepare('UPDATE oa_sessions SET revoked_at=? WHERE operator_id=? AND revoked_at IS NULL').bind(now, id),
    db.prepare('UPDATE oa_tokens SET revoked_at=? WHERE operator_id=? AND consumed_at IS NULL AND revoked_at IS NULL').bind(now, id),
    ...(theirs ? [] : [db.prepare(`UPDATE oa_operators SET email=COALESCE((SELECT p.email FROM stump_people p WHERE p.id=oa_operators.id
      AND NOT EXISTS(SELECT 1 FROM oa_operators o WHERE o.email=p.email)),id||'@released.invalid') WHERE id=? AND email=?`).bind(id, email)]),
  ])
  return theirs
}

/**
 * Base sends the sign-in invitation and keeps the operator; Stump keys its
 * person by that operator id and keeps the role, connection and disclosure
 * lines. Someone Base already knows signs in as themselves.
 */
export function baseInvite(env: StumpEnv, sender: Sender, notice?: { owner: boolean; receive(delivery: InvitationDelivery): void }): TeamAdmin {
  const operator = (email: string) => env.DB.prepare('SELECT id,status FROM oa_operators WHERE email=?').bind(email).first<{ id: string; status: string }>()
  return {
    async reinvite(member) {
      if (!notice?.owner) return null
      const held = await env.DB.prepare(`SELECT o.display_name FROM oa_operators o
        JOIN oa_invitation_cancellations c ON c.operator_id=o.id AND c.operator_version=o.version
        WHERE o.id=? AND o.email=? AND o.role='member' AND o.status='inactive'`)
        .bind(member.id, member.email).first<{ display_name: string }>()
      if (!held) return null
      const outcome = await sender.invite({ email: member.email, displayName: held.display_name, role: 'member', returnTo: '/app' }, member.id)
      const delivered = delivery(outcome, env.AUTH_ORIGIN, true)
      notice.receive(delivered)
      return { sent: delivered.state === 'submitted' }
    },
    async invite({ email, displayName }) {
      const existing = await operator(email)
      // Reissue revokes older rows and cancellation changes the operator version.
      // Base revokes the newest unconsumed invitation of a pending operator when delivery fails.
      const previous = existing?.status === 'invited' ? await env.DB.prepare(`SELECT t.revoked_at IS NOT NULL AND t.consumed_at IS NULL AS refused,t.expires_at
        FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id AND o.version=t.operator_version
        WHERE o.id=? AND o.status='invited' AND t.kind='invite'
        ORDER BY t.rowid DESC LIMIT 1`).bind(existing.id).first<{ refused: number; expires_at: number }>() : null
      // A link that has run out lets nobody in, so whoever is invited again gets a new one.
      const ranOut = !!previous && previous.expires_at <= Date.now()
      if (existing && !ranOut && existing.status !== 'inactive' && (existing.status !== 'active' || await holdsAddress(env.DB, existing.id, email))) {
        if (previous?.refused) refuse('previous_invitation_refused')
        notice?.receive({ state: 'existing' })
        return { id: existing.id, sent: false, has: existing.status === 'active' ? 'sign_in' : 'link' }
      }
      const outcome = await sender.invite({ email, displayName, role: 'member', returnTo: '/app' })
      const invited = await operator(email)
      if (!invited) throw new Error('Base recorded no operator for the invitation')
      const delivered = delivery(outcome, env.AUTH_ORIGIN, !!notice?.owner)
      notice?.receive(delivered)
      return { id: invited.id, sent: delivered.state === 'submitted' }
    },
  }
}
