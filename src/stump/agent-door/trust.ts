import type { Trust } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'

/** The Business trust this installation is paired with, or null when its agent policy is local. */
export function agentDoorTrust(env: Bindings): Trust | null {
  const issuer = env.RER_OWNER_CLAIM_ISSUER, installationId = env.RER_OWNER_CLAIM_INSTALLATION_ID, keys = env.RER_OWNER_CLAIM_PUBLIC_KEYS
  if (![issuer, installationId, env.RER_OWNER_CLAIM_APP_ORIGIN, keys].some(Boolean)) return null
  if (!issuer || !installationId || !keys) throw new Error('Incomplete agent door trust configuration')
  return { issuer, installationId, appOrigin: env.RER_OWNER_CLAIM_APP_ORIGIN ?? env.AUTH_ORIGIN, publicKeys: JSON.parse(keys) as Trust['publicKeys'] }
}
