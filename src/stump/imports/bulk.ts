// The kit's own apply and undo in larger batches. Base's door hands every
// caller 20 records at a time, which suits a page that shows progress; an agent
// pays a call for each. The kit's functions, checks and records are the same:
// only the batch size differs, and each batch commits whole or not at all.
import { applyD1ImportBatches } from '../../modules/import-kit/src/d1/apply.ts'
import { D1RequestLimitError, reserveReturn } from '../../modules/import-kit/src/d1/budget.ts'
import { createD1ImportJob, readD1ImportJob } from '../../modules/import-kit/src/d1/jobs.ts'
import { LARGE_PLAN_BYTES } from '../../modules/import-kit/src/d1/plans.ts'
import { rollbackD1Import, undoD1Import } from '../../modules/import-kit/src/d1/reverse.ts'
import type { D1ImportContext } from '../../modules/import-kit/src/d1/types.ts'
import { kitContext, reserveApply } from '../../modules/import-kit/src/door/authority.ts'
import { failedPlan, recordApplyFailure, requireNewPlan } from '../../modules/import-kit/src/door/failures.ts'
import { status, undo } from '../../modules/import-kit/src/door/jobs.ts'
import { sizeLimitError } from '../../modules/import-kit/src/door/limits.ts'
import { assertion, authorized, fenced, lineage, loadSnapshot, planRow, snapshotHeld, sql, transact } from '../../modules/import-kit/src/door/store.ts'
import type { DoorPlanRow, DoorRequest, DoorSnapshot } from '../../modules/import-kit/src/door/types.ts'

/** The most records one call writes or takes back. The kit stops earlier when the request's D1 queries run short. */
const RECORDS = 200
/** Queries kept back for what runs around the batch: the agent door, the first pictures and draft checks. */
const RESERVED = 200

/** The most a batch spends on guards that repeat an earlier import. D1 takes 32 MiB in one batch, and a Worker has 128 MB for all it holds. */
const GUARDS_BYTES = 8 * 1024 * 1024

const wide = (request: DoorRequest, plan: Pick<DoorSnapshot, 'id' | 'kitNamespace' | 'plan'>) => reserveReturn(kitContext(request, plan), RESERVED)

/**
 * How many records fit in one batch. A record that an earlier import wrote is
 * guarded by that import's whole stored plan, sent again with every such record
 * unless the plan is large enough for the kit to fence it by its revision.
 */
async function fitting(request: DoorRequest, jobId: string | null): Promise<number> {
  const earlier = await request.options.database.prepare(`SELECT MAX(size) AS size FROM (
      SELECT CASE WHEN json_extract(plan_json,'$.d1Plan')=1 THEN json_extract(plan_json,'$.size') ELSE length(CAST(plan_json AS BLOB)) END AS size
      FROM ik_jobs WHERE destination=? AND state='completed' AND id IS NOT ?) WHERE size<=?`)
    .bind(request.options.destination, jobId, LARGE_PLAN_BYTES).first<{ size: number | null }>()
  return earlier?.size ? Math.max(1, Math.min(RECORDS, Math.floor(GUARDS_BYTES / earlier.size))) : RECORDS
}

/**
 * One batch; or, where a later file's guards leave room for few records, as many
 * small ones as the request's queries allow, each of them whole. A batch D1
 * would not take was never sent, and goes again in halves.
 */
async function inBatches<T>(context: D1ImportContext, records: number, run: (context: D1ImportContext) => Promise<T>): Promise<T> {
  for (let batchSize = records; ; batchSize = Math.floor(batchSize / 2)) {
    try { return await run({ ...context, batchSize, maxBatches: Math.ceil(RECORDS / batchSize) }) }
    catch (error) { if (batchSize === 1 || !(error instanceof Error) || error.message !== 'D1_RPC_TRANSPORT_LIMIT') throw error }
  }
}

/** Writes the plan's next records in whole batches. The first call also creates the job; a later one goes on from its checkpoint. */
export async function applyRecords(request: DoorRequest, planId: string) {
  const db = request.options.database, row = await planRow(request, planId)
  const failure = await failedPlan(request, row.id)
  if (failure) requireNewPlan(row.id, failure)
  const snapshot = await loadSnapshot(request, row), context = wide(request, snapshot)
  if ((await lineage(request)).head_id === row.id && row.job_id) return { planId: row.id, job: await readD1ImportJob(row.job_id, context) }
  const job = await fenced(request, row.id, snapshotHeld(row.id), async () => {
    await reserveApply(request, snapshot)
    // Only creation selects the policy; the job keeps the one it was created with.
    const created = await createD1ImportJob(snapshot.plan, row.job_id ? context : { ...context, reversalPolicy: 'preserve-conflicts' })
    await transact(db, request.authority, [
      sql('UPDATE ik_door_plans SET job_id=? WHERE id=? AND (job_id IS NULL OR job_id=?)', created.id, row.id, created.id),
      assertion(sql('EXISTS(SELECT 1 FROM ik_door_plans WHERE id=? AND job_id=?)', row.id, created.id)),
    ])
    try { return await inBatches(context, await fitting(request, created.id), each => applyD1ImportBatches(created.id, each)) }
    catch (error) {
      // Creating a large job can leave too little of the request for a first batch; the next call writes it.
      if (!row.job_id && error instanceof D1RequestLimitError) return created
      if (sizeLimitError(error)) throw error
      // Access withdrawn or paused meanwhile wrote nothing and is no fault of the plan, which can go on later.
      await authorized(request)
      return recordApplyFailure(request, snapshot, created, error)
    }
  })
  await lineage(request)
  return { planId: row.id, job }
}

/** Takes back the import's next records in whole batches, or drops a plan nothing was written from. */
export async function undoRecords(request: DoorRequest, planId: string) {
  const db = request.options.database
  // The kit's status binds the job to the plan that was reviewed, whatever happened to its snapshot since.
  const known = await db.prepare('SELECT * FROM ik_door_plans WHERE id=? AND installation_id=? AND namespace=?')
    .bind(planId, request.access.installationId, request.access.namespace).first<DoorPlanRow>()
  const job = known?.complete ? (await status(request, { planId })).job : null
  if (!job) return undo(request, { planId })
  const context = wide(request, { id: planId, kitNamespace: job.namespace, plan: { mappingVersion: job.mappingVersion } as DoorSnapshot['plan'] })
  const reverse = ['completed', 'undoing', 'undone'].includes(job.state) ? undoD1Import : rollbackD1Import
  const after = await inBatches(context, await fitting(request, job.id), each => reverse(job.id, each))
  await lineage(request)
  return { planId, job: after }
}
