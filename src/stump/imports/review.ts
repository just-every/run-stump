// What Stump adds to the kit's plan and undo, whoever runs them: the owner's
// import door (door.ts) or an agent the owner allowed (agent.ts). Each brings its
// own way to call the kit and its own live authority, asserted in every write.
import type { D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { dropUploadNamingErased } from '../data/erased-uploads.ts'
import { REJECTED_KIND } from '../lib/imports/index.ts'
import type { PlanRow } from '../venues/import/changes.ts'
import { VENUE_DESTINATION } from '../venues/import/source.ts'
import { BRAND24_DESTINATION } from './brand24-targets.ts'
import { changedFigures, type PastPost } from './changed-figures.ts'
import { changedPosts } from './changed-posts.ts'
import { IMPORT_DOOR_KEY } from './door-key.ts'
import type { ImportSource } from './sources.ts'
import { checkPendingX } from './x-recovery.ts'

/** The permanent door key for settings, lineage and history. Never change it. */
export { IMPORT_DOOR_KEY }
export const IMPORT_LIMITS = { maxBytes: 8_388_608, maxRecords: 100_000 }

export interface KitAnswer { ok: boolean; status: number; body: Record<string, unknown> }
export type KitVerb = 'plan' | 'apply' | 'status' | 'reconcile' | 'undo'
export interface ImportRun {
  db: D1Database
  name: string
  entry: ImportSource
  authority: D1Sql
  kit(verb: KitVerb, input: Record<string, unknown>): Promise<KitAnswer>
}
export interface Preview {
  planId: string; fingerprint: string; bundleSha256: string; created: boolean; applied?: boolean
  summary: Record<string, number | string[]>; rejected: Array<{ kind: string; sourceId: string; reason: string }>
  differences: Record<'additions' | 'replacements' | 'unchanged' | 'gone' | 'conflicts', string[]> & { shared?: string[] }
  changes: unknown[]; existing: unknown[]
}

const refused = (error: string, status: number, details?: Record<string, unknown>): KitAnswer => ({ ok: false, status, body: { error, ...(details ? { details } : {}) } })

const NAMES_ERASED = 'This file names somebody whose data was erased here. Nothing was imported. Take their rows out and import it again.'

export const lineage = async ({ db, name }: Pick<ImportRun, 'db' | 'name'>) =>
  await db.prepare('SELECT head_id,pending_id FROM ik_door_namespaces WHERE installation_id=? AND namespace=?').bind(IMPORT_DOOR_KEY, name)
    .first<{ head_id: string | null; pending_id: string | null }>() ?? { head_id: null, pending_id: null }

/** Forgets an upload that may hold protected material, under the same live authority. */
export async function forgetUpload({ db, name, authority }: Pick<ImportRun, 'db' | 'name' | 'authority'>, uploadId: string) {
  const where = `id=? AND installation_id=? AND namespace=? AND ${authority.sql}`
  const scope = [uploadId, IMPORT_DOOR_KEY, name, ...authority.params ?? []]
  await db.batch([
    db.prepare(`DELETE FROM ik_door_chunks WHERE upload_id IN (SELECT id FROM ik_door_uploads WHERE ${where})`).bind(...scope),
    db.prepare(`DELETE FROM ik_door_uploads WHERE ${where}`).bind(...scope),
  ])
}

/** Cancels the source's plan that was reviewed and never applied: a new upload takes its place. */
async function cancelUnapplied(run: ImportRun) {
  const { pending_id } = await lineage(run)
  if (!pending_id) return
  const started = await run.db.prepare(`SELECT 1 FROM ik_door_plans p WHERE p.id=? AND (p.job_id IS NOT NULL OR EXISTS(SELECT 1 FROM ik_jobs j WHERE j.operation_key='door:'||p.id))`).bind(pending_id).first()
  if (!started) await run.kit('undo', { planId: pending_id })
}

/** The sources whose later file once replaced a post's whole reading: Hootsuite up to v0.1.78, Buffer and a posts file up to v0.1.80. */
const KEEPS_FIGURES = ['hootsuite', 'buffer', 'posts']

/**
 * A review made by such a version and still waiting can remove figures its file
 * leaves out. The summary is kept per file, so only one written for this very
 * plan can clear it, and early versions wrote none. The reader that wrote
 * posts_fingerprint accepted a Bluesky record key across accounts. Require a
 * fresh check because the plan may already hold the old link as if the file
 * supplied it. A started job keeps its approval.
 */
async function outdated({ db, name }: Pick<ImportRun, 'db' | 'name'>, planId: string): Promise<KitAnswer | null> {
  if (!KEEPS_FIGURES.includes(name)) return null
  const found = await db.prepare(`SELECT 1 FROM ik_door_plans p JOIN ik_door_namespaces n ON n.pending_id=p.id
    LEFT JOIN stump_import_summaries s ON s.namespace=p.namespace AND s.bundle_sha256=p.bundle_sha256 AND s.summary->>'$.planned.plan_id'=p.id
    WHERE p.installation_id=? AND p.namespace=? AND p.id=? AND p.previous_id IS NOT NULL AND p.job_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE operation_key='door:'||p.id)
      AND s.summary->>'$.planned.updated' IS NOT 0 AND (s.summary->>'$.planned.keeps_figures' IS NULL
        OR (p.namespace='posts' AND s.summary->>'$.sent' IS NOT 0 AND s.summary->>'$.planned.posts_fingerprint_v2' IS NOT p.fingerprint))`)
    .bind(IMPORT_DOOR_KEY, name, planId).first()
  return found ? refused(name === 'hootsuite' ? 'x_report_review_required' : 'import_review_required', 409, {
    reason: name === 'posts' ? 'This review predates the current checks on sent post IDs and accounts. Cancel the pending review and preview the file again.'
      : 'This review predates keeping the figures a later report leaves out. Cancel the pending review and review the file again.' }) : null
}

/** Why a reviewed plan nobody started can no longer be applied as it was reviewed, or null when it can. */
export async function checkPending(run: Pick<ImportRun, 'db' | 'name' | 'entry' | 'kit'>, planId: unknown): Promise<KitAnswer | null> {
  if (typeof planId !== 'string') return null
  return await outdated(run, planId) ?? (run.entry.xReview ? checkPendingX(run, planId) : null)
}

/**
 * Once a source has an applied import, a new file is planned against it (a
 * catch-up): a changed row replaces only what nobody edited here, and an
 * edited one is named as a conflict. A file that changes nothing is the
 * applied import itself: its plan is that import, so applying it again is a
 * no-op and Undo stays in line.
 */
export async function planImport(run: ImportRun, given: Record<string, unknown>): Promise<KitAnswer> {
  const { db, name, entry, kit } = run
  const x = entry.xReview
  if (!x) await cancelUnapplied(run)
  const { head_id, pending_id } = await lineage(run)
  if (x) {
    x.run = run
    x.head = head_id ?? undefined
  }
  let answer: KitAnswer, catchup = !!x && given.catchup === true
  if (given.catchup === undefined && head_id) {
    answer = await kit('plan', { ...given, catchup: true }); catchup = true
    if (!answer.ok && answer.body.error === 'catchup_requires_baseline') { answer = await kit('plan', given); catchup = false }
  } else answer = await kit('plan', given)
  // Let the kit screen refused uploads. Never cancel or reuse another
  // review, even for the same bytes and even if it arrived during planning.
  if (x && (answer.body.error === 'namespace_has_pending_import' || answer.ok && !answer.body.created && answer.body.planId === pending_id)) {
    return refused('namespace_has_pending_import', 409, { planId: pending_id,
      reason: 'A review is still pending for this source. Finish it or cancel it before reviewing another file.' })
  }
  if (!answer.ok) {
    if (x?.problem && answer.body.error === 'source_raw_reader_failed') {
      return refused('x_report_review_required', 409, { reason: x.problem })
    }
    // A refused venue list that names a journalist an erasure keeps out is refused for that, and goes.
    if (entry.destination === VENUE_DESTINATION && typeof given.uploadId === 'string' && await dropUploadNamingErased(db, IMPORT_DOOR_KEY, name, given.uploadId)) return refused('source_erased', 409)
    // The kit names only that the reader failed; the reader's own words say what the file should hold.
    const reason = entry.failure(), erased = entry.erased?.()
    if (!erased && answer.body.error === 'erased_links_unknown') return refused('source_erased', 409, { reason: NAMES_ERASED })
    if (!erased && answer.body.error === 'import_attribution_missing') return refused('import_attribution_missing', answer.status, { reason: 'The Undo of a later import kept a record the earlier import also brought. Undo that earlier import too (it keeps what you edited or sent), then import this file.' })
    if (reason && (erased || answer.body.error === 'source_raw_reader_failed')) {
      // A refused workbook may contain protected material.
      if (entry.destination === BRAND24_DESTINATION && typeof given.uploadId === 'string') await forgetUpload(run, given.uploadId)
      return refused(erased ? 'source_erased' : 'source_raw_reader_failed', erased ? 409 : answer.status, { reason })
    }
    return answer
  }
  // The kit can leave an erased person's records out and plan the rest. Here the rest may still speak of them in its own words, so the file is refused whole.
  if (answer.body.leftOut) {
    if (!x || answer.body.created) await kit('undo', { planId: answer.body.planId })
    return refused('source_erased', 409, { reason: NAMES_ERASED })
  }
  const result = answer.body as unknown as Preview, d = result.differences, bundle = result.bundleSha256
  // Refused rows are the file's own; a changed row the import will not take is a conflict, listed with the changes.
  const keyed = (key: string) => { const [kind, sourceId] = JSON.parse(key) as [string, string]; return { kind, sourceId } }
  if (x && (x.problem || !result.created || x.repairs.size && (!catchup || d.replacements.length || d.conflicts.length
    || d.additions.length !== x.repairs.size || d.additions.some(key => !x.repairs.has(keyed(key).sourceId))))) {
    if (result.created) await kit('undo', { planId: result.planId })
    return refused('x_report_review_required', 409, { reason: x.problem ?? 'Review the latest report separately. A repair cannot replace other entries.' })
  }
  const reasons = new Map(result.rejected.map(row => [`${row.kind}|${row.sourceId}`, row.reason]))
  result.rejected = entry.rejected() ?? result.rejected.filter(row => row.kind === REJECTED_KIND)
  const rows: PlanRow[] = [...d.replacements.map(key => ({ ...keyed(key), conflict: false })), ...d.conflicts.map(key => ({ ...keyed(key), conflict: true }))]
    .filter(row => row.kind !== REJECTED_KIND).map(row => ({ ...row, reason: reasons.get(`${row.kind}|${row.sourceId}`) ?? null }))
  const additions = entry.includeAdditions ? d.additions.map(key => ({ ...keyed(key), conflict: false, reason: null })) : []
  result.changes = await entry.changes([...rows, ...additions])
  result.existing = entry.existing()
  // The second report adds evidence, but no second Ledger post. Keep every
  // write in the approval count, even for a file of entirely shared posts.
  if ((name === 'hootsuite' || name === 'sprout-social') && result.existing.length) {
    const existing = new Set((result.existing as { source_id: string; shared: boolean }[]).filter(row => row.shared).map(row => row.source_id))
    const additions: string[] = [], shared: string[] = []
    for (const key of d.additions) (existing.has(keyed(key).sourceId) ? shared : additions).push(key)
    if (shared.length) {
      result.differences = { ...d, additions, shared }
      result.summary.created = additions.length
      result.summary.shared = shared.length
    }
  }
  // What this plan would write, and the figures and posts it changes, are kept beside the file's own counts, for whoever approves it later.
  const summary = entry.summary()
  const { planned: _planned, ...stored } = summary ?? JSON.parse((await db.prepare('SELECT summary FROM stump_import_summaries WHERE namespace=? AND bundle_sha256=?').bind(name, bundle).first<{ summary: string }>())?.summary ?? '{}')
  const planned = { plan_id: result.planId, created: d.additions.length, updated: d.replacements.length,
    ...(x && catchup ? { x_fingerprint: result.fingerprint } : {}), ...(KEEPS_FIGURES.includes(name) ? { keeps_figures: true } : {}),
    ...(name === 'posts' && result.created && summary ? { posts_fingerprint_v2: result.fingerprint } : {}),
    ...(result.summary.shared ? { shared: result.summary.shared } : {}), 
    changed: [...entry.destination === VENUE_DESTINATION ? [] : changedFigures(result.changes as PastPost[]), ...changedPosts(result.changes)] }
  await db.prepare('INSERT INTO stump_import_summaries(namespace,bundle_sha256,summary) VALUES(?,?,?) ON CONFLICT DO UPDATE SET summary=excluded.summary')
    .bind(name, bundle, JSON.stringify({ ...stored, planned })).run()
  result.summary = { ...result.summary, ...stored }
  if (x?.repairs.size) result.summary.previouslySkippedX = [...x.repairs.values()]
  if (entry.preview) Object.assign(result, entry.preview(result.differences.additions.map(keyed)))
  const nothing = !d.additions.length && !d.replacements.length && !rows.some(row => row.conflict)
  if (catchup && nothing) {
    // Nothing to write: drop this catch-up and answer the applied import's own plan.
    await kit('undo', { planId: result.planId })
    const current = (await lineage(run)).head_id
    const head = current ? await db.prepare('SELECT id,fingerprint FROM ik_door_plans WHERE id=?').bind(current).first<{ id: string; fingerprint: string }>() : null
    if (head) Object.assign(result, { planId: head.id, fingerprint: head.fingerprint, created: false, applied: true })
  }
  return answer
}

/** Undo keeps what was edited since, and what something else now uses; it says which. */
export async function undoImport(run: ImportRun, input: Record<string, unknown>): Promise<KitAnswer> {
  if (typeof input.planId === 'string') {
    // An applied import under a later one cannot be undone on its own: the later one names its records.
    const checked = await run.kit('status', { planId: input.planId })
    if (checked.ok) {
      const row = await run.db.prepare('SELECT j.state FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id WHERE p.id=? AND p.installation_id=? AND p.namespace=?')
        .bind(input.planId, IMPORT_DOOR_KEY, run.name).first<{ state: string }>()
      const { head_id } = await lineage(run)
      if (row?.state === 'completed' && head_id && head_id !== input.planId) return refused('import_superseded', 409, { planId: head_id, reason: 'A newer import of this list is applied over this one. Undo the newer import first.' })
    }
  }
  const answer = await run.kit('undo', input)
  if (!answer.ok) return answer
  const job = answer.body.job as { id?: string; state?: string } | undefined
  const kept = job?.id ? await run.entry.kept(job.id) : []
  // A finished Undo hands what it kept back to Stump: a later import of the list meets it as already in the register.
  if (job?.state === 'undone') await run.entry.release(kept)
  answer.body.kept = kept
  return answer
}
