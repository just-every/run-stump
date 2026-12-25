import { useRef, useState, type FormEvent } from 'react'
import { runAction } from '../ui/api.ts'
import { Outcome, PanelTitle, useLoaded, useRun, when } from '../ui/kit.tsx'
import type { listShortLinks, shortLinkHistory } from './short.ts'

type LinkPage = Awaited<ReturnType<typeof listShortLinks>>
type ShortLink = LinkPage['items'][number]
type History = Awaited<ReturnType<typeof shortLinkHistory>>
const manage = <T,>(args: Record<string, unknown>) => runAction<T>('stump.links.manage', args)

export function ShortLinksPanel({ tagged }: { tagged: boolean }) {
  const offset = useRef(0)
  const { data, error, refresh } = useLoaded(() => manage<LinkPage>({ action: 'short_links', offset: offset.current }))
  const { busy, message, run } = useRun()

  function loadPage(next: number) {
    offset.current = next
    return refresh()
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const destination = String(new FormData(form).get('destination')).trim()
    const link = await run(() => manage<ShortLink>({ action: 'shorten', destination }), () => 'Short link created.')
    if (!link) return
    form.reset()
    await loadPage(0)
  }

  return <section className="st-panel" aria-labelledby="conn-short-links">
    <PanelTitle icon="send" id="conn-short-links">Branded short links</PanelTitle>
    {tagged ? <>
    <p className="st-meta st-conn-line">Share a tagged URL as a short link on this installation’s domain. Use Try a link above to add tags.</p>
    <form className="st-conn-form" onSubmit={create} aria-label="Create a short link">
      <label className="st-field">Tagged destination URL<input name="destination" type="url" required maxLength={4096} /></label>
      <div className="st-actions"><button className="st-button primary" type="submit" disabled={busy}>Shorten URL</button></div>
    </form>
    </> : <p className="st-meta st-conn-line">A new short link needs your domain under Link tags. The ones below go on working, and you can still change where each leads on its own site.</p>}
    <Outcome message={message} />
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data && data.items.length === 0 ? <p className="st-meta">No short links yet.</p> : null}
    {data && data.items.length > 0 ? <>
      <ul className="st-list">{data.items.map(link => <ShortLinkRow key={link.code} link={link} onChange={refresh} />)}</ul>
      <div className="st-actions">
        <button className="st-button" type="button" disabled={busy} onClick={() => void refresh()}>Refresh totals</button>
        {data.previous_offset !== null ? <button className="st-button" type="button" disabled={busy} onClick={() => void loadPage(data.previous_offset!)}>Previous links</button> : null}
        {data.next_offset !== null ? <button className="st-button" type="button" disabled={busy} onClick={() => void loadPage(data.next_offset!)}>More links</button> : null}
      </div>
    </> : null}
  </section>
}

function ShortLinkRow({ link, onChange }: { link: ShortLink; onChange(): Promise<void> }) {
  const [open, setOpen] = useState(false)
  const { busy, message, run } = useRun()
  return <li className="st-row">
    <div className="st-row-main">
      <div className="st-name"><a href={link.short_url} rel="noreferrer">{link.short_url}</a></div>
      <div className="st-meta" style={{ overflowWrap: 'anywhere' }}>{link.destination}</div>
      <div className="st-meta">{link.clicks} {link.clicks === 1 ? 'click' : 'clicks'} · {link.preview_hits} {link.preview_hits === 1 ? 'preview bot hit' : 'preview bot hits'}</div>
      <div className="st-actions">
        <button className="st-button" type="button" disabled={busy} onClick={() => void run(() => navigator.clipboard.writeText(link.short_url), () => 'Short link copied.')}>Copy short link</button>
        <button className="st-button" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close destination and history' : 'Edit destination and view history'}</button>
      </div>
      {message ? <Outcome message={message} /> : null}
      {open ? <ShortLinkEditor link={link} onChange={onChange} /> : null}
    </div>
  </li>
}

function ShortLinkEditor({ link, onChange }: { link: ShortLink; onChange(): Promise<void> }) {
  const read = (before_revision?: number) => manage<History>({ action: 'short_link_history', short_code: link.code, before_revision })
  const { data, error, refresh, setData } = useLoaded(() => read())
  const { busy, message, run } = useRun()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const destination = String(new FormData(event.currentTarget).get('destination')).trim()
    const changed = await run(() => manage({ action: 'change_destination', short_code: link.code, destination }), () => 'Destination updated.')
    if (changed) await Promise.all([refresh(), onChange()])
  }

  async function loadOlder() {
    if (!data?.next_before_revision) return
    const page = await run(() => read(data.next_before_revision!))
    if (page) setData({ ...page, items: [...data.items, ...page.items] })
  }

  return <>
    <form className="st-conn-form" onSubmit={save} aria-label="Change short link destination">
      <label className="st-field">New tagged destination URL<input name="destination" type="url" required maxLength={4096} defaultValue={link.destination} /></label>
      <div className="st-actions"><button className="st-button primary" type="submit" disabled={busy}>Save destination</button></div>
    </form>
    <Outcome message={message} />
    <h3 id={`short-history-${link.code}`}>Destination history</h3>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data ? <ol className="st-list" aria-labelledby={`short-history-${link.code}`}>{data.items.map((version, index) => <li key={version.revision} className="st-row">
      <div className="st-row-main" style={{ overflowWrap: 'anywhere' }}>
        <div>{version.destination}</div>
        <div className="st-meta">{index === 0 ? 'Current · ' : ''}{when(version.changed_at)}</div>
      </div>
    </li>)}</ol> : null}
    {data?.next_before_revision ? <button className="st-button" type="button" disabled={busy} onClick={() => void loadOlder()}>Older changes</button> : null}
  </>
}
