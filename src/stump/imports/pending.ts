// The full review of an import that waits for its yes: every record of the plan
// that it changes, with each field as Stump holds it now and as the file has it.
// Read from the stored plan, so it shows what applying it writes. Nothing here is
// stored and the plan stays as it is.
import { recordKey } from '../../modules/import-kit/src/door/record-writes.ts'
import type { DoorSnapshot } from '../../modules/import-kit/src/door/types.ts'
import { classify, targetKey, type JsonObject } from '../lib/imports/index.ts'
import { IMPORT_DOOR_KEY } from './door-key.ts'
import type { ImportSource } from './sources.ts'

export interface WaitingPlan { plan_id: string; source: string; file: string | null; created: number; updated: number }
/** One record a waiting plan changes. A post's figures are always in `results`. */
export interface PlannedChange { kind: string; id: string; name: string | null; fields: Array<{ field: string; before: unknown; after: unknown }> }

/** The plans of these sources that were reviewed and not started. */
export async function waitingPlans(db: D1Database, sources: string[]): Promise<WaitingPlan[]> {
  const { results } = await db.prepare(`SELECT p.id AS plan_id,p.namespace AS source,(SELECT u.name FROM ik_door_uploads u WHERE u.installation_id=p.installation_id
      AND u.namespace=p.namespace AND u.bundle_sha256=p.bundle_sha256 ORDER BY u.rowid DESC LIMIT 1) AS file,s.summary->>'$.planned.created' AS created,s.summary->>'$.planned.updated' AS updated
    FROM ik_door_namespaces n JOIN ik_door_plans p ON p.id=n.pending_id
    JOIN stump_import_summaries s ON s.namespace=p.namespace AND s.bundle_sha256=p.bundle_sha256 AND s.summary->>'$.planned.plan_id'=p.id
    WHERE p.installation_id=? AND p.complete=1 AND p.job_id IS NULL AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE operation_key='door:'||p.id)
      AND p.namespace IN (SELECT value FROM json_each(?)) ORDER BY p.namespace`).bind(IMPORT_DOOR_KEY, JSON.stringify(sources)).all<WaitingPlan>()
  return results
}

const SHOWN = 50
/** What pairs two reports of one X post is the import's own bookkeeping. */
const HIDDEN = ['x_peer', 'x_resolution']
const TIMES = ['posted_at', 'scheduled_at']

/** A record's value as a person compares it: Sprout keeps its figures as `metrics`, every other source as `results`. */
function comparable(value: unknown): JsonObject {
  const { metrics, from_earlier_report, ...rest } = value as JsonObject
  const out: JsonObject = metrics ? { ...rest, results: { values: metrics, ...(from_earlier_report ? { from_earlier_report } : {}) } } : { ...rest }
  for (const field of HIDDEN) delete out[field]
  for (const field of TIMES) if (typeof out[field] === 'number') out[field] = new Date(out[field]).toISOString()
  return out
}
const nameOf = ({ text, parts, name, handle }: JsonObject) => {
  const words = [text, Array.isArray(parts) ? parts[0] : null, name, handle].find(value => typeof value === 'string' && value.trim())
  return typeof words === 'string' ? words.slice(0, 80) : null
}

export async function plannedChanges(db: D1Database, { destination, targets }: Pick<ImportSource, 'destination' | 'targets'>, snapshot: DoorSnapshot, offset: number) {
  const replaced = snapshot.differences.replacements, wanted = new Set(replaced.slice(offset, offset + SHOWN))
  const effects = snapshot.plan.entries.filter(entry => wanted.has(recordKey(entry.source))).flatMap(entry => entry.effects)
  const items = await Promise.all(effects.map(async ({ targetKind, targetId, value }): Promise<PlannedChange> => {
    const held = await targets.read(db, destination, targetKind, targetId), after = comparable(value), key = targetKey(targetKind, targetId)
    const { fields } = classify({ targetKind, targetId, value: after }, { [key]: { current: held ? comparable(held.value) : {} } })
    return { kind: targetKind, id: typeof after.id === 'string' ? after.id : targetId, name: nameOf(after), fields: fields.map(({ field, current, incoming }) => ({ field, before: current, after: incoming })) }
  }))
  return { total: replaced.length, items, next_offset: offset + SHOWN < replaced.length ? offset + SHOWN : null }
}
