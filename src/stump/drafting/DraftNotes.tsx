import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ChangeRequest, EditorialInput, EditorialView } from './editorial.ts'
import type { Revision } from './RevisionHistory.tsx'

const copy = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const
const field = { border: '1px solid var(--stump-field-border)', padding: '8px 12px', resize: 'vertical', maxHeight: '45vh' } as const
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

export function ReturnHistory({ requests, revision, compare }: { requests: ChangeRequest[]; revision: number; compare(revision: number): void }) {
  if (!requests.length) return null
  const earlier = requests.every(request => request.revision < revision)
  return <details className="st-variant-review">
    <summary className="st-quiet-link">{earlier ? 'Earlier change requests' : 'Change requests'} · {requests.length}</summary>
    <p className="st-note">Each request applies only to the revision the reviewer read. Revision {revision} has its own review status.</p>
    <ol className="st-list">{requests.map(request => <li key={request.id} style={{ marginBlock: 12 }}>
      <ReviewReturn request={request} />
      {request.revision < revision ? <button type="button" className="st-button quiet" style={{ whiteSpace: 'normal' }} onClick={() => compare(request.revision)}>Compare returned revision {request.revision}</button> : null}
    </li>)}</ol>
  </details>
}

export interface NoteForm {
  kind: 'alternate' | 'points' | 'comment'
  replacing?: { id: string; number: number }
}
interface Draft { item_id: string; revision: number; text: string; editorial?: EditorialView }
export interface OpenNote extends NoteForm {
  base: Draft
  failure?: { message: string; uncertain?: boolean }
}

// The editor belongs to the open item, outside the revision-keyed history. A refresh
// can change the comparison, but only the writer can change the note's target.
export function NoteEditor({ note, draft, editable, saving, readError, refresh, onChange, onSave }: {
  note: OpenNote; draft: Draft; editable: boolean; saving: boolean; readError: string | null
  refresh(): Promise<void>; onChange(note: OpenNote | null): void; onSave(input: EditorialInput): void
}) {
  const { kind, base, replacing, failure } = note
  const [text, setText] = useState(kind === 'points' ? base.editorial?.current.talking_points ?? '' : '')
  const [label, setLabel] = useState('')
  const [checking, setChecking] = useState(false)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (failure && !saving && document.activeElement === document.body) fieldRef.current?.focus()
  }, [failure, saving])
  const available = editable && !!draft.editorial && base.item_id === draft.item_id
  const changed = base.revision !== draft.revision || base.text !== draft.text
  const replaced = !!replacing && !draft.editorial?.comments.some(entry => entry.id === replacing.id && !entry.superseded_by)
  const review = changed || replaced || !!failure?.uncertain
  const blocked = saving || checking || !available || !!readError
  const title = kind === 'alternate' ? 'Alternate text' : kind === 'points' ? 'Talking points for editors only'
    : replacing ? `Replace comment ${replacing.number} with feedback on revision ${base.revision}` : `Comment on revision ${base.revision}`
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (blocked || review) return
    const change = kind === 'alternate' ? { add_alternate: { label, text } } : kind === 'points' ? { talking_points: text }
      : { comment: text, ...(replacing ? { supersedes: replacing.id } : {}) }
    onSave({ revision: base.revision, ...change })
  }
  return <form className="st-variant-review" onSubmit={save}>
    <p className="st-meta" role="status" id="note-status">{saving ? 'Saving note…' : checking ? 'Checking the saved draft…'
      : `${failure?.uncertain ? 'Unconfirmed' : 'Unsaved'} note for revision ${base.revision}. Save or cancel before editing the post, product or pictures.`}</p>
    {kind === 'alternate' ? <label className="st-field">Option label
      <input autoFocus required maxLength={100} name="label" readOnly={saving} value={label} onChange={event => setLabel(event.target.value)} /></label> : null}
    <label className="st-field">{title}
      <textarea className="st-textarea" ref={fieldRef} autoFocus={kind !== 'alternate'} aria-describedby="note-status" style={field} rows={3} required={kind !== 'points'} name="text"
        maxLength={kind === 'alternate' ? 25_000 : kind === 'comment' ? 2000 : 4000} readOnly={saving} value={text} onChange={event => setText(event.target.value)} /></label>
    {kind === 'points' ? <p className="st-meta">Save an empty field to clear the points. Earlier revisions keep theirs.</p> : null}
    {readError || !available || review || failure ? <div role="alert" className="st-error">
      {readError ? 'Could not refresh the draft. Check the latest revision before saving.' : !available
        ? 'This draft no longer takes notes. Copy your work before cancelling.' : <>
          {failure?.uncertain || !changed && !replaced ? failure?.message : null}
          {changed ? <div>{base.text === draft.text
            ? `The words are the same, but the draft changed. Review revision ${draft.revision} before using this note.`
            : `The draft changed. Compare the words before using this note on revision ${draft.revision}.`}</div> : null}
          {replaced ? <div>Comment {replacing.number} has already been replaced. You can keep your words as a separate comment.</div> : null}
        </>}
    </div> : null}
    {changed && available ? [base, draft].map(item => <div key={item === draft ? 'current' : 'original'}>
      <strong className="st-meta">Revision {item.revision}{item === draft ? ' (current)' : ''}</strong>
      <div className="st-saved-copy">{item.text}</div>
      {kind === 'points' ? <div style={copy}>Talking points · {item.editorial?.current.talking_points || 'None saved'}</div> : null}
    </div>) : null}
    <div className="st-actions">
      <button type="submit" className="st-button" disabled={blocked || review}>{kind === 'comment' ? 'Save comment' : `Save as revision ${base.revision + 1}`}</button>
      <button className="st-button quiet" type="button" disabled={saving} onClick={() => onChange(null)}>Cancel</button>
      {review && available ? <button className="st-button outline" type="button" style={{ whiteSpace: 'normal' }} disabled={blocked} onClick={() => {
        onChange({ kind, base: draft, replacing: replaced ? undefined : replacing })
        fieldRef.current?.focus()
      }}>{replaced ? `Use as a new comment on revision ${draft.revision}` : changed ? `Continue on revision ${draft.revision}` : 'I checked the saved notes'}</button> : null}
      <button className="st-button outline" type="button" disabled={saving || checking} onClick={async () => {
        setChecking(true)
        await refresh()
        setChecking(false)
      }}>Check latest revision</button>
    </div>
  </form>
}

interface NotesProps {
  notes: EditorialView
  revisions: Revision[]
  disabled: boolean
  onEdit?: (input: EditorialInput) => void
  onStart(form: NoteForm): void
  compare(revision: number): void
}

export function DraftNotes({ notes, revisions, disabled, onEdit, onStart, compare }: NotesProps) {
  const { alternates, comments, current } = notes, { revision, talking_points } = current
  const here = comments.filter(entry => entry.status === 'current')
  const past = comments.filter(entry => entry.status !== 'current')
  const earlier = past.filter(entry => entry.status === 'earlier').length
  const returns = notes.change_requests.filter(request => request.revision < revision)
  function editor(kind: NoteForm['kind'], button: string) {
    if (!onEdit) return null
    return <button className="st-button outline" type="button" disabled={disabled} onClick={() => onStart({ kind })}>{button}</button>
  }
  function comment(entry: Comment) {
    return <li key={entry.id} style={{ marginBlock: 12 }}>
      <CommentLabel entry={entry} comments={comments} />
      <div style={copy}>{entry.text}</div>
      <div className="st-actions" style={{ marginTop: 4 }}>
        {entry.revision < revision ? <button type="button" className="st-button quiet" onClick={() => compare(entry.revision)}>Compare revision {entry.revision}</button> : null}
        {onEdit && !entry.superseded_by ? <button type="button" className="st-button quiet" disabled={disabled}
          onClick={() => onStart({ kind: 'comment', replacing: { id: entry.id, number: number(comments, entry.id) } })}>Replace comment {number(comments, entry.id)}</button> : null}
      </div>
    </li>
  }

  return <div className="st-variant-review">
    <RevisionLabel entry={revisions.at(-1)!} notes={notes} revisions={revisions} />
    {current.points_revision ? <TalkingPoints context={current} revisions={revisions} /> : null}
    {editor('points', talking_points ? 'Edit talking points' : 'Add talking points')}
    <details className="st-variant-review">
      <summary className="st-quiet-link">Alternates · {alternates.length}</summary>
      <p className="st-note">Adding an option keeps the draft text. Choosing one saves its exact words as the next draft revision.</p>
      <ul className="st-list">{alternates.map((option, index) => <li key={option.id} style={{ marginBlock: 16 }}>
        <div className="st-name">{optionName(notes, option.id)}</div>
        <div style={copy}>{option.text}</div>
        {revisions.filter(r => r.choice?.id === option.id && r.choice.revision === r.revision).map(r =>
          <div className="st-meta" key={r.revision}>Chosen in revision {r.revision} · {savedAt(r.at)}</div>)}
        {onEdit ? <button className="st-button outline" type="button" disabled={disabled}
          onClick={() => void onEdit({ revision, choose_alternate: option.id })}>Choose option {index + 1}</button> : null}
      </li>)}</ul>
      {editor('alternate', 'Add alternate')}
    </details>
    <ReturnHistory requests={returns} revision={revision} compare={compare} />
    <div className="st-variant-review">
      <div className="st-name">Comments on revision {revision} · {here.length}</div>
      <ul className="st-list">{here.map(comment)}</ul>
      {past.length ? <details>
        <summary className="st-quiet-link">Comment history · {earlier} earlier · {past.length - earlier} superseded</summary>
        <ul className="st-list">{past.map(comment)}</ul>
      </details> : null}
      {editor('comment', 'Add comment')}
    </div>
    {disabled ? <p className="st-meta">Finish the current edit before changing other notes or restoring words.</p> : null}
  </div>
}
