import { useRef, useState, type FormEvent } from 'react'
import type { ChangeRequest, EditorialInput, EditorialView } from './editorial.ts'
import type { Revision } from './RevisionHistory.tsx'

const copy = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const
const field = { border: '1px solid var(--stump-field-border)', padding: '8px 12px', resize: 'vertical' } as const
const savedAt = (at: string) => <time dateTime={at}>{at.slice(0, 10)} {at.slice(11, 19)} UTC</time>

export function optionName(notes: EditorialView, id: string) {
  const index = notes.alternates.findIndex(option => option.id === id), option = notes.alternates[index]
  return option ? [`Option ${index + 1}`, option.label, option.title].filter(Boolean).join(' · ') : 'Earlier alternate'
}

export function RevisionLabel({ entry, notes, revisions }: { entry: Revision; notes?: EditorialView; revisions: Revision[] }) {
  const chosen = entry.choice && revisions.find(r => r.revision === entry.choice?.revision)
  return <div className="st-meta" style={{ marginBottom: 8 }}>
    <strong>Revision {entry.revision}</strong> · {savedAt(entry.at)}
    {entry.restored_from ? <div>Restored from revision {entry.restored_from}.</div> : null}
    {entry.talking_points !== undefined ? <div>Talking points {entry.talking_points ? 'changed' : 'cleared'}.</div> : null}
    {notes && entry.added_alternate ? <div>Added {optionName(notes, entry.added_alternate)}.</div> : null}
    {notes?.alternates.length ? <div>{entry.choice
      ? <>{optionName(notes, entry.choice.id)} · chosen in revision {entry.choice.revision}
        {chosen && chosen.revision !== entry.revision ? <> · {savedAt(chosen.at)}</> : null}</>
      : 'No alternate recorded for these words.'}</div> : null}
  </div>
}

export function TalkingPoints({ context, revisions }: { context: EditorialView['current']; revisions: Revision[] }) {
  const saved = revisions.find(entry => entry.revision === context.points_revision)
  return <div style={copy}>
    <strong>Talking points</strong>{saved ? <span className="st-meta"> · revision {saved.revision} · {savedAt(saved.at)}</span> : null}
    <br />{context.talking_points || (saved ? 'Cleared' : 'None saved')}
  </div>
}

type Comment = EditorialView['comments'][number]
const number = (comments: Comment[], id: string) => comments.findIndex(entry => entry.id === id) + 1

export function CommentLabel({ entry, comments }: { entry: Comment; comments: Comment[] }) {
  return <div className="st-meta">Comment {number(comments, entry.id)} · Revision {entry.revision} · {savedAt(entry.at)}
    {entry.status === 'earlier' ? ' · Earlier' : null}
    {entry.superseded_by ? ` · Superseded by comment ${number(comments, entry.superseded_by)}` : null}
    {entry.supersedes ? ` · Replaces comment ${number(comments, entry.supersedes)}` : null}</div>
}

export function ReviewReturn({ request }: { request: ChangeRequest }) {
  return <div style={copy} role="group" aria-label={`Formal change request for revision ${request.revision}`}>
    <div className="st-meta"><strong>Changes requested</strong> · Revision {request.revision} · {savedAt(request.at)}</div>
    {request.reason ?? 'The reason for this earlier return is no longer available.'}
  </div>
}

interface NotesProps {
  notes: EditorialView
  revisions: Revision[]
  disabled: boolean
  onEdit?: (input: EditorialInput) => Promise<boolean>
  onEditing(active: boolean): void
  compare(revision: number): void
}

type Form = 'alternate' | 'points' | 'comment'
export function DraftNotes({ notes, revisions, disabled, onEdit, onEditing, compare }: NotesProps) {
  const { alternates, comments, current } = notes, { revision, talking_points } = current
  const [form, setForm] = useState<Form | null>(null)
  const [replacing, setReplacing] = useState<string>()
  const editorForm = useRef<HTMLFormElement>(null)
  const here = comments.filter(entry => entry.status === 'current')
  const past = comments.filter(entry => entry.status !== 'current')
  const earlier = past.filter(entry => entry.status === 'earlier').length
  const returns = notes.change_requests.filter(request => request.revision < revision)
  function open(next: Form | null, id?: string) {
    setForm(next)
    setReplacing(id)
    onEditing(!!next)
    if (next) requestAnimationFrame(() => editorForm.current?.querySelector<HTMLElement>('input, textarea')?.focus())
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = String(data.get('text'))
    const change = form === 'alternate' ? { add_alternate: { label: String(data.get('label')), text } }
      : form === 'points' ? { talking_points: text } : { comment: text, ...(replacing ? { supersedes: replacing } : {}) }
    if (await onEdit?.({ revision, ...change })) open(null)
  }
  function editor(kind: Form, button: string, label: string) {
    if (!onEdit) return null
    if (form !== kind) return <button className="st-button outline" type="button" disabled={disabled || !!form} onClick={() => open(kind)}>{button}</button>
    return <form ref={editorForm} onSubmit={save}>
      {kind === 'alternate' ? <label className="st-field">Option label<input required maxLength={100} name="label" /></label> : null}
      <label className="st-field">{replacing ? `Replace comment ${number(comments, replacing)} with feedback on revision ${revision}` : label}
        <textarea style={field} rows={3} required={kind !== 'points'} name="text" maxLength={kind === 'alternate' ? 25_000 : kind === 'comment' ? 2000 : 4000}
          defaultValue={kind === 'points' ? talking_points : ''} /></label>
      {kind === 'points' ? <p className="st-meta">Save an empty field to clear the points. Earlier revisions keep theirs.</p> : null}
      <div className="st-actions">
        <button className="st-button" disabled={disabled}>{kind === 'comment' ? 'Save comment' : `Save as revision ${revision + 1}`}</button>
        <button className="st-button quiet" type="button" disabled={disabled} onClick={() => open(null)}>Cancel</button>
      </div>
    </form>
  }
  function comment(entry: Comment) {
    return <li key={entry.id} style={{ marginBlock: 12 }}>
      <CommentLabel entry={entry} comments={comments} />
      <div style={copy}>{entry.text}</div>
      <div className="st-actions" style={{ marginTop: 4 }}>
        {entry.revision < revision ? <button type="button" className="st-button quiet" onClick={() => compare(entry.revision)}>Compare revision {entry.revision}</button> : null}
        {onEdit && !entry.superseded_by ? <button type="button" className="st-button quiet" disabled={disabled || !!form}
          onClick={() => open('comment', entry.id)}>Replace comment {number(comments, entry.id)}</button> : null}
      </div>
    </li>
  }

  const alternateEditor = editor('alternate', 'Add alternate', 'Alternate text')
  return <div className="st-variant-review">
    <RevisionLabel entry={revisions.at(-1)!} notes={notes} revisions={revisions} />
    {current.points_revision ? <TalkingPoints context={current} revisions={revisions} /> : null}
    {editor('points', talking_points ? 'Edit talking points' : 'Add talking points', 'Talking points for editors only')}
    <details className="st-variant-review">
      <summary className="st-quiet-link">Alternates · {alternates.length}</summary>
      <p className="st-note">Adding an option keeps the draft text. Choosing one saves its exact words as the next draft revision.</p>
      <ul className="st-list">{alternates.map((option, index) => <li key={option.id} style={{ marginBlock: 16 }}>
        <div className="st-name">{optionName(notes, option.id)}</div>
        <div style={copy}>{option.text}</div>
        {revisions.filter(r => r.choice?.id === option.id && r.choice.revision === r.revision).map(r =>
          <div className="st-meta" key={r.revision}>Chosen in revision {r.revision} · {savedAt(r.at)}</div>)}
        {onEdit ? <button className="st-button outline" type="button" disabled={disabled || !!form}
          onClick={() => void onEdit({ revision, choose_alternate: option.id })}>Choose option {index + 1}</button> : null}
      </li>)}</ul>
      {form !== 'alternate' ? alternateEditor : null}
    </details>
    {form === 'alternate' ? alternateEditor : null}
    {returns.length ? <details className="st-variant-review">
      <summary className="st-quiet-link">Earlier change requests · {returns.length}</summary>
      <p className="st-note">Each request applies only to the revision the reviewer read. Revision {revision} has its own review status.</p>
      <ol className="st-list">{returns.map(request => <li key={request.id} style={{ marginBlock: 12 }}>
        <ReviewReturn request={request} />
        <button type="button" className="st-button quiet" style={{ whiteSpace: 'normal' }} onClick={() => compare(request.revision)}>Compare returned revision {request.revision}</button>
      </li>)}</ol>
    </details> : null}
    <div className="st-variant-review">
      <div className="st-name">Comments on revision {revision} · {here.length}</div>
      <ul className="st-list">{here.map(comment)}</ul>
      {past.length ? <details>
        <summary className="st-quiet-link">Comment history · {earlier} earlier · {past.length - earlier} superseded</summary>
        <ul className="st-list">{past.map(comment)}</ul>
      </details> : null}
      {editor('comment', 'Add comment', `Comment on revision ${revision}`)}
    </div>
    {disabled ? <p className="st-meta">Finish saving the draft before changing its notes or restoring words.</p> : null}
  </div>
}
