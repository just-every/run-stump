import { useRef, useState } from 'react'
import { SelectField, useLoaded } from '../ui/kit.tsx'
import type { Change } from './diff.ts'
import type { EditorialInput, EditorialView } from './editorial.ts'
import type { itemView } from './items.ts'
import { CommentLabel, DraftNotes, type NoteForm, optionName, ReturnHistory, RevisionLabel, ReviewReturn, TalkingPoints } from './DraftNotes.tsx'

export type Revision = Awaited<ReturnType<typeof itemView>>['revisions'][number]
type Side = EditorialView['current'] | Pick<EditorialView['current'], 'revision' | 'change_requests'>
interface ComparisonResult { changes: Change[]; before?: Side; after?: Side }
interface HistoryProps {
  revisions: Revision[]
  editorial?: EditorialView
  disabled: boolean
  onStart(form: NoteForm): void
  compare(from: number, to: number): Promise<ComparisonResult>
  onRestore?: (revision: number) => void
  onEdit(input: EditorialInput): void
}

export function RevisionHistory({ revisions, editorial, disabled, onStart, compare, onRestore, onEdit }: HistoryProps) {
  const history = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  const current = revisions.at(-1)!
  const [from, setFrom] = useState(revisions.at(-2) ?? current)
  const [to, setTo] = useState(current)
  function compareWithCurrent(revision: number) {
    setFrom(revisions.find(entry => entry.revision === revision)!)
    setTo(current)
    setOpen(true)
    requestAnimationFrame(() => history.current?.scrollIntoView({ block: 'nearest' }))
  }
  return <>
    {editorial ? <DraftNotes notes={editorial} revisions={revisions} disabled={disabled} onEdit={onRestore ? onEdit : undefined}
      onStart={onStart} compare={compareWithCurrent} />
      : current.change_requests ? <>
        <RevisionLabel entry={current} revisions={revisions} />
        <ReturnHistory requests={revisions.flatMap(entry => entry.change_requests ?? [])} revision={current.revision} compare={compareWithCurrent} />
      </> : null}
    {revisions.length > 1 ? <div className="st-variant-review">
      <details ref={history} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="st-quiet-link">Revision history · {current.revision}</summary>
        {open ? <>
          <div className="st-form st-revision-pickers">
            <SelectField label="Earlier revision" value={from.revision} onChange={event => {
              const earlier = revisions.find(entry => entry.revision === Number(event.target.value))!
              setFrom(earlier)
              if (earlier.revision >= to.revision) setTo(current)
            }}>
              {revisions.slice(0, -1).map(({ revision }) => <option key={revision} value={revision}>{revision}</option>)}
            </SelectField>
            <SelectField label="Later revision" value={to.revision} onChange={event => setTo(revisions.find(entry => entry.revision === Number(event.target.value))!)}>
              {revisions.filter(entry => entry.revision > from.revision).map(({ revision }) =>
                <option key={revision} value={revision}>{revision === current.revision ? `${revision} (current)` : revision}</option>)}
            </SelectField>
          </div>
          <Comparison key={`${from.revision}-${to.revision}`} from={from} to={to} revisions={revisions} editorial={editorial} compare={compare}
            current={current.revision} disabled={disabled} onRestore={onRestore} compareWithCurrent={compareWithCurrent} />
        </> : null}
      </details>
    </div> : null}
  </>
}

// Mount a fresh comparison for each pair so a late response cannot label the wrong text or restore target.
function Comparison({ from, to, current, disabled, revisions, editorial, compare, onRestore, compareWithCurrent }: Pick<HistoryProps, 'disabled' | 'revisions' | 'editorial' | 'compare' | 'onRestore'> & {
  from: Revision; to: Revision; current: number; compareWithCurrent(revision: number): void
}) {
  const { data, error } = useLoaded(() => compare(from.revision, to.revision))
  if (error) return <p className="st-error" role="alert">{error}</p>
  if (!data) return <p className="st-meta" role="status">Comparing revisions…</p>
  const same = data.changes.every(change => change.op === 'equal')
  const pair = [from, to]
  const contexts = [data.before, data.after]
  return <div aria-live="polite">
    <div className="st-revision-texts">
      {pair.map(entry => <RevisionLabel key={entry.revision} entry={entry} notes={editorial} revisions={revisions} />)}
      {pair.map((entry, side) => <div key={entry.revision} role="group" aria-label={`Revision ${entry.revision}`}>
        {data.changes.map(({ op, text }, i) => op === 'equal' ? text
          : !side && op === 'delete' ? <del key={i}>{text}</del> : side && op === 'insert' ? <ins key={i}>{text}</ins> : null)}
      </div>)}
      {contexts.some(context => context?.change_requests.length) ? pair.map((entry, side) => <div key={entry.revision}>
        {contexts[side]?.change_requests.map(request => <ReviewReturn key={request.id} request={request} />)}
      </div>) : null}
      {data.before && data.after && 'points_revision' in data.before && 'points_revision' in data.after && (data.before.points_revision || data.after.points_revision) ? [data.before, data.after].map(context =>
        <TalkingPoints key={context.revision} context={context} revisions={revisions} />) : null}
      {editorial?.comments.length ? pair.map(entry => <div key={entry.revision}>
        {editorial.comments.filter(c => c.revision === entry.revision).map(c =>
          <div key={c.id} role="group" aria-label={`Inline comment on revision ${c.revision}`} style={{ marginBottom: 8 }}>
            <CommentLabel entry={c} comments={editorial.comments} />{c.text}
          </div>)}
      </div>) : null}
    </div>
    {same ? <p className="st-meta">The words are identical. Each revision keeps its own history.</p> : null}
    {onRestore && to.revision !== current ? <button type="button" className="st-button outline" style={{ whiteSpace: 'normal' }} onClick={() => compareWithCurrent(from.revision)}>
      Compare revision {from.revision} with current before restoring
    </button> : onRestore ? <>
      <p className="st-meta">{same ? '' : `The words from revision ${from.revision} will replace the current text. `}
        {editorial ? <>{from.choice ? `The new revision will use ${optionName(editorial, from.choice.id)}. ` : 'The new revision will have no alternate selected. '}
          Current talking points and alternates stay. Change requests and comments stay on their original revisions.</>
          : from.change_requests?.length ? 'Change requests stay on their original revisions.' : null}</p>
      <button className="st-button outline" type="button" disabled={disabled} onClick={() => onRestore(from.revision)}>
        Restore revision {from.revision} as {current + 1}
      </button>
    </> : null}
  </div>
}
