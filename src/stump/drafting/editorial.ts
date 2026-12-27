// Local notes on a standalone, unsent post. Keep the original import and the
// plan intact. A choice names an immutable option, never a match on the copy.
import { refuse } from '../actions/refusals.ts'
import { localPost, parse, type Row } from './records.ts'

interface Alternate { id: string; label: string; title?: string; text: string; added_in?: number }
interface Comment { id: string; revision: number; text: string; at: string; by: string; supersedes?: string }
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

/** Only a recorded decision can attribute words to an alternate. An ordinary
 * text save has no such entry, even if it exactly reproduces a past choice. */
export function atRevision(notes: DraftEdits, revision: number) {
  const edit = notes.edits.find(entry => entry.revision === revision)
  const points = notes.edits.findLast(entry => entry.revision <= revision && entry.talking_points !== undefined)
  return { ...edit, revision, talking_points: points?.talking_points ?? '', points_revision: points?.revision ?? null }
}

export function editorialView(notes: DraftEdits, revision: number, active: boolean) {
  const replacements = new Map(notes.comments.filter(comment => comment.supersedes).map(comment => [comment.supersedes, comment.id]))
  return {
    alternates: notes.alternates,
    current: atRevision(notes, revision),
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
