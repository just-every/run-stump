// The owner's import door: Base import-kit's owner-session mount at
// POST /api/operator/import/{uploads,plan,apply,status,reconcile,undo}?source=<id>,
// with its 64 KiB chunk protocol, exact Origin and the signed-in owner. What a
// source is stands in sources.ts and what Stump adds to a plan and an undo in
// review.ts; an agent the owner allowed reaches the same two through agent.ts.
import { createImportOperatorHandler } from '../../modules/import-kit/src/door/operator.ts'
import type { D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { operatorAuth, runtimeBindings } from '../../auth.server'
import type { StumpEnv } from '../env.ts'
import { readCapped } from '../http/body.ts'
import { resolvePerson } from '../people/store.ts'
import { forgetUpload, IMPORT_DOOR_KEY, IMPORT_LIMITS, lineage, planImport, undoImport, type ImportRun, type KitAnswer } from './review.ts'
import { SOURCES } from './sources.ts'
import { checkPendingX } from './x-recovery.ts'
import { reconcilePosts } from './x-reports.ts'

const PREFIX = '/api/operator/import/'
/** The largest call the kit accepts: one 64 KiB chunk, base64-encoded, with its fields. */
const CALL_BYTES = 100_000

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const refused = (error: string, status: number) => Response.json({ error }, { status, headers })
const parsed = (text: string | null): Record<string, unknown> | null => { try { const value = text ? JSON.parse(text) as unknown : null; return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null } catch { return null } }

/** The signed-in owner's current session, checked again inside every import batch. */
const ownerSession = (sessionId: string): D1Sql => ({
  sql: `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id JOIN stump_people p ON p.id=o.id
    WHERE s.id=? AND s.revoked_at IS NULL AND s.expires_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    AND o.status='active' AND s.operator_version=o.version AND p.role='owner' AND p.status='active')`,
  params: [sessionId],
})

export async function importDoorResponse(request: Request, original: StumpEnv): Promise<Response | null> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(PREFIX)) return null
  const env = runtimeBindings(original)
  const name = url.searchParams.get('source') ?? request.headers.get('x-import-source') ?? ''
  if (!Object.hasOwn(SOURCES, name)) return refused('unknown_import_source', 400)
  const session = await operatorAuth(env).getSession(request) as { id: string; operator: { id: string; email: string; displayName?: string; role: string; status: string } } | null
  const person = session ? await resolvePerson(env.DB, session.operator) : null
  if (!session || !person) return refused('owner_required', 401)
  if (person.role !== 'owner') return refused('owner_required', 403)
  const entry = await SOURCES[name]!(env.DB, person.id, env), authority = ownerSession(session.id)
  const handler = createImportOperatorHandler({
    database: env.DB as never, targets: entry.targets, destination: entry.destination, ownerPrincipalId: 'role:owner',
    limits: IMPORT_LIMITS, ...entry.source,
    installationId: IMPORT_DOOR_KEY, appOrigin: env.AUTH_ORIGIN, ownerEmail: person.email, namespace: name,
    authorize: async () => authority,
  })
  // The kit takes no query string: the source chose the namespace above, and each call goes on without it.
  // The kit reads at most 100,000 bytes of a call (its readInput), so the door reads no more than that either.
  const bytes = request.method === 'POST' ? await readCapped(request, CALL_BYTES) : null
  if (!bytes && request.method === 'POST') return refused('request_too_large', 413)
  const action = url.pathname.slice(PREFIX.length), body = bytes ? new TextDecoder().decode(bytes) : null, input = parsed(body)
  const call = async (verb: string, text: string | null) => {
    const copied = new Headers(request.headers); copied.delete('content-length')
    const response = await handler(new Request(new URL(PREFIX + verb, url.origin), { method: request.method, headers: copied, body: text })) as Response
    // Raw-source refusals can occur before the kit has a record to screen.
    if (!response.ok && name.startsWith('hootsuite-inbox-') && entry.failure() && typeof input?.uploadId === 'string') await forgetUpload(run, input.uploadId)
    return response
  }
  const run: ImportRun = { db: env.DB, name, entry, authority, async kit(verb, given) {
    const response = await call(verb, JSON.stringify(given))
    return { ok: response.ok, status: response.status, body: await response.json() as Record<string, unknown> }
  } }
  const answer = ({ status, body: answered }: KitAnswer) => Response.json(answered, { status, headers })

  if (action === 'plan' && input) return answer(await planImport(run, input))
  if (action === 'undo' && input) return answer(await undoImport(run, input))
  if (entry.xReview && action === 'apply' && input) {
    const refusal = await checkPendingX(run, input.planId)
    if (refusal) return answer(refusal)
  }
  if (action === 'status' && request.method === 'POST' && input && input.planId === undefined && Object.keys(input).length === 0) return waiting()
  const response = await call(action, body)
  if (response.ok && action === 'reconcile' && (name === 'hootsuite' || name === 'sprout-social')) {
    return Response.json(await reconcilePosts(env.DB, name, await response.json()), { headers })
  }
  if (!response.ok || (action !== 'apply' && action !== 'status')) return response
  const settled = await entry.settle(authority)
  return settled ? Response.json({ ...await response.json() as Record<string, unknown>, ...settled }, { status: response.status, headers }) : response

  /** A source's waiting and applied imports, so a review closed without a choice can be found again. */
  async function waiting(): Promise<Response> {
    if (url.origin !== env.AUTH_ORIGIN || request.headers.get('Origin') !== env.AUTH_ORIGIN) return refused('origin_required', 403)
    const read = async (id: string | null) => id ? (await run.kit('status', { planId: id })).body as { job?: { state?: string } | null } : null
    const pending = await read((await lineage(run)).pending_id), head = await read((await lineage(run)).head_id)
    // Reading where an applied import stands also goes on with what follows its records.
    const settled = head?.job?.state === 'completed' ? await entry.settle(authority) : null
    return Response.json({ source: name, pending, head, ...settled }, { headers })
  }
}
