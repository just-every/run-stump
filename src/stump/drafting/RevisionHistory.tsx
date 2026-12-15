import { useState, type ReactNode } from 'react'
import { runAction } from '../ui/api.ts'
import { SelectField, useLoaded } from '../ui/kit.tsx'
import type { Change } from './diff.ts'

interface HistoryProps {
  itemId: string
  revisions: number[]
  disabled: boolean
  onRestore?: (revision: number) => void
}

export function RevisionHistory({ itemId, revisions, disabled, onRestore }: HistoryProps) {
  const [open, setOpen] = useState(false)
  const current = revisions.at(-1)!
  const [from, setFrom] = useState(revisions.at(-2)!)
  const [to, setTo] = useState(current)
  return <div className="st-variant-review">
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="st-quiet-link">Revision history · {current}</summary>
      {open ? <>
        <div className="st-form st-revision-pickers">
          <SelectField label="Earlier revision" value={from} onChange={event => {
            const earlier = Number(event.target.value)
            setFrom(earlier)
            if (earlier >= to) setTo(current)
          }}>
            {revisions.slice(0, -1).map(n => <option key={n} value={n}>{n}</option>)}
          </SelectField>
          <SelectField label="Later revision" value={to} onChange={event => setTo(Number(event.target.value))}>
            {revisions.filter(n => n > from).map(n => <option key={n} value={n}>{n === current ? `${n} (current)` : n}</option>)}
          </SelectField>
        </div>
        <Comparison key={`${from}-${to}`} itemId={itemId} from={from} to={to}>
          {onRestore ? <div className="st-actions">
            <button className="st-button outline" type="button" disabled={disabled} onClick={() => onRestore(from)}>Restore revision {from}</button>
            <span className="st-meta">Saves its text as revision {current + 1}.</span>
          </div> : null}
        </Comparison>
      </> : null}
    </details>
  </div>
}

// Mount a fresh comparison for each pair so a late response cannot label the wrong text or restore target.
function Comparison({ itemId, from, to, children }: { itemId: string; from: number; to: number; children: ReactNode }) {
  const { data, error } = useLoaded(() => runAction<{ changes: Change[] }>('stump.drafts.revise', { action: 'diff', item_id: itemId, from, to }))
  if (error) return <p className="st-error" role="alert">{error}</p>
  if (!data) return <p className="st-meta" role="status">Comparing revisions…</p>
  return <div aria-live="polite">
    <div className="st-revision-texts">
      <div role="group" aria-label={`Revision ${from}`}>{data.changes.map(({ op, text }, i) =>
        op === 'delete' ? <del key={i}>{text}</del> : op === 'equal' ? text : null)}</div>
      <div role="group" aria-label={`Revision ${to}`}>{data.changes.map(({ op, text }, i) =>
        op === 'insert' ? <ins key={i}>{text}</ins> : op === 'equal' ? text : null)}</div>
    </div>
    {data.changes.every(change => change.op === 'equal') ? <p className="st-meta">The text is identical.</p> : null}
    {children}
  </div>
}
