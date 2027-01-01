// An import run through a Stump action (stump.data.import), by an agent the
// owner allowed or by the owner. It plans, applies and undoes with the same
// sources and review as the owner's import door (door.ts), without its session:
// every batch asserts the caller's own live authority instead.
import { requestDatabase } from '../../modules/import-kit/src/d1/budget.ts'
import type { D1Database as KitDatabase, D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { reconcile, status } from '../../modules/import-kit/src/door/jobs.ts'
import { sizeLimitError } from '../../modules/import-kit/src/door/limits.ts'
import { plan } from '../../modules/import-kit/src/door/planning.ts'
import { DoorError } from '../../modules/import-kit/src/door/protocol.ts'
import { authorized, doorFence, erasedSince, erasures, loadSnapshot, planRow, schemaCurrent } from '../../modules/import-kit/src/door/store.ts'
import type { DoorRequest, DoorSnapshot } from '../../modules/import-kit/src/door/types.ts'
import { CHUNK_BYTES, uploads } from '../../modules/import-kit/src/door/uploads.ts'
import { sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { IMPORT_ALLOWED } from '../agent-door/credentials.ts'
import { queueGuard } from '../publish/dispatch.ts'
import { applyRecords, undoRecords } from './bulk.ts'
import { checkPending, IMPORT_DOOR_KEY, IMPORT_LIMITS, type ImportRun, type KitAnswer, type KitVerb } from './review.ts'
import { SOURCES } from './sources.ts'
import { reconcilePosts } from './x-reports.ts'

export interface ActionRun extends ImportRun {
  /** Keeps the file at the door, as a page does in parts, and answers its upload id. */
  upload(name: string, bytes: Uint8Array): Promise<string>
  /** A reviewed plan as it is stored, read and nothing else. */
  reviewed(planId: string): Promise<DoorSnapshot>
}

/** Who may write this import now: the owner, and for an agent its live credential, the owner's leave to import, Pause and the policy it was admitted under. */
async function liveAuthority(ctx: ActionContext): Promise<D1Sql> {
  const owner = "EXISTS(SELECT 1 FROM stump_people WHERE id=? AND role='owner' AND status='active')"
  if (!ctx.agent) return { sql: owner, params: [ctx.person.id] }
  const guard = await queueGuard(ctx)
  // A Business agent's leave is the scope in its signed token, which the door checked.
  return ctx.consent ? { sql: `${owner} AND ${guard.sql}`, params: [ctx.person.id, ...guard.values] }
    : { sql: `${owner} AND ${guard.sql} AND ${IMPORT_ALLOWED}`, params: [ctx.person.id, ...guard.values, ctx.agent.id] }
}

export async function actionRun(ctx: ActionContext, name: string): Promise<ActionRun> {
  const entry = await SOURCES[name]!(ctx.db, ctx.person.id, ctx.env), authority = await liveAuthority(ctx)
  // One budget for the whole call: everything the kit reads and writes for it counts against the same request.
  const database = requestDatabase(ctx.db as unknown as KitDatabase)
  const options = { ...entry.source, database, targets: entry.targets, destination: entry.destination, ownerPrincipalId: 'role:owner', limits: IMPORT_LIMITS }

  async function admit(action: KitVerb | 'uploads', planId?: unknown): Promise<DoorRequest> {
    await schemaCurrent(database)
    const epoch = await erasures(database, entry.destination), fence = doorFence(IMPORT_DOOR_KEY, name, entry.destination, epoch)
    const access = { action, installationId: IMPORT_DOOR_KEY, email: ctx.person.email, namespace: name, maxChunks: 1024, ...IMPORT_LIMITS }
    const request: DoorRequest = { options, via: 'operator', epoch, access, authority: { sql: `(${authority.sql}) AND (${fence.sql})`, params: [...authority.params ?? [], ...fence.params ?? []] } }
    await authorized(request)
    if (action !== 'apply') return request
    // One approval stands for every call that applies the plan, whoever made the first one.
    const reviewed = await database.prepare(`SELECT p.fingerprint,a.approval_id,a.approved_at FROM ik_door_plans p LEFT JOIN ik_door_approvals a ON a.plan_id=p.id AND a.owner=?
      WHERE p.id=? AND p.installation_id=? AND p.namespace=?`).bind(ctx.person.email, planId, IMPORT_DOOR_KEY, name).first<{ fingerprint: string; approval_id: string | null; approved_at: string | null }>()
    if (!reviewed) throw new DoorError('plan_not_found', 404)
    return { ...request, access: { ...access, fingerprint: reviewed.fingerprint, approvalRecordId: reviewed.approval_id ?? `${ctx.agent ? `agent:${ctx.agent.id}` : 'operator'}:${String(planId)}`, approvedAt: reviewed.approved_at ?? new Date(ctx.now()).toISOString() } }
  }

  const verbs: Record<KitVerb, (request: DoorRequest, input: Record<string, unknown>) => Promise<unknown>> = {
    plan, status, reconcile: async (request, input) => reconcilePosts(ctx.db, name, await reconcile(request, input)),
    apply: (request, input) => applyRecords(request, String(input.planId)), undo: (request, input) => undoRecords(request, String(input.planId)),
  }
  async function kit(verb: KitVerb, input: Record<string, unknown>): Promise<KitAnswer> {
    let request: DoorRequest | null = null
    try {
      request = await admit(verb, input.planId)
      if (verb === 'apply') {
        const refusal = await checkPending({ db: ctx.db, name, entry, kit }, input.planId)
        if (refusal) return refusal
      }
      const body = await verbs[verb](request, input) as Record<string, unknown>
      await authorized(request)
      return { ok: true, status: 200, body }
    } catch (caught) { return failed(caught, request) }
  }
  /** As the kit's own door answers: a named refusal, and never an adapter's error, which may hold a record's words. */
  async function failed(caught: unknown, request: DoorRequest | null): Promise<KitAnswer> {
    const overtaken = request && (!(caught instanceof DoorError) || caught.code === 'owner_required') && await erasedSince(request).catch(() => false)
    const error = overtaken ? new DoorError('erased_during_request', 410) : sizeLimitError(caught) ?? caught
    return error instanceof DoorError ? { ok: false, status: error.status, body: { error: error.code, ...(error.details ? { details: error.details } : {}) } }
      : { ok: false, status: 409, body: { error: 'import_door_conflict' } }
  }

  async function upload(file: string, bytes: Uint8Array): Promise<string> {
    const request = await admit('uploads'), bundleSha256 = sha256(bytes), totalChunks = Math.ceil(bytes.length / CHUNK_BYTES)
    const whole = { name: file, bundleSha256, totalBytes: bytes.length, totalChunks }
    // The same file sent again uses the copy already here.
    const held = await database.prepare('SELECT id FROM ik_door_uploads WHERE installation_id=? AND namespace=? AND bundle_sha256=? AND name=? AND total_bytes=? ORDER BY rowid DESC LIMIT 1')
      .bind(IMPORT_DOOR_KEY, name, bundleSha256, file, bytes.length).first<{ id: string }>()
    if (held && (await uploads(request, { uploadId: held.id })).complete) return held.id
    let uploadId: string | undefined
    for (let index = 0; index < totalChunks; index++) {
      const part = Buffer.from(bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES))
      uploadId = (await uploads(request, { ...(uploadId ? { uploadId } : {}), ...whole, index, chunkSha256: sha256(part), base64: part.toString('base64') })).uploadId
    }
    return uploadId!
  }

  async function reviewed(planId: string): Promise<DoorSnapshot> {
    const request = await admit('status')
    return loadSnapshot(request, await planRow(request, planId))
  }

  return { db: ctx.db, name, entry, authority, kit, reviewed: planId => reviewed(planId).catch(async error => answered(await failed(error, null)) as never), upload: (file, bytes) => upload(file, bytes).catch(async error => answered(await failed(error, null)) as never) }
}

/** The kit's answer, or its refusal in the words both doors give an agent. */
export function answered<T = Record<string, unknown>>({ ok, body }: KitAnswer): T {
  if (ok) return body as T
  const { planId, ...details } = (body.details ?? {}) as Record<string, unknown>
  return refuse('import_refused', { cause: body.error, ...(planId ? { plan_id: planId } : {}), ...details })
}
