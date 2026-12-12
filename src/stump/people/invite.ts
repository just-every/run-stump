import { ToolRefusal } from '../../modules/agent-door/index.ts'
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
 * Base sends the sign-in invitation and keeps the operator; Stump keys its
 * person by that operator id and keeps the role, connection and disclosure
 * lines. Someone Base already knows signs in as themselves.
 */
export function baseInvite(env: StumpEnv, sender: Sender, notice?: { owner: boolean; receive(delivery: InvitationDelivery): void }): TeamAdmin {
  const operator = (email: string) => env.DB.prepare('SELECT id,status FROM oa_operators WHERE email=?').bind(email).first<{ id: string; status: string }>()
  return {
    async reinvite(member) {
      if (!notice?.owner) return false
      const held = await env.DB.prepare(`SELECT o.display_name FROM oa_operators o
        JOIN oa_invitation_cancellations c ON c.operator_id=o.id AND c.operator_version=o.version
        WHERE o.id=? AND o.email=? AND o.role='member' AND o.status='inactive'`)
        .bind(member.id, member.email).first<{ display_name: string }>()
      if (!held) return false
      const outcome = await sender.invite({ email: member.email, displayName: held.display_name, role: 'member', returnTo: '/app' }, member.id)
      notice.receive(delivery(outcome, env.AUTH_ORIGIN, true))
      return true
    },
    async invite({ email, displayName }) {
      const existing = await operator(email)
      if (existing && existing.status !== 'inactive') {
        if (notice && existing.status === 'invited') {
          // Reissue revokes older rows and cancellation changes the operator version.
          // Base revokes the newest unconsumed invitation of a pending operator when delivery fails.
          const previous = await env.DB.prepare(`SELECT t.revoked_at IS NOT NULL AND t.consumed_at IS NULL AS refused
            FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id AND o.version=t.operator_version
            WHERE o.id=? AND o.status='invited' AND t.kind='invite'
            ORDER BY t.rowid DESC LIMIT 1`).bind(existing.id).first<{ refused: number }>()
          if (previous?.refused) throw new ToolRefusal('previous_invitation_refused')
        }
        notice?.receive({ state: 'existing' })
        return existing.id
      }
      const outcome = await sender.invite({ email, displayName, role: 'member', returnTo: '/app' })
      const invited = await operator(email)
      if (!invited) throw new Error('Base recorded no operator for the invitation')
      notice?.receive(delivery(outcome, env.AUTH_ORIGIN, notice.owner))
      return invited.id
    },
  }
}
