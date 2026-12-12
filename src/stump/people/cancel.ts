import { authConfig } from '../../auth.server'
import { createOperatorAuth } from '../../modules/operator-auth/index.mjs'
import type { StumpEnv } from '../env.ts'
import { ADMINS } from './roles.ts'
import type { StumpPerson } from './store.ts'

/** Team has checked mayChange. Bind the native permission to this call only,
 * leaving the public account administration routes closed. */
export async function cancelTeamInvitation(request: Request, env: StumpEnv, person: StumpPerson, pending: StumpPerson) {
  const auth = createOperatorAuth({
    db: env.DB, config: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '',
    rolePolicy: ({ actor, action, target }) => action === 'operators:deactivate'
      && actor.id === person.id && ADMINS.includes(person.role)
      && target?.id === pending.id && target.role === 'member' && target.status === 'invited',
    hooks: {
      // Base fences the session and invitation in this batch. Recheck both
      // Stump roles and the pending invitation before recording the removal.
      audit({ actorId, subjectId, now }) {
        return [
          [`UPDATE stump_people SET status='removed',removed_at=?,revision=revision+1
            WHERE id=? AND status=? AND role=? AND invited_at IS ?
            AND EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role=?)`,
            [now, subjectId, pending.status, pending.role, pending.invited_at, actorId, person.role]],
          // A stale Team write violates actor_id NOT NULL, rolling back the native cancellation too.
          [`INSERT INTO stump_team_history(id,action,person_id,email,actor_id,detail,at)
            VALUES(?,'cancel_invitation',?,?,CASE WHEN changes()=1 THEN ? END,?,?)`,
            [crypto.randomUUID(), subjectId, pending.email, actorId, JSON.stringify(pending.status === 'active' ? { restored: true } : { open_handoffs: 0, unscheduled_items: 0 }), now]],
        ]
      },
    },
  })
  await auth.cancelInvitation(request, pending.id)
}
