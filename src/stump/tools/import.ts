import type { ClassAndFacts } from '../../modules/agent-door/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { readCapped } from '../http/body.ts'
import { actionRun, answered, type ActionRun } from '../imports/agent.ts'
import { IMPORT_DOOR_KEY, IMPORT_LIMITS, lineage, planImport, undoImport, type Preview } from '../imports/review.ts'
import { plannedChanges, waitingPlans } from '../imports/pending.ts'
import { OWNER } from '../people/roles.ts'

// stump.data.import: a move from another tool, previewed, applied, read back and undone (STUMP-IMPORT-001).
// It has a scope of its own, which the owner gives an agent in Settings → Agents; no agent has it otherwise.
// Listening mentions and Hootsuite inbox history hold other people's words, so those two stay in the owner's screen.
const PRODUCTS: Record<string, string> = { buffer: 'Buffer', posts: 'a posts file', hootsuite: 'Hootsuite', 'sprout-social': 'Sprout Social', 'venues-csv': 'a venue list', 'outreach-md': 'an outreach list' }
const MAX_ARGUMENT = 2_500_000
const source = { type: 'string' as const, enum: Object.keys(PRODUCTS), description: 'What the file comes from. posts is for every tool not named here (Metricool, Later, a spreadsheet, an X archive): you write one JSON file from what that tool gives, {"format":"stump-posts","from":"Metricool","time_zone":"Europe/London","accounts":[{"id","network","handle"}],"posts":[{"id","account","status":"scheduled, draft or sent","text","at","pictures":[{"url","alt"}],"campaign","note","url","results":{"likes":12}}]}. Its records carry the name in from. Send the whole file again after late changes, with the same ids. docs/switch-from-metricool.md has every field and the order of a move.' }
const plan_id = { type: 'string' as const, minLength: 1, maxLength: 64, description: 'From import_plan, or import_status. For import_review: a plan that waits; left out, the answer lists the plans that wait.' }
const file = {
  type: 'object' as const, additionalProperties: false, required: ['name'],
  description: 'The export with its name, as text, or as gzip when it is long. One of the two.',
  properties: {
    name: { type: 'string' as const, minLength: 1, maxLength: 200 },
    text: { type: 'string' as const, minLength: 1, maxLength: MAX_ARGUMENT, description: 'The file as it is, UTF-8. Up to 2,500,000 characters; send a longer one as gzip.' },
    gzip: { type: 'string' as const, minLength: 1, maxLength: MAX_ARGUMENT, description: 'The file compressed with gzip, in base64. Up to 8 MiB once unpacked.' },
  },
}

/** The file's bytes, unpacked no further than the import's own limit. */
async function bytesOf(given: { text?: string; gzip?: string }): Promise<Uint8Array> {
  const wrong = (reason: string) => refuse('invalid_arguments', { action: 'import_plan', field: 'file', reason })
  if ((given.text === undefined) === (given.gzip === undefined)) return wrong('Send the file as text or as gzip, one of the two.')
  const over = `The file is larger than ${IMPORT_LIMITS.maxBytes} bytes. Bring less history: the Buffer helper takes --since.`
  if (given.text !== undefined) {
    const bytes = new TextEncoder().encode(given.text)
    return bytes.length > IMPORT_LIMITS.maxBytes ? wrong(over) : bytes
  }
  let bytes: Uint8Array | null
  try {
    const packed = Uint8Array.from(atob(given.gzip!), char => char.charCodeAt(0))
    bytes = await readCapped({ headers: new Headers(), body: new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip')) }, IMPORT_LIMITS.maxBytes)
  } catch { return wrong('gzip is not a gzip file in base64.') }
  return bytes ?? wrong(over)
}

interface Planned { name: string; file: string | null; job: string | null; state: string | null; checkpoint: number; total: number; summary: Record<string, unknown> & { planned?: { plan_id: string; created: number; updated: number; shared?: number; changed?: string[] } } }
/** The plan a call names, with where its import stands. */
async function planned(ctx: ActionContext, args: Args): Promise<Planned> {
  const row = await ctx.db.prepare(`SELECT p.namespace,j.id AS job,j.state,j.checkpoint,j.total,s.summary,(SELECT u.name FROM ik_door_uploads u WHERE u.installation_id=p.installation_id
      AND u.namespace=p.namespace AND u.bundle_sha256=p.bundle_sha256 ORDER BY u.rowid DESC LIMIT 1) AS file FROM ik_door_plans p
    LEFT JOIN ik_jobs j ON j.id=p.job_id OR (p.job_id IS NULL AND j.operation_key='door:'||p.id)
    LEFT JOIN stump_import_summaries s ON s.namespace=p.namespace AND s.bundle_sha256=p.bundle_sha256 WHERE p.id=? AND p.installation_id=? AND p.complete=1`)
    .bind(args.plan_id, IMPORT_DOOR_KEY).first<{ namespace: string; job: string | null; state: string | null; checkpoint: number | null; total: number | null; summary: string | null; file: string | null }>()
  // A source this tool does not carry reads as missing: its plan is the owner's.
  const summary = JSON.parse(row?.summary ?? '{}') as Planned['summary']
  // A plan nothing was written from needs its own counts, which policy decides on: one without them was replaced, or made before they were kept.
  if (!row || !Object.hasOwn(PRODUCTS, row.namespace) || !row.job && summary.planned?.plan_id !== args.plan_id) return refuse('import_refused', { cause: 'plan_not_found', plan_id: args.plan_id })
  return { name: row.namespace, file: row.file, job: row.job, state: row.state, checkpoint: row.checkpoint ?? 0, total: row.total ?? 0, summary }
}
const records = (plan: Planned) => (plan.summary.planned?.created ?? 0) + (plan.summary.planned?.updated ?? 0)
const undone = (plan: Planned) => plan.state !== null && ['undoing', 'rolling_back', 'undone', 'rolled_back'].includes(plan.state)

/** The whole import is decided once, on the call that starts it (or its undo) with every record counted; a call that goes on with it is routine. */
function applyClasses(plan: Planned, undo: boolean): ClassAndFacts[] {
  const classes: ClassAndFacts[] = [{ class: 'standard', facts: { measure: 1 } }]
  // Another call may write on between this decision and the undo, so an unfinished import counts whole.
  if (undo) return undone(plan) ? classes : [...classes, { class: 'destructive', facts: { measure: plan.state === 'completed' ? plan.checkpoint : plan.total || records(plan), kind: 'imported records' } }]
  return plan.job ? classes : [...classes, { class: 'sensitive', facts: { measure: records(plan), kind: 'imported records' } }]
}

/** At most `max` of a long list, with how many there are. */
const some = <T>(items: T[], max: number) => ({ total: items.length, items: items.slice(0, max) })
const numbers = (summary: Record<string, unknown>) => Object.fromEntries(Object.entries(summary).filter(([, value]) => typeof value === 'number')
  .map(([key, value]) => [key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()), value]))
/** What an owner who is asked reads for each count: one post for two accounts is two. */
const COUNTED: Record<string, string> = { sent: 'past posts for the ledger', queued: 'planned posts, which wait on hold', drafts: 'drafts, which stay drafts', history_only: 'of the past posts, from accounts Stump does not post to, kept as history only' }
/** A refused row by its own kind and id; the reader numbers them `rejected:<n>:<kind>:<id>`. */
const refusedRow = (row: Preview['rejected'][number]) => {
  const own = /^rejected:\d+:([^:]+):(.+)$/s.exec(row.sourceId)
  return { kind: own?.[1] ?? row.kind, source_id: own?.[2] ?? row.sourceId, reason: row.reason }
}

function preview(plan: Preview) {
  const { warnings, previouslySkippedX, ...counts } = plan.summary
  // The tables keep a time as a number; every other time this door answers is an ISO date.
  const time = (field: string, value: unknown) => field === 'scheduled_at' && typeof value === 'number' ? new Date(value).toISOString() : value
  const changes = (plan.changes as Array<{ conflict?: boolean; fields?: Array<{ field: string; before: unknown; after: unknown }> }>)
    .map(row => row.fields ? { ...row, fields: row.fields.map(({ field, before, after }) => ({ field, before: time(field, before), after: time(field, after) })) } : row)
  const conflicts = changes.filter(row => row.conflict).length
  const writes = Number(counts.created ?? 0) + Number(counts.updated ?? 0) + Number(counts.shared ?? 0)
  return {
    plan_id: plan.planId, already_applied: plan.applied === true, counts: numbers(counts), warnings: warnings ?? [],
    ...(Array.isArray(previouslySkippedX) ? { previously_skipped_x: some(previouslySkippedX, 100) } : {}),
    rejected: some(plan.rejected.map(refusedRow), 100), changes: { ...some(changes, 50), conflicts }, existing: some(plan.existing, 50),
    next: plan.applied ? 'Stump already holds everything in this file as the file has it. There is nothing to apply.'
      : writes ? `Nothing is written yet. Compare the counts with the old product, and tell the owner what is rejected${conflicts ? ', and which posts changed there but stay as they were edited here (conflict in changes): put those changes in by hand' : ''}${changes.length > 50 ? '. changes has the first 50: import_review pages through what the plan would write' : ''}. Then call import_apply with this plan_id.`
        : 'This file would write nothing. Read rejected, changes and existing for why.',
  }
}

type Job = { state: string; checkpoint: number; total: number } | undefined
interface Following { pictures?: { waiting: number }; checks_waiting?: number }

async function applied(run: ActionRun, planId: string) {
  const job = answered<{ job: NonNullable<Job> }>(await run.kit('apply', { planId })).job
  const written = job.state === 'completed'
  // Pictures and draft checks follow the records, a few per call.
  const after = (written ? await run.entry.settle(run.authority) : undefined) as Following | undefined
  const done = written && !after?.pictures?.waiting && !after?.checks_waiting
  return { plan_id: planId, state: job.state, records: { done: job.checkpoint, total: job.total }, ...after, done,
    next: !done ? 'Call import_apply again with the same plan_id and a new idempotency_key.'
      : run.name === 'buffer' || run.name === 'posts' ? `Read it back with import_status. The queued posts, and the drafts and posts that waited for approval, stay held until each account is connected and the owner records that ${run.name === 'buffer' ? 'Buffer' : 'the old tool'} no longer holds them.` : 'Read it back with import_status.' }
}

async function takenBack(run: ActionRun, planId: string, before: boolean) {
  const { job, state, kept } = answered<{ job?: Job; state?: string; kept?: unknown[] }>(await undoImport(run, { planId }))
  const now = job?.state ?? state!, done = ['undone', 'rolled_back', 'cancelled'].includes(now)
  return { plan_id: planId, state: now, kept: some(kept ?? [], 100), done,
    next: !done ? 'Call import_apply again with the same plan_id, undo true and a new idempotency_key.'
      : now === 'cancelled' ? 'Nothing had been written. The plan is gone.'
        : before ? 'This import was already taken back, and this call changed nothing. What that undo kept is Stump\'s own now and is still there.'
          : kept?.length ? 'What this import wrote is gone, except what kept names: edited since, or in_use, as an account is while posts written here still name it. That stays and is Stump\'s own now.' : 'Everything this import wrote is gone.' }
}

/** Where one source's import stands, read from the records as Stump holds them now. */
async function standing(run: ActionRun) {
  const { head_id, pending_id } = await lineage(run)
  const job = async (planId: string) => answered<{ job: Job }>(await run.kit('status', { planId })).job
  const pending = pending_id ? await job(pending_id) : undefined
  const waiting = pending_id ? { plan_id: pending_id, state: pending?.state ?? 'planned', records: { done: pending?.checkpoint ?? 0, total: pending?.total ?? null } } : null
  if (!head_id) return { source: run.name, pending: waiting, applied: null }
  const head = await job(head_id)
  if (head?.state !== 'completed') return { source: run.name, pending: waiting, applied: { plan_id: head_id, state: head?.state, records: { done: head?.checkpoint, total: head?.total } } }
  const found = answered<{ sourceIds: Array<{ kind: string; sourceId: string; status: string; reason?: string; shared?: boolean }>; counts: { sourceRecords: number; present: number; explained: number; shared?: number; byKind: Record<string, number> } }>(await run.kit('reconcile', { planId: head_id }))
  const shared = found.counts.shared ?? 0
  return { source: run.name, pending: waiting, applied: {
    plan_id: head_id, state: head.state, records: { file: found.counts.sourceRecords, as_imported: found.counts.present,
      ...(shared ? { shared } : {}), left_out: found.counts.explained - shared, by_kind: found.counts.byKind },
    left_out: some(found.sourceIds.filter(row => row.status === 'explained' && !row.shared).map(row => ({ kind: row.kind, source_id: row.sourceId, reason: row.reason })), 100),
    changed_since: some(found.sourceIds.filter(row => row.status === 'mismatched').map(row => ({ kind: row.kind, source_id: row.sourceId })), 100),
    ...await run.entry.settled?.(),
  } }
}

export const importTools: StumpTool[] = [{
  name: 'stump.data.import', title: 'Move in from another tool',
  description: 'Bring another tool\'s accounts, past posts with their results, queue and drafts into Stump. import_plan previews a file and writes nothing. import_review lists every change of a plan that waits. import_apply writes the plan, or takes it back with undo true. import_status reads back what Stump holds. A tool without a source of its own, such as Metricool or Later, comes in with source posts. Queued posts and drafts arrive held, and go out only after the owner records that the old queue is empty (Settings → Import) and stump.calendar.plan release_import. The owner allows imports for each agent in Settings → Agents.',
  scope: 'stump:import', classes: ['standard', 'sensitive', 'destructive'], clauses: ['STUMP-IMPORT-001', 'STUMP-IMPORT-003', 'STUMP-IMPORT-005', 'STUMP-IMPORT-010', 'STUMP-VENUE-004'],
  // Names and reasons in the answers are the file's own words.
  untrusted: true,
  actions: {
    import_plan: {
      roles: OWNER, imports: true, properties: { source, file }, required: ['source', 'file'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      summary: args => ({ target: { name: `Read an export from ${PRODUCTS[String(args.source)]} and preview its import. Nothing is written.` } }),
      async run(args, ctx) {
        const given = args.file as { name: string; text?: string; gzip?: string }, bytes = await bytesOf(given)
        const run = await actionRun(ctx, String(args.source))
        const uploadId = await run.upload(given.name.trim() || 'export', bytes)
        return preview(answered<Preview>(await planImport(run, { uploadId })))
      },
    },
    import_review: {
      roles: OWNER, read: true, properties: { plan_id, offset: { type: 'integer', minimum: 0, maximum: IMPORT_LIMITS.maxRecords, description: 'next_offset of the page before.' } },
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      async run(args, ctx) {
        if (args.plan_id === undefined) return { waiting: await waitingPlans(ctx.db, Object.keys(PRODUCTS)) }
        const plan = await planned(ctx, args)
        // Once it is being written, Stump's records already hold part of it, and there is no before and after to show.
        if (plan.job) return refuse('import_refused', { cause: 'import_started', plan_id: args.plan_id, state: plan.state, reason: 'This import has started. Read import_status for where it stands.' })
        const run = await actionRun(ctx, plan.name)
        return { plan_id: args.plan_id, source: plan.name, file: plan.file, ...await plannedChanges(ctx.db, run.entry, await run.reviewed(String(args.plan_id)), Number(args.offset ?? 0)) }
      },
    },
    import_apply: {
      roles: OWNER, imports: args => args.undo !== true, properties: { plan_id, undo: { type: 'boolean', description: 'True takes the import back instead: removes what it wrote and keeps what someone changed since.' } }, required: ['plan_id'],
      classify: async (args, ctx) => applyClasses(await planned(ctx, args), args.undo === true),
      async summary(args, ctx) {
        const plan = await planned(ctx, args), from = PRODUCTS[plan.name]
        if (args.undo === true) return { target: { id: String(args.plan_id), name: `Take back the import from ${from}: ${plan.checkpoint} records` } }
        const { created, updated, shared = 0, changed = [] } = plan.summary.planned ?? { created: 0, updated: 0 }
        const evidence = shared ? ` and save evidence for ${shared} shared X post${shared === 1 ? '' : 's'}` : ''
        return { target: { id: String(args.plan_id), name: `Bring ${created - shared} new and ${updated} changed records from ${from} into Stump${evidence}` },
          items: [...plan.file ? [`File: ${plan.file}`] : [], ...Object.entries(numbers(plan.summary)).map(([key, value]) => `${COUNTED[key] ?? key.replace(/_/g, ' ')}: ${value}`), ...changed] }
      },
      async run(args, ctx) {
        const planId = String(args.plan_id), plan = await planned(ctx, args)
        if (args.undo !== true && undone(plan)) return refuse('import_refused', { cause: 'import_taken_back', plan_id: planId, state: plan.state })
        const run = await actionRun(ctx, plan.name)
        return args.undo === true ? takenBack(run, planId, plan.state === 'undone' || plan.state === 'rolled_back') : applied(run, planId)
      },
    },
    import_status: {
      roles: OWNER, read: true, properties: { source }, required: ['source'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      run: async (args, ctx) => standing(await actionRun(ctx, String(args.source))),
    },
  },
}]
