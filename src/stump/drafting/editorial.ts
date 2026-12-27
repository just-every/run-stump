// Formal returns belong to draft revisions. Local notes and choices belong
// only to standalone posts. Keep the original import and the plan intact.
import { refuse } from '../actions/refusals.ts'
import { localPost, parse, type Row } from './records.ts'

interface Alternate { id: string; label: string; title?: string; text: string; added_in?: number }
interface Comment { id: string; revision: number; text: string; at: string; by: string; supersedes?: string }
export interface ChangeRequest { id: string; revision: number; reason: string | null; at: string }
interface Edit {
  revision: number
  added_alternate?: string
  choice?: { id: string; revision: number }
  talking_points?: string
  restored_from?: number
}
export interface DraftEdits {
  alternates: Alternate[]
  edits: Edit[]
  comments: Comment[]
  return_reasons?: Record<string, string>
}
export interface EditorialInput {
  revision: number
  add_alternate?: { label: string; text: string }
  choose_alternate?: string
  talking_points?: string
  comment?: string
  supersedes?: string
}

export const editorialFields = {
  type: 'object', required: ['revision'], additionalProperties: false,
  description: 'On a saved post without an account, give its current revision and one change. A comment stays on this revision. The other changes save a new revision.',
  properties: {
    revision: { type: 'integer', minimum: 1 },
    add_alternate: { type: 'object', required: ['label', 'text'], additionalProperties: false, properties: {
      label: { type: 'string', minLength: 1, maxLength: 100 }, text: { type: 'string', minLength: 1, maxLength: 25_000 },
    } },
    choose_alternate: { type: 'string', minLength: 1, maxLength: 100, description: 'An alternate ID from this draft’s editorial.alternates.' },
    talking_points: { type: 'string', maxLength: 4000, description: 'Replace the talking points. An empty string clears them.' },
    comment: { type: 'string', minLength: 1, maxLength: 2000 },
    supersedes: { type: 'string', minLength: 1, maxLength: 64, description: 'With a comment, the ID of a previous comment it replaces on this draft.' },
  },
}

// Older imports have {label, title, text} in their original order, without
// IDs. Keep their item and slot together even when labels or words repeat.
export function draftEdits(row: Row): DraftEdits | undefined {
  if (!localPost(row)) return
  const options = parse<{ alternates?: Partial<Alternate>[]; draft_edits?: DraftEdits }>(row.options, {})
  // A hold or discard keeps the saved history without reopening the draft.
  if (row.state !== 'draft') return row.state === 'cancelled' || row.state === 'held' ? options?.draft_edits : undefined
  if (options?.draft_edits) return options.draft_edits
  const alternates: Alternate[] = []
  if (Array.isArray(options?.alternates)) options.alternates.forEach((entry, index) => {
    if (typeof entry?.text !== 'string' || !entry.text.trim()) return
    alternates.push({ id: `${row.id}:${index + 1}`, label: typeof entry.label === 'string' && entry.label.trim() || `Option ${index + 1}`,
      ...(typeof entry.title === 'string' && entry.title ? { title: entry.title } : {}), text: entry.text })
  })
  return { alternates, edits: [], comments: [] }
}

// Item history keeps every return. The review row keeps just the last
// reason until resubmission, including on drafts saved by an older reader.
const returnedRevision = `CAST(substr(h.reason,length('returned revision ')+1) AS INTEGER)`
const returnedDraft = `h.from_state='draft' AND h.to_state='draft' AND ${returnedRevision}>0
  AND h.reason='returned revision '||${returnedRevision}||' for changes'`
export const RETURN_COUNT = `(SELECT COUNT(*) FROM stump_item_history h WHERE h.item_id=i.id AND ${returnedDraft}) AS return_count`

// A change of state can leave the revision unchanged. Find the last return
// first, then check it happened in draft, so a ready post's comment cannot
// be attributed to an older draft return with that same revision number.
const liveReturn = `SELECT id,comment FROM (
  SELECT h.id,h.from_state,h.to_state,r.comment FROM stump_item_signoff r JOIN stump_item_history h
    ON h.item_id=r.item_id AND h.reason='returned revision '||r.revision||' for changes'
  WHERE r.item_id=? AND r.comment IS NOT NULL ORDER BY h.rowid DESC LIMIT 1
) WHERE from_state='draft' AND to_state='draft'`

export function draftHistory(db: D1Database, id: string, returnsOnly = false) {
  const fields = returnsOnly ? returnedRevision : `h.rowid AS sequence,h.from_state,h.to_state,h.person_id,h.agent_id,h.reason,
    CASE WHEN ${returnedDraft} THEN ${returnedRevision} END`
  return db.prepare(`SELECT h.id,h.at,r.comment,${fields} AS returned_revision
    FROM stump_item_history h LEFT JOIN (${liveReturn}) r ON r.id=h.id
    WHERE h.item_id=?${returnsOnly ? ` AND ${returnedDraft} ORDER BY h.rowid` : ' ORDER BY h.at,h.id'}`).bind(id, id)
}

// Bind the reason to the return event, even if revisions share text or a
// timestamp. An older return with no surviving reason stays explicit.
export function changeRequests(row: Row, history: Row[]): ChangeRequest[] {
  const reasons = parse<{ draft_edits?: DraftEdits }>(row.options, {})?.draft_edits?.return_reasons
  const requests: ChangeRequest[] = []
  for (const event of history) {
    if (!event.returned_revision) continue
    const id = String(event.id)
    requests.push({ id, revision: Number(event.returned_revision), at: new Date(Number(event.at)).toISOString(),
      reason: reasons?.[id] ?? (event.comment as string | null) })
  }
  return requests
}

// A linked draft saves the reason in the return batch itself. At submission,
// also keep a surviving comment from an older writer before replacing it.
// Only append if the preceding history insert succeeded, never replacing
// existing reasons, inline notes or other options.
type ReturnReason = { id: string; comment: string }
export async function keepReturnReason(db: D1Database, row: Row, event?: ReturnReason) {
  if (row.state !== 'draft') return []
  const notes = row.account_id ? { alternates: [], edits: [], comments: [] } : draftEdits(row)
  if (!notes) return []
  const returned = event ?? await db.prepare(liveReturn).bind(row.id).first<ReturnReason>()
  if (!returned) return []
  return [db.prepare(`UPDATE stump_items SET options=json_insert(options,
    '$.draft_edits',json(?),'$.draft_edits.return_reasons',json('{}'),?,?)
    WHERE id=? AND changes()=1`).bind(JSON.stringify(notes), `$.draft_edits.return_reasons."${returned.id}"`, returned.comment, row.id)]
}

/** Only a recorded decision can attribute words to an alternate. An ordinary
 * text save has no such entry, even if it exactly reproduces a past choice. */
export function atRevision(notes: DraftEdits, revision: number, requests: ChangeRequest[] = []) {
  const edit = notes.edits.find(entry => entry.revision === revision)
  const points = notes.edits.findLast(entry => entry.revision <= revision && entry.talking_points !== undefined)
  return { ...edit, revision, talking_points: points?.talking_points ?? '', points_revision: points?.revision ?? null,
    change_requests: requests.filter(request => request.revision === revision) }
}

export function editorialView(notes: DraftEdits, revision: number, active: boolean, requests: ChangeRequest[]) {
  const replacements = new Map(notes.comments.filter(comment => comment.supersedes).map(comment => [comment.supersedes, comment.id]))
  return {
    alternates: notes.alternates,
    current: atRevision(notes, revision, requests),
    change_requests: requests,
    comments: notes.comments.map(comment => ({ ...comment, superseded_by: replacements.get(comment.id) ?? null,
      status: replacements.has(comment.id) ? 'superseded' : active && comment.revision === revision ? 'current' : 'earlier' })),
  }
}
export type EditorialView = ReturnType<typeof editorialView>

const invalid = (reason: string) => refuse('invalid_arguments', { field: 'editorial', reason })

export function editDraft(row: Row, input: EditorialInput, by: string, now: number) {
  const notes = draftEdits(row)
  if (row.state !== 'draft' || !notes) refuse('not_editable', { item_id: row.id, state: row.state })
  if (input.revision !== row.revision) refuse('revision_conflict', { current_revision: row.revision })
  const { add_alternate, choose_alternate, talking_points, comment, supersedes } = input
  if ([add_alternate, choose_alternate, talking_points, comment].filter(value => value !== undefined).length !== 1 || (supersedes && !comment))
    return invalid('Make one change at a time. Only a comment can replace earlier feedback.')
  if (comment !== undefined) {
    if (!comment.trim()) return invalid('Write a comment.')
    if (supersedes && (!notes.comments.some(entry => entry.id === supersedes) || notes.comments.some(entry => entry.supersedes === supersedes)))
      return invalid('Choose a comment on this draft that has not already been replaced.')
    notes.comments.push({ id: crypto.randomUUID(), revision: input.revision, by, at: new Date(now).toISOString(), text: comment.trim(),
      ...(supersedes ? { supersedes } : {}) })
    return { notes, commentOnly: true as const }
  }

  const revision = input.revision + 1
  const choice = atRevision(notes, input.revision).choice
  const edit: Edit = { revision, ...(choice ? { choice } : {}) }
  let text = String(row.text)
  if (add_alternate) {
    if (!add_alternate.label.trim() || !add_alternate.text.trim()) return invalid('Give the alternate a label and its full text.')
    const id = crypto.randomUUID()
    notes.alternates.push({ id, label: add_alternate.label.trim(), text: add_alternate.text, added_in: revision })
    edit.added_alternate = id
  } else if (choose_alternate !== undefined) {
    const alternate = notes.alternates.find(entry => entry.id === choose_alternate)
    if (!alternate) return invalid('Choose an alternate from this draft.')
    if (alternate.text.length > 25_000) return invalid('Save a shorter alternate before choosing it.')
    edit.choice = { id: alternate.id, revision }
    text = alternate.text
  } else edit.talking_points = talking_points?.trim()
  notes.edits.push(edit)
  return { notes, commentOnly: false as const, text }
}

/** Restore the earlier words and their source, retaining the current facts.
 * Comments stay where they were written, including on identical text. */
export function restoredEdits(row: Row, from: number) {
  const notes = draftEdits(row)
  if (row.state !== 'draft' || !notes) return undefined
  const choice = atRevision(notes, from).choice
  notes.edits.push({ revision: Number(row.revision) + 1, restored_from: from, ...(choice ? { choice } : {}) })
  return notes
}
