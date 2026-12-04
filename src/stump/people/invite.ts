import { ToolRefusal } from '../../modules/agent-door/index.ts'
import type { TeamAdmin } from '../actions/types.ts'
import type { StumpEnv } from '../env.ts'

interface NativeInvitation { status: 'accepted'; delivery?: 'failed' | 'none'; inviteUrl?: string; expiresAt?: number }
interface Sender { invite(input: { email: string; displayName: string; role?: 'admin' | 'member'; returnTo?: string }): Promise<NativeInvitation> }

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

/**
 * Base sends the sign-in invitation and keeps the operator; Stump keys its
 * person by that operator id and keeps the role, connection and disclosure
 * lines. Someone Base already knows signs in as themselves.
 */
export function baseInvite(env: StumpEnv, sender: Sender, notice?: { owner: boolean; receive(delivery: InvitationDelivery): void }): TeamAdmin {
  const operator = (email: string) => env.DB.prepare('SELECT id,status FROM oa_operators WHERE email=?').bind(email).first<{ id: string; status: string }>()
  return {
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
