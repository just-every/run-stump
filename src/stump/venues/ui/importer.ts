// The browser side of the import door: Base's 64 KiB chunk upload, the saved
// dry run, the reviewed apply and Undo, at /api/operator/import/*?source=<id>.
export type ImportSourceId = 'outreach-md' | 'venues-csv' | 'buffer' | 'posts' | 'hootsuite' | 'sprout-social' | 'brand24'
  | 'hootsuite-inbox-contacts' | 'hootsuite-inbox-conversations' | 'hootsuite-inbox-messages' | 'hootsuite-inbox-users'
const CHUNK = 65_536

export class ImportError extends Error {
  constructor(readonly code: string, readonly details: Record<string, unknown> = {}) { super(code); this.name = 'ImportError' }
}

async function post<T>(action: string, source: ImportSourceId, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/operator/import/${action}?source=${source}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) })
  const answer = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw new ImportError(typeof answer.error === 'string' ? answer.error : 'import_failed', (answer.details ?? {}) as Record<string, unknown>)
  return answer as T
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('')
const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
function base64(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

export interface Change {
  kind: 'venue' | 'product' | 'entry' | 'contact' | 'conversation' | 'message'; source_id: string; id: string; name: string | null
  conflict: boolean; cause: string | null; reason: string | null; fields: Array<{ field: string; before: unknown; after: unknown }>
  /** Metrics the later file leaves out, kept from an earlier one. */
  from_earlier_report?: string[]
}
export interface Plan {
  planId: string; fingerprint: string; created: boolean
  /** The file is the applied import itself: nothing to write. */
  applied?: boolean
  changes: Change[]
  /** Existing rows stay in place. Shared X posts can keep a second report's evidence. */
  existing?: Array<{ kind: 'venue' | 'product' | 'entry'; source_id: string; id: string; name: string | null; reason: string; shared?: boolean }>
  summary: { sourceRecords: number; created: number; shared?: number; previouslySkippedX?: string[]; updated: number; unchanged: number; gone: number; venues?: number; entries?: number; excluded?: number; omittedColumns?: string[]; skippedFiles?: string[]; fieldOmissions?: string[] }
  rejected: Array<{ kind: string; sourceId: string; reason: string }>
  differences: { additions: string[]; shared?: string[]; replacements: string[]; unchanged: string[]; gone: string[]; conflicts: string[] }
}
export interface Job { id: string; state: string; checkpoint?: number; total?: number }
export interface Kept { kind: string; id: string; name: string | null; reason: 'edited' | 'in_use' }

/** Uploads the file in 64 KiB chunks and saves its dry run. Nothing is written to the register. */
export async function planFile<T extends Plan = Plan>(source: ImportSourceId, file: File): Promise<T> {
  if (file.size > 8_388_608) throw new ImportError('upload_too_large', { reason: 'Choose a file up to 8 MiB. Export a shorter date range if needed.' })
  const bytes = new Uint8Array(await file.arrayBuffer()), totalChunks = Math.max(1, Math.ceil(bytes.length / CHUNK))
  const name = file.name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120) || 'venue-list'
  const meta = { name, bundleSha256: await sha256(bytes), totalBytes: bytes.length, totalChunks }
  let uploadId: string | undefined
  for (let index = 0; index < totalChunks; index++) {
    const chunk = bytes.subarray(index * CHUNK, (index + 1) * CHUNK)
    const answer = await post<{ uploadId: string }>('uploads', source, { ...(uploadId ? { uploadId } : {}), ...meta, index, chunkSha256: await sha256(chunk), base64: base64(chunk) })
    uploadId = answer.uploadId
  }
  return post<T>('plan', source, { uploadId })
}

/** Applies the reviewed plan in bounded batches until the import completes. */
export async function applyPlan(source: ImportSourceId, plan: Pick<Plan, 'planId' | 'fingerprint'>): Promise<Job> {
  for (let round = 0; round < 200; round++) {
    const { job } = await post<{ job: Job }>('apply', source, { planId: plan.planId, reviewedFingerprint: plan.fingerprint })
    if (job.state === 'completed') return job
    if (!['queued', 'applying', 'running', 'pending'].includes(job.state)) throw new ImportError(`import_${job.state}`)
  }
  throw new ImportError('import_incomplete')
}

export const undoPlan = (source: ImportSourceId, planId: string) => post<{ job: Job; kept: Kept[] }>('undo', source, { planId })
/** Where a finished import's pictures and draft checks stand; each call does the next few. */
export interface Settling { pictures?: { attached: number; waiting: number; failed: Array<{ item_id: string; url: string | null; reason: string }> }; checks_waiting?: number }
export const settlePlan = (source: ImportSourceId, planId: string) => post<Settling>('status', source, { planId })
export const reconcilePlan = (source: ImportSourceId, planId: string) =>
  post<{ ok: boolean; counts: { nativeTargets: number; shared?: number }; sourceIds: Array<{ status: string }> }>('reconcile', source, { planId })
export const reconcileImport = (source: ImportSourceId, planId: string) =>
  post<{ ok: boolean; counts: { present: number; explained: number; shared?: number } }>('reconcile', source, { planId })
/** The source's applied import (the newest one, the head) and any reviewed plan still waiting. */
interface PlanStatus { planId: string; fingerprint: string; job: Job | null }
export const importStatus = (source: ImportSourceId) => post<{ head: PlanStatus | null; pending: PlanStatus | null }>('status', source, {})
/** Only cancel the waiting review the owner saw. An approved import has its own Undo. */
export async function cancelReview(source: ImportSourceId, planId: string) {
  const { pending } = await importStatus(source)
  if (pending?.planId !== planId || pending.job) throw new Error('This review changed. Reload to check the import.')
  await undoPlan(source, planId)
}
