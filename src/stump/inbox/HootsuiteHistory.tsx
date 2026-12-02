import { useState, type FormEvent } from 'react'
import { HOOTSUITE_HISTORY_KINDS, type HootsuiteFields, type HootsuiteHistoryKind } from '../lib/imports/hootsuite-inbox.ts'
import { runAction } from '../ui/api.ts'
import { useLoaded } from '../ui/kit.tsx'

interface History {
  total: number
  items: Array<{ id: string; fields: HootsuiteFields; notes: string[] }>
}
const labels: Record<HootsuiteHistoryKind, string> = { contact: 'Contacts', conversation: 'Conversations', message: 'Messages' }

export function HootsuiteHistory() {
  const [kind, setKind] = useState<HootsuiteHistoryKind>('conversation')
  const [id, setId] = useState('')
  const [offset, setOffset] = useState(0)
  const { data, error } = useLoaded(() => runAction<History>('stump.inbox.read', {
    action: 'hootsuite_history', kind, offset, ...(id ? { source_id: id } : {}),
  }), JSON.stringify([kind, id, offset]))

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = String(new FormData(event.currentTarget).get('source_id') ?? '').trim()
    setId(id)
    setOffset(0)
  }

  return <section className="st-card st-spaced" aria-labelledby="hootsuite-history">
    <h2 id="hootsuite-history">Hootsuite history</h2>
    <p className="st-meta">These records show the state in the Hootsuite export. Replies and assignments happen in the live inbox.</p>
    <form className="st-actions" onSubmit={search}>
      <label className="st-field">Record type
        <select value={kind} onChange={event => { setKind(event.target.value as HootsuiteHistoryKind); setOffset(0) }}>
          {HOOTSUITE_HISTORY_KINDS.map(value => <option value={value} key={value}>{labels[value]}</option>)}
        </select>
      </label>
      <label className="st-field">Source ID <input name="source_id" maxLength={128} /></label>
      <button className="st-button" type="submit">Find records</button>
    </form>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data ? <>
      <p className="st-meta" role="status">{data.total ? `${offset + 1}–${offset + data.items.length} of ${data.total} records` : 'No records found.'}</p>
      <ul className="st-list">{data.items.map(item => <li key={item.id} className="st-row">
        <details className="st-row-main">
          <summary>{item.id}</summary>
          <dl>{item.fields.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value || '—'}</dd>
          </div>)}</dl>
          {item.notes.map(note => <p className="st-meta" key={note}>{note}</p>)}
        </details>
      </li>)}</ul>
      <div className="st-actions">
        {offset > 0 ? <button className="st-button" type="button" onClick={() => setOffset(offset - 25)}>Previous</button> : null}
        {offset + data.items.length < data.total ? <button className="st-button" type="button" onClick={() => setOffset(offset + 25)}>Next</button> : null}
      </div>
    </> : null}
  </section>
}
