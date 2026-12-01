import { learnFromMarks, type Mark, type SourceKind } from '../lib/discovery/index.ts'

interface FeedbackRow {
  id: string; person_id: string; useful: number
  source: SourceKind; url: string; author: string | null; kind: string | null; source_ref: string | null; links: string | null
}

/** One current mark per teammate and finding. A retry sets the same value. */
export function markFinding(db: D1Database, findingId: string, personId: string, useful: boolean) {
  return db.prepare(`INSERT INTO stump_finding_feedback(finding_id,person_id,useful)
    SELECT id,?,? FROM stump_findings WHERE id=? AND state<>'dismissed'
    ON CONFLICT(finding_id,person_id) DO UPDATE SET useful=excluded.useful
    RETURNING finding_id`).bind(personId, Number(useful), findingId).first<{ finding_id: string }>()
}

/** Each installation has its own D1. The ranking learns across its watches and exposes only the caller's own marks. */
export async function readFeedback(db: D1Database, watchId: string, personId: string, useFeedback: boolean) {
  const rows = (await db.prepare(`SELECT f.id,m.person_id,m.useful,f.source,f.url,f.author,
      json_extract(f.raw,'$.kind') AS kind,json_extract(f.raw,'$.source_ref') AS source_ref,json_extract(f.raw,'$.links') AS links
    FROM stump_finding_feedback m JOIN stump_findings f ON f.id=m.finding_id
    WHERE ? OR (f.watch_id=? AND m.person_id=?)`).bind(Number(useFeedback), watchId, personId).all<FeedbackRow>()).results
  const own = new Map<string, boolean>()
  const marks: Mark[] = []
  for (const row of rows) {
    const useful = row.useful === 1
    if (row.person_id === personId) own.set(row.id, useful)
    if (useFeedback) marks.push({ useful, finding: {
      source: row.source, url: row.url, author: row.author ?? '', links: row.links ? JSON.parse(row.links) as string[] : [],
      ...(row.kind ? { kind: row.kind } : {}), ...(row.source_ref ? { source_ref: row.source_ref } : {}),
    } })
  }
  return { own, model: marks.length ? learnFromMarks(marks) : undefined }
}
