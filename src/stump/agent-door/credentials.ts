// Agent credentials a person issues for their own agent: the agent door's
// localCredentials. The agent acts for that person with exactly their role.
import type { Principal } from '../../modules/agent-door/index.ts'

export const SPECIALIST = 'earned-channels-marketer'

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
const tokenHash = async (token: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const TOKEN = /^Bearer[ \t]+(stk_[A-Za-z0-9_-]{43})$/

export interface Credential { client_id: string; name: string; person_id: string; created_at: number; revoked_at: number | null; may_import: number }

export async function issueCredential(db: D1Database, personId: string, name: string, now = Date.now()) {
  const token = `stk_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`, clientId = `agent_${crypto.randomUUID()}`
  await db.prepare('INSERT INTO stump_agent_credentials(client_id,token_hash,person_id,name,created_at,engagement) VALUES(?,?,?,?,?,1)')
    .bind(clientId, await tokenHash(token), personId, name, now).run()
  return { token, client_id: clientId, agent: { id: clientId, name, specialist: SPECIALIST } }
}

export async function listCredentials(db: D1Database, personId: string | null): Promise<Credential[]> {
  const rows = personId
    ? db.prepare(`SELECT client_id,name,person_id,created_at,revoked_at,(engagement & ${GIVEN['stump:import']})<>0 AS may_import FROM stump_agent_credentials WHERE person_id=? ORDER BY created_at DESC`).bind(personId)
    : db.prepare(`SELECT client_id,name,person_id,created_at,revoked_at,(engagement & ${GIVEN['stump:import']})<>0 AS may_import FROM stump_agent_credentials ORDER BY created_at DESC`)
  return (await rows.all<Credential>()).results
}

/**
 * Ends the held calls of the credentials a person takes away: marked withdrawn, the door's own trigger closes each
 * request and its claim. A key that only runs out leaves its request waiting.
 */
export const endHeldCalls = (db: D1Database, of: 'client_id' | 'person_id', id: string) => db.prepare(`UPDATE agent_door_approvals
  SET saved=json_set(saved,'$.withdrawn','approval_authority_lost')
  WHERE state='pending' AND json_type(saved,'$.tombstone') IS NULL
    AND json_extract(saved,'$.principal.agent.id') IN (SELECT client_id FROM stump_agent_credentials WHERE ${of}=?)`).bind(id)

/** Revokes it for good, here and in the door's agent register. */
export async function revokeCredential(db: D1Database, clientId: string, now = Date.now()): Promise<boolean> {
  const [revoked] = await db.batch([
    db.prepare('UPDATE stump_agent_credentials SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL').bind(now, clientId),
    db.prepare('UPDATE agent_door_agents SET revoked=1 WHERE id=?').bind(clientId),
    endHeldCalls(db, 'client_id', clientId),
  ])
  return (revoked?.meta.changes ?? 0) > 0
}

const liveCredential = `FROM stump_agent_credentials c JOIN stump_people p ON p.id=c.person_id
  WHERE c.revoked_at IS NULL AND p.status='active'`

// What a credential holds beyond its first scopes, one bit each in `engagement`, the column its first one was given:
// a credential issued before engagement existed keeps its original scope, and imports are the owner's to allow.
const GIVEN: Record<string, number> = { 'stump:engagement': 1, 'stump:import': 2 }
const localScopes = (scopes: string[], given: number) => scopes.filter(scope => !Object.hasOwn(GIVEN, scope) || (given & GIVEN[scope]!) !== 0)

/** True in SQL while this local credential may import; one parameter, its client id. */
export const IMPORT_ALLOWED = `EXISTS(SELECT 1 FROM stump_agent_credentials WHERE client_id=? AND revoked_at IS NULL AND engagement & ${GIVEN['stump:import']})`

/** The owner lets one of their own agents run imports, or takes that back. The door reads it on every call. */
export async function allowImports(db: D1Database, clientId: string, allowed: boolean): Promise<boolean> {
  const bit = GIVEN['stump:import']!
  const saved = await db.prepare(`UPDATE stump_agent_credentials SET engagement=${allowed ? 'engagement | ?' : 'engagement & ~?'} WHERE client_id=? AND revoked_at IS NULL`).bind(bit, clientId).run()
  return saved.meta.changes > 0
}

/**
 * What a key made on /agents/keys opens, in this tool's own scopes. Look only reads: Base refuses a scope there that
 * opens a tool which writes. Work adds the everyday jobs. The team, accounts, connections, setup, imports, erasure and
 * the ledger's corrections and legal holds stay with the owner and with the credentials made in Settings.
 */
export const OWN_KEYS = {
  look: ['stump:desk', 'stump:mentions', 'stump:results', 'events:read'],
  work: ['stump:brand', 'stump:calendar', 'stump:drafts', 'stump:engagement', 'stump:findings', 'stump:handoffs', 'stump:ideas', 'stump:inbox',
    'stump:items', 'stump:launches', 'stump:links', 'stump:press', 'stump:venues', 'stump:watches'],
}

/** A value in SQL that changes whenever this person's sign-in, role or status changes, over `o` (oa_operators) and `p` (stump_people). */
const ACCESS_VERSION = "o.version||':'||p.role||':'||p.status"
export const accessVersion = (db: D1Database, personId: string) => db.prepare(`SELECT ${ACCESS_VERSION} AS version
  FROM oa_operators o JOIN stump_people p ON p.id=o.id WHERE o.id=?`).bind(personId).first<string>('version')

// A key on /agents/keys stands while it is not stopped and its maker is still the owner with the access they had then.
// Its end date is not part of it: that ends its calls, and what it had already scheduled still goes out.
const OWN_KEY = "agent_door_installer_grants g JOIN oa_operators o ON o.id=g.sponsor JOIN stump_people p ON p.id=g.sponsor"
const OWN_KEY_STANDS = `g.revoked_at IS NULL AND g.kid=${ACCESS_VERSION} AND o.status='active' AND p.status='active' AND p.role='owner'
  AND NOT EXISTS(SELECT 1 FROM agent_door_agents s WHERE s.id=g.agent AND s.revoked=1)`

/** True in SQL while this agent of the owner's own, or of a person's, still acts for that person: a live Stump credential or a standing key. */
export const localAuthority = (agentId: string, personId: string) => ({
  sql: `(EXISTS(SELECT 1 FROM stump_agent_credentials WHERE client_id=? AND person_id=? AND revoked_at IS NULL)
    OR EXISTS(SELECT 1 FROM ${OWN_KEY} WHERE g.agent=? AND g.sponsor=? AND g.agent GLOB 'own:*' AND ${OWN_KEY_STANDS}))`,
  values: [agentId, personId, agentId, personId],
})

/** One local agent's credential or key: whom it acts for, and whether that has ended. No row for a Business agent. */
export const localCredential = (db: D1Database, agentId: string) => db.prepare(`SELECT person_id,revoked_at IS NOT NULL AS ended FROM stump_agent_credentials WHERE client_id=?
  UNION ALL SELECT g.sponsor,NOT(${OWN_KEY_STANDS}) FROM ${OWN_KEY} WHERE g.agent=? AND g.agent GLOB 'own:*'`).bind(agentId, agentId)

/** Business scopes come from the signed bearer. Base has narrowed a key's to what it may open now. */
export async function currentScopes(db: D1Database, principal: Principal) {
  if (principal.source === 'business') return principal.scopes
  if (principal.agent.id.startsWith('own:')) {
    const { sql, values } = localAuthority(principal.agent.id, principal.person.id)
    return await db.prepare(`SELECT ${sql} AS stands`).bind(...values).first<number>('stands') === 1 ? principal.scopes : []
  }
  const live = await db.prepare(`SELECT c.engagement ${liveCredential} AND c.client_id=? AND c.person_id=?`)
    .bind(principal.agent.id, principal.person.id).first<{ engagement: number }>()
  return live ? localScopes(principal.scopes, live.engagement) : []
}

/** The door's localCredentials: a live Stump token names its person, agent and the tool scopes. */
export async function authenticateCredential(db: D1Database, request: Request, scopes: string[]) {
  const token = TOKEN.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token) return null
  const row = await db.prepare(`SELECT c.client_id,c.name,c.person_id,c.engagement ${liveCredential} AND c.token_hash=?`)
    .bind(await tokenHash(token)).first<{ client_id: string; name: string; person_id: string; engagement: number }>()
  if (!row) return null
  return { sponsor: { id: row.person_id }, agent: { id: row.client_id, name: row.name, specialist: SPECIALIST }, clientId: row.client_id, scopes: localScopes(scopes, row.engagement) }
}
