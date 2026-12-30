import { targetIdentity } from '../../modules/import-kit/src/d1/erasure-index.ts'
import { guard } from '../../modules/import-kit/src/d1/guards.ts'
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity.ts'
import { IMPORT_DOOR_KEY } from './door-key.ts'
import type { ImportRun, KitAnswer } from './review.ts'

type Report = 'hootsuite' | 'sprout-social'
export type XResolution = { head: string; effect: string; shared: boolean }
type Candidate = { sourceId: string; networkId: string; peer: string; shared: boolean }
type Input = Candidate & { known: boolean; occupied: boolean; saved?: XResolution }
type Receipt = { ok: boolean; planId: string; bundleSha256: string; counts: { nativeTargets: number }
  sourceIds: Array<{ sourceId: string; kind: string; status: string; reason?: string }> }

export const EXISTING_X = 'This X post is already in the ledger. Stump kept the existing entry.'
export const samePost = (id: string, post: string) =>
  `EXISTS(SELECT 1 FROM stump_ledger n WHERE n.id=${id} AND n.network='x' AND n.network_id=${post})`
const latest = 'This file could replace a later report. Review the exact file from the latest applied import for this source.'
const uncertain = 'Stump could not verify the earlier X post and its withdrawal. Check Ledger, corrections and pending imports against your original reports and backup before trying again.'

/** A pending catch-up prepared by the old reader can contain a stale addition
 * and replace a newer neighbor. Leave it available for explicit cancellation.
 * Existing jobs still resume under their original approvals. */
export async function checkPendingX(run: Pick<ImportRun, 'db' | 'name' | 'kit'>, id: unknown): Promise<KitAnswer | null> {
  if (typeof id !== 'string') return null
  // Up to v0.1.78 a Hootsuite review replaced a post's whole reading, so it can
  // still remove figures its report leaves out. The summary is kept per file.
  // Only one written for this very plan can clear it. Early versions wrote none.
  if (run.name === 'hootsuite' && await run.db.prepare(`SELECT 1 FROM ik_door_plans p JOIN ik_door_namespaces n ON n.pending_id=p.id
    LEFT JOIN stump_import_summaries s ON s.namespace=p.namespace AND s.bundle_sha256=p.bundle_sha256 AND s.summary->>'$.planned.plan_id'=p.id
    WHERE p.installation_id=? AND p.namespace=? AND p.id=? AND p.previous_id IS NOT NULL AND p.job_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE operation_key='door:'||p.id)
      AND s.summary->>'$.planned.updated' IS NOT 0 AND s.summary->>'$.planned.keeps_figures' IS NULL`)
    .bind(IMPORT_DOOR_KEY, run.name, id).first()) {
    return { ok: false, status: 409, body: { error: 'x_report_review_required', details: {
      reason: 'This review predates keeping the figures a later report leaves out. Cancel the pending review and review the file again.',
    } } }
  }
  const plan = await run.db.prepare(`SELECT p.previous_id FROM ik_door_plans p JOIN ik_door_namespaces n ON n.pending_id=p.id
    LEFT JOIN stump_import_summaries s ON s.namespace=p.namespace AND s.bundle_sha256=p.bundle_sha256
    WHERE p.installation_id=? AND p.namespace=? AND p.id=? AND p.previous_id IS NOT NULL
      AND p.job_id IS NULL AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE operation_key='door:'||p.id)
      AND s.summary->>'$.planned.x_fingerprint' IS NOT p.fingerprint`)
    .bind(IMPORT_DOOR_KEY, run.name, id).first<{ previous_id: string }>()
  if (!plan) return null
  const prior = await run.kit('reconcile', { planId: plan.previous_id })
  if (!prior.ok) return prior
  const receipt = prior.body as unknown as Receipt
  const posts = receipt.sourceIds.filter(item => item.kind === 'ledger_entry')
  // These reports have one target per imported post. A date range absent
  // from the last file is also explained, but still has all its targets.
  if (posts.length === receipt.counts.nativeTargets || !posts.some(post => post.status === 'explained')) return null
  return { ok: false, status: 409, body: { error: 'x_report_review_required', details: {
    reason: 'This review predates the check for skipped X posts. Cancel the pending review and review the exact file from the latest applied import.',
  } } }
}

// Erasure can withdraw a whole snapshot. Only IDs unseen in all its surviving
// jobs can go through as ordinary additions. The kit still screens the file.
async function unseen(db: D1Database, source: Report, rows: Input[]) {
  const { results } = await db.prepare(`SELECT j.destination,j.namespace,i.job_id FROM ik_jobs j
    JOIN ik_door_plans d ON d.job_id=j.id LEFT JOIN ik_d1_indexed_jobs i ON i.job_id=j.id AND i.fingerprint=j.fingerprint
    WHERE d.installation_id=? AND d.namespace=? AND j.state='completed'`)
    .bind(IMPORT_DOOR_KEY, source).all<{ destination: string; namespace: string; job_id: string | null }>()
  for (const job of results) {
    if (!job.job_id) return false
    const ids = rows.map(row => sourceIdentity(job.destination, job.namespace, 'ledger_entry', row.sourceId))
    for (const chunk of jsonChunks(ids)) {
      if (await db.prepare(`SELECT 1 FROM ik_d1_plan_index WHERE job_id=? AND source_identity IN (SELECT value FROM json_each(?))`)
        .bind(job.job_id, chunk).first()) return false
    }
  }
  return results.length > 0
}

// The skip alone names no owner. Require an approved import of the precise X
// post before this report, and either its live unchanged entry or a completed
// Undo which actually removed it afterwards. Repeat this check at the write.
function evidence(source: Report, head: string, checks: string) {
  const other = source === 'hootsuite' ? 'sprout-social' : 'hootsuite'
  const sprout = other === 'sprout-social'
  const table = sprout ? 'stump_sprout_imports' : 'stump_hootsuite_imports'
  const key = sprout ? 'entry_id' : 'native_id'
  return {
    sql: `SELECT k.value->>'$.sourceId' AS id,p.id AS effect
      FROM json_each(?) k
      JOIN ik_door_plans d ON d.id=? AND d.installation_id=? AND d.namespace=? AND d.complete=1
      JOIN ik_door_namespaces active ON active.head_id=d.id
      JOIN ik_jobs own ON own.id=d.job_id AND own.state='completed' AND own.fingerprint=d.fingerprint
      JOIN ik_door_approvals a ON a.plan_id=d.id AND a.fingerprint=d.fingerprint
      JOIN ik_provenance p ON p.destination=? AND p.target_kind='ledger_entry' AND p.target_id=k.value->>'$.target'
      JOIN ik_jobs j ON j.id=p.job_id
      JOIN ik_door_plans origin ON origin.job_id=j.id AND origin.installation_id=d.installation_id
        AND origin.namespace=? AND origin.complete=1 AND origin.fingerprint=j.fingerprint
      JOIN ik_door_approvals b ON b.plan_id=origin.id AND b.fingerprint=origin.fingerprint
      JOIN ik_door_namespaces other ON other.installation_id=d.installation_id AND other.namespace=origin.namespace
      LEFT JOIN ik_d1_reversal_reports r ON r.job_id=j.id AND r.effect_id=p.id
      WHERE other.pending_id IS NULL AND b.approved_at<=a.approved_at
        AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=d.id)
        AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=origin.id)
        AND (SELECT MAX(rowid) FROM ik_batches WHERE job_id=j.id AND action='apply')
          < (SELECT MIN(rowid) FROM ik_batches WHERE job_id=own.id AND action='apply')
        AND NOT EXISTS(SELECT 1 FROM ik_provenance newer WHERE newer.destination=p.destination
          AND newer.target_kind=p.target_kind AND newer.target_id=p.target_id AND newer.rowid>p.rowid)
        AND NOT EXISTS(SELECT 1 FROM ik_provenance held WHERE held.destination=own.destination
          AND held.target_kind=p.target_kind AND held.target_id=k.value->>'$.sourceId')
        AND NOT EXISTS(SELECT 1 FROM ik_d1_erased_sources WHERE destination=p.destination AND identity=p.source_identity)
        AND NOT EXISTS(SELECT 1 FROM ik_d1_erased_targets WHERE destination=p.destination AND identity=k.value->>'$.identity')
        AND NOT EXISTS(SELECT 1 FROM stump_ledger_versions WHERE entry_id=k.value->>'$.peer')
        AND NOT EXISTS(SELECT 1 FROM stump_ledger_versions v JOIN stump_ledger n ON n.id=v.entry_id
          WHERE n.network='x' AND v.fields->>'$.network_id'=k.value->>'$.networkId')
        AND NOT EXISTS(SELECT 1 FROM stump_ledger n WHERE n.network='x' AND n.network_id=k.value->>'$.networkId' AND n.id<>k.value->>'$.peer')
        AND CASE WHEN k.value->>'$.shared' THEN
          j.state='completed' AND p.reversed=0 AND EXISTS(
            SELECT 1 FROM ${table} i JOIN stump_ledger n ON n.id=i.${key}
            WHERE n.id=k.value->>'$.peer' AND n.network='x' AND n.network_id=k.value->>'$.networkId'
              AND n.state='posted' AND n.legal_hold IS NULL AND n.updated_at=CAST(i.native_marker AS INTEGER)
              AND i.kit_revision=p.record_json->>'$.appliedRevision'${sprout ? ' AND i.released=0' : ''})
        ELSE
          j.state='undone' AND p.reversed=1 AND p.record_json->>'$.before' IS NULL
          AND r.record_json->>'$.disposition'='reversed' AND r.record_json->>'$.reason'='unchanged'
          AND r.record_json->>'$.redacted' IS NULL
          AND r.record_json->>'$.expected.ownedValue.value.network'='x'
          AND r.record_json->>'$.expected.ownedValue.value.network_id'=k.value->>'$.networkId'
          AND r.record_json->>'$.expected.ownedHash'=r.record_json->>'$.observed.ownedHash'
          AND (SELECT MIN(rowid) FROM ik_batches WHERE job_id=j.id AND action='undo')
            > (SELECT MAX(rowid) FROM ik_batches WHERE job_id=own.id AND action='apply')
          AND NOT EXISTS(SELECT 1 FROM stump_ledger WHERE id=k.value->>'$.peer')
          AND NOT EXISTS(SELECT 1 FROM ${table} WHERE ${key}=k.value->>'$.peer')
        END`,
    params: [checks, head, IMPORT_DOOR_KEY, source, sprout ? 'stump-sprout-social' : 'stump-hootsuite', other],
  }
}

function check(source: Report, { sourceId, networkId, peer, shared }: Candidate) {
  const target = source === 'hootsuite' ? peer : `hootsuite-x:${networkId}`
  const destination = source === 'hootsuite' ? 'stump-sprout-social' : 'stump-hootsuite'
  return { sourceId, networkId, peer, shared, target, identity: targetIdentity(destination, 'ledger_entry', target) }
}

/** The kit can reuse an earlier explanation without calling the mapper. Only a
 * proven skip in the latest file gets a resolution fact in its normalized row.
 * Keep it stable on later reviews. The file bytes and source ID never change. */
export class XReview {
  run?: ImportRun
  head?: string
  problem?: string
  readonly repairs = new Map<string, string>()

  private stop(reason: string): never {
    this.problem = reason
    throw new Error('X_REPORT_REVIEW_REQUIRED')
  }

  async resolve(source: Report, bundle: string, rows: Input[]) {
    const facts = new Map<string, XResolution>()
    for (const row of rows) if (row.saved) facts.set(row.sourceId, row.saved)
    // A second read on a refused request is the kit screening the original
    // file for erased records. Let it finish without trying the repair again.
    if (this.problem || !this.run || !this.head || !rows.length) return facts
    const { db } = this.run
    const paired = rows.filter(row => row.known && row.shared).map(row => [row.peer, row.networkId])
    for (const chunk of jsonChunks(paired)) {
      if (await db.prepare(`SELECT 1 FROM json_each(?) k WHERE NOT ${samePost("k.value->>'$[0]'", "k.value->>'$[1]'")}`).bind(chunk).first()) {
        this.stop('The X post ID changed in Ledger. Check the correction before reviewing this report.')
      }
    }
    if ((facts.size || rows.some(row => row.occupied)) && await db.prepare(`SELECT 1 FROM ik_door_plans old JOIN ik_jobs j ON j.id=old.job_id
        JOIN ik_door_plans current ON current.id=? WHERE old.installation_id=current.installation_id
        AND old.namespace=current.namespace AND old.bundle_sha256=? AND current.bundle_sha256<>old.bundle_sha256 AND j.state='completed'`)
      .bind(this.head, bundle).first()) this.stop(latest)
    const unknown = rows.filter(row => !row.known && !row.occupied)
    if (!unknown.length) return facts
    const answer = await this.run.kit('reconcile', { planId: this.head })
    if (!answer.ok && answer.body.error === 'snapshot_withdrawn' && await unseen(db, source, unknown)) return facts
    if (!answer.ok) this.stop(uncertain)
    const prior = answer.body as unknown as Receipt
    const recorded = new Map(prior.sourceIds.filter(row => row.kind === 'ledger_entry').map(row => [row.sourceId, row]))
    const skipped = unknown.filter(row => recorded.has(row.sourceId))
    if (!skipped.length) return facts
    if (prior.bundleSha256 !== bundle) this.stop(latest)
    if (!prior.ok || prior.planId !== this.head || skipped.some(row => {
      const item = recorded.get(row.sourceId)!
      return item.status !== 'explained' || item.reason !== EXISTING_X
    })) this.stop(uncertain)
    const candidates = new Map(skipped.map(row => [row.sourceId, row]))
    for (const chunk of jsonChunks(skipped.map(row => check(source, row)))) {
      const query = evidence(source, this.head, chunk)
      const found = await db.prepare(query.sql).bind(...query.params).all<{ id: string; effect: string }>()
      for (const { id, effect } of found.results) {
        if (facts.has(id)) this.stop(uncertain)
        facts.set(id, { head: this.head, effect, shared: candidates.get(id)!.shared })
        this.repairs.set(id, candidates.get(id)!.networkId)
      }
    }
    if (this.repairs.size !== skipped.length) this.stop(uncertain)
    return facts
  }
}

export function guardRepair(source: Report, proof: XResolution, sourceId: string, networkId: string, peer: string) {
  const query = evidence(source, proof.head, JSON.stringify([check(source, { sourceId, networkId, peer, shared: proof.shared })]))
  const own = source === 'hootsuite' ? 'stump_hootsuite_imports WHERE target_id=?' : 'stump_sprout_imports WHERE entry_id=?'
  // Later approved corrections and their reversals already hold this target.
  return guard({ sql: `EXISTS(SELECT 1 FROM ${own}) OR EXISTS(SELECT 1 FROM (${query.sql}) WHERE effect=?)`,
    params: [sourceId, ...query.params, proof.effect] })
}
