import { useState, type FormEvent } from 'react'
import { runAction } from '../ui/api.ts'
import { networkWord, Outcome, PanelTitle, SelectField, useLoaded, useRun, when } from '../ui/kit.tsx'
import { BIO_HEADER_LENGTH, BIO_LABEL_LENGTH, BIO_MAX_ENTRIES, type BioAccount, type BioEntryInput, type BioView } from './bio.ts'
import { DESTINATION_MAX_LENGTH } from './short.ts'

const tool = 'stump.links.bio'

export function BioPanel() {
  const { data, error } = useLoaded(() => runAction<{ accounts: BioAccount[] }>(tool, { action: 'list' }))
  const [selected, setSelected] = useState('')
  const id = selected || data?.accounts[0]?.id
  return <section className="st-panel" aria-labelledby="conn-bio">
    <PanelTitle icon="send" id="conn-bio">Link-in-bio pages</PanelTitle>
    {error ? <p className="st-error">{error}</p> : null}
    {data?.accounts.length === 0 ? <p className="st-note">Connect a company account under Settings → Accounts to publish a page.</p> : null}
    {id && data ? <>
      <SelectField label="Company account" value={id} onChange={event => setSelected(event.target.value)}>
        {data.accounts.map(account => <option key={account.id} value={account.id}>{networkWord(account.network)} · {account.handle}</option>)}
      </SelectField>
      <BioAccountEditor key={id} id={id} />
    </> : null}
  </section>
}

function BioAccountEditor({ id }: { id: string }) {
  const { data, error, refresh, setData } = useLoaded(() => runAction<BioView>(tool, { action: 'get', account_id: id }))
  return <>
    {error ? <p className="st-error">{error}</p> : null}
    {data ? <>
      {data.live ? <>
        <p><a href={data.public_url} target="_blank" rel="noreferrer">Open public page</a></p>
        {data.live.entries.length ? <ul aria-label="Link totals">
          {data.live.entries.map(entry => <li key={entry.code}>{entry.label} · {entry.clicks} {entry.clicks === 1 ? 'click' : 'clicks'} · {entry.preview_hits} {entry.preview_hits === 1 ? 'preview bot hit' : 'preview bot hits'}</li>)}
        </ul> : null}
      </> : null}
      {data.scheduled ? <p className="st-note">Scheduled for {when(data.scheduled.publish_at)}.</p> : null}
      {data.live || data.scheduled ? <button className="st-button outline" type="button" onClick={() => void refresh()}>Refresh page status and totals</button> : null}
      <BioForm key={`${data.revision}:${data.scheduled?.publish_at ?? "live"}`} page={data} onSave={value => { setData(value); void refresh() }} />
    </> : null}
  </>
}

type FormEntry = BioEntryInput & { key: string }
const localDateTime = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

function BioForm({ page, onSave }: { page: BioView; onSave(value: BioView): void }) {
  const snapshot = page.scheduled ?? page.live
  const [header, setHeader] = useState(snapshot?.header ?? page.account.display_name ?? page.account.handle)
  const [entries, setEntries] = useState<FormEntry[]>(() => (snapshot?.entries ?? []).map(({ code, kind, label, url }) => ({ key: code, short_code: code, kind, label, url })))
  const scheduledAt = page.scheduled?.publish_at
  const scheduledTime = scheduledAt ? localDateTime(new Date(scheduledAt)) : ''
  const [time, setTime] = useState(scheduledTime)
  const [schedule, setSchedule] = useState(!!page.scheduled)
  const [timeError, setTimeError] = useState(false)
  const { busy, message, run } = useRun()

  const add = (kind: BioEntryInput['kind']) => setEntries(current => [...current, { key: crypto.randomUUID(), kind, label: '', url: '' }])
  const change = (key: string, field: 'label' | 'url', value: string) =>
    setEntries(current => current.map(entry => entry.key === key ? { ...entry, [field]: value } : entry))
  function move(entry: FormEntry, direction: number) {
    const group = entries.filter(item => item.kind === entry.kind)
    const other = group[group.indexOf(entry) + direction]
    if (other) setEntries(current => current.map(item => item.key === entry.key ? other : item.key === other.key ? entry : item))
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    let publishAt: string | undefined
    if (schedule) {
      // An unchanged field keeps its original instant, even when two instants
      // share this wall-clock minute or the schedule includes seconds.
      if (scheduledAt && time === scheduledTime) publishAt = scheduledAt
      else {
        const date = new Date(time)
        if (!Number.isFinite(date.getTime()) || localDateTime(date) !== time) {
          setTimeError(true)
          return
        }
        publishAt = date.toISOString()
      }
    }
    setTimeError(false)
    const result = await run(() => runAction<BioView>(tool, {
      action: 'publish', account_id: page.account.id, page_revision: page.revision, header,
      entries: entries.map(({ kind, label, url, short_code }) => ({ kind, label, url, short_code })),
      publish_at: publishAt,
    }))
    if (result) onSave(result)
  }

  return <form onSubmit={save}>
    <label className="st-field">Page header
      <input value={header} onChange={event => setHeader(event.target.value)} required maxLength={BIO_HEADER_LENGTH} />
    </label>
    {(['link', 'post'] as const).map(kind => {
      const group = entries.filter(entry => entry.kind === kind)
      return <fieldset className="st-bio-entries" key={kind} disabled={busy}>
        <legend>{kind === 'link' ? 'Links' : 'Featured posts'}</legend>
        {kind === 'link' && !group.length ? <p className="st-note">Use a company domain from Link tags.</p> : null}
        {group.map((entry, index) => <div key={entry.key} className="st-bio-entry">
          <div className="st-form">
            <label className="st-field">Label
              <input value={entry.label} onChange={event => change(entry.key, 'label', event.target.value)} required maxLength={BIO_LABEL_LENGTH} />
            </label>
            <label className="st-field">Destination URL
              <input type="url" value={entry.url} onChange={event => change(entry.key, 'url', event.target.value)} required maxLength={DESTINATION_MAX_LENGTH} />
            </label>
          </div>
          <div className="st-actions" role="group" aria-label={`Reorder or remove ${kind} ${index + 1}`}>
            <button type="button" className="st-button outline" disabled={index === 0} onClick={() => move(entry, -1)}>Move up</button>
            <button type="button" className="st-button outline" disabled={index === group.length - 1} onClick={() => move(entry, 1)}>Move down</button>
            <button type="button" className="st-button outline" onClick={() => setEntries(current => current.filter(item => item.key !== entry.key))}>Remove</button>
          </div>
        </div>)}
        <button type="button" className="st-button outline" disabled={entries.length >= BIO_MAX_ENTRIES} onClick={() => add(kind)}>
          {kind === 'link' ? 'Add link' : 'Add featured post'}
        </button>
      </fieldset>
    })}
    <div className="st-form">
      <SelectField label="Publication" value={schedule ? 'schedule' : 'now'} onChange={event => { setSchedule(event.target.value === 'schedule'); setTimeError(false) }}>
        <option value="now">Publish now</option><option value="schedule">Schedule publication</option>
      </SelectField>
      {schedule ? <label className="st-field">Publish at ({Intl.DateTimeFormat().resolvedOptions().timeZone})
        <input type="datetime-local" required value={time} aria-invalid={timeError || undefined}
          onChange={event => { setTime(event.target.value); setTimeError(false) }} />
      </label> : null}
    </div>
    <div className="st-actions"><button className="st-button primary" type="submit" disabled={busy}>{schedule ? 'Schedule page' : 'Publish page'}</button></div>
    <Outcome message={timeError ? { text: 'Choose a time that exists in your time zone.', error: true } : message} />
  </form>
}
