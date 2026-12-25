import { Link, createFileRoute } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import type { FeedSummary } from '../stump/changelogs/feeds.ts'
import { AiProviderPanel } from '../stump/drafting/AiProviderPanel.tsx'
import { screenStyles } from '../stump/ledger/screen-styles.ts'
import type { TooLong } from '../stump/links/planned.ts'
import { ShortLinksPanel } from '../stump/links/ShortLinksPanel.tsx'
import type { ConnectionView, OfferView, PreviewView, RulesView } from '../stump/stack/view.ts'
import { me, runAction } from '../stump/ui/api.ts'
import { Outcome, PanelTitle, Saved, handleWord, networkWord, useLoaded, useRun, useSaved, when, SelectField } from '../stump/ui/kit.tsx'
import { docsUrl } from '../stump/docs.ts'

export const Route = createFileRoute('/app/settings/connections')({ component: ConnectionsPage })

const key = () => crypto.randomUUID()
const MEDIUMS = ['social', 'community', 'referral', 'email', 'press'] as const
const NAMES = { orbit: 'Orbit', vane: 'Vane' } as const

function ConnectionsPage() {
  const { data, error, refresh } = useLoaded(async () => {
    const who = await me()
    const admin = ['owner', 'admin'].includes(who.person.role), editor = admin || who.person.role === 'editor'
    const [connections, offers, rules] = await Promise.all([
      editor ? runAction<{ items: ConnectionView[] }>('stump.stack.connect', { action: 'list' }) : Promise.resolve({ items: [] as ConnectionView[] }),
      editor ? runAction<{ items: OfferView[]; total: number }>('stump.stack.send', { action: 'offers' }) : Promise.resolve({ items: [] as OfferView[], total: 0 }),
      runAction<RulesView>('stump.links.manage', { action: 'rules' }),
    ])
    return { who, admin, editor, connections: connections.items, offers: offers.items, rules }
  })
  return <HydrationUnit>
    <style>{screenStyles}</style>
    {/* Every section is one hairline panel with its heading inside, as on Brand (src/stump/ui/styles.ts .st-conn). */}
    <section className="st-page st-ledger-screen st-conn" aria-labelledby="connections-title">
      <h1 id="connections-title" className="st-sr">Connections</h1>
      {error ? <p className="st-error">{error}</p> : null}
      {data ? <>
        <AiProviderPanel admin={data.admin} />
        {data.editor ? <ChangelogFeeds admin={data.admin} /> : null}
        {data.editor ? <>
          <Seed seed="orbit" connection={data.connections.find(item => item.seed === 'orbit')} admin={data.admin} offers={data.offers.filter(offer => offer.seed === 'orbit')} onChange={refresh}
            line="People who ask a question or reply to you reach Orbit as a contact signal with their public handle and the link to their post." />
          <Seed seed="vane" connection={data.connections.find(item => item.seed === 'vane')} admin={data.admin} offers={data.offers.filter(offer => offer.seed === 'vane')} onChange={refresh}
            line="Mark published posts in Vane. Add a Stats API key to see visits on each tagged post." />
        </> : null}
        <Links rules={data.rules} admin={data.admin} onChange={refresh} />
        {data.editor ? <ShortLinksPanel tagged={data.rules.own_domains.length > 0} /> : null}
      </> : null}
    </section>
  </HydrationUnit>
}

function ChangelogFeeds({ admin }: { admin: boolean }) {
  const { data, error, refresh } = useLoaded(() => runAction<{ items: FeedSummary[] }>('stump.stack.connect', { action: 'list_feeds' }))
  const { busy, message, run } = useRun()
  const [url, setUrl] = useState('')
  const action = <T,>(args: Record<string, unknown>) => runAction<T>('stump.stack.connect', { ...args, idempotency_key: key() })

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const feed = await run(() => action<FeedSummary>({ action: 'connect_feed', feed_url: url.trim() }), result => result.last_error ? undefined : `Connected ${result.title || result.url}. Its releases are in Compose.`)
    if (feed) { setUrl(''); await refresh() }
  }

  return <section className="st-panel" aria-labelledby="conn-changelogs">
    <PanelTitle icon="list" id="conn-changelogs">Changelog feeds</PanelTitle>
    <p className="st-meta st-conn-line">Connect a public RSS or Atom feed to pick its releases in <Link to="/app/compose">Compose</Link>.</p>
    {error ? <p className="st-error">{error}</p> : null}
    <ul className="st-list">{data?.items.map(feed => <li className="st-row" key={feed.id}>
      <div className="st-row-main">
        <a className="st-name" href={feed.url}>{feed.title || feed.url}</a>
        {feed.last_error ? <div className="st-error">{feed.last_error}</div> : null}
      </div>
      {admin ? <div className="st-actions">
        <button type="button" className="st-button" disabled={busy} onClick={() => void run(
          () => action<{ polled: boolean; feed: FeedSummary }>({ action: 'refresh_feed', feed_id: feed.id }),
          result => result.feed.last_error ? undefined : result.polled ? 'Feed checked.' : 'Feed refresh is already underway or waiting to retry.',
        ).then(refresh)}>Refresh feed</button>
        <button type="button" className="st-button danger" disabled={busy} onClick={() => void run(
          () => action({ action: 'disconnect_feed', feed_id: feed.id }), () => 'Feed disconnected.',
        ).then(refresh)}>Disconnect</button>
      </div> : null}
    </li>)}</ul>
    {admin ? <form className="st-conn-form" onSubmit={connect}>
      <label className="st-field">Feed URL
        <input type="url" required maxLength={2048} value={url} onChange={event => setUrl(event.target.value)} />
      </label>
      <div className="st-actions"><button type="submit" className="st-button primary" disabled={busy}>Connect feed</button></div>
    </form> : null}
    <Outcome message={message} />
  </section>
}

function Seed({ seed, connection, admin, offers, line, onChange }: { seed: 'orbit' | 'vane'; connection: ConnectionView | undefined; admin: boolean; offers: OfferView[]; line: string; onChange(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const [editing, setEditing] = useState(false)
  const connected = connection?.state === 'connected'
  // Newest first, as Inbox lists them: when the person engaged, else when the offer was made.
  const at = (offer: OfferView) => Date.parse(String(offer.occurred_at ?? offer.created_at ?? '')) || 0
  const waiting = offers.filter(offer => offer.state === 'offered' || offer.state === 'failed').sort((a, b) => at(b) - at(a))
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const statsKey = String(form.get('stats_key') ?? '').trim(), goal = String(form.get('signup_goal') ?? '').trim()
    const saved = await run(() => runAction('stump.stack.connect', { action: 'connect', idempotency_key: key(), seed, origin: String(form.get('origin')).trim(),
      ...(seed === 'orbit' ? { source_id: String(form.get('id')).trim() } : { site_id: String(form.get('id')).trim(), ...(statsKey ? { stats_key: statsKey } : {}), ...(goal ? { signup_goal: goal } : {}) }), secret: String(form.get('secret')).trim() }), () => `${NAMES[seed]} connected.`)
    if (saved) { setEditing(false); await onChange() }
  }
  return <section className="st-panel" aria-labelledby={`conn-${seed}`}>
    <PanelTitle icon={seed === 'orbit' ? 'people' : 'chart'} id={`conn-${seed}`}>{NAMES[seed]}</PanelTitle>
    {/* Where the address, ID and secret come from is in the docs, one link from the line that says what the connection does. */}
    <p className="st-meta st-conn-line">{line} <a href={docsUrl('stack')} target="_blank" rel="noreferrer noopener">Where to find these</a></p>
    {connection && connected && !editing ? <div className="st-row">
      <div className="st-row-main">
        <div className="st-name">{connection.origin}</div>
        <div className="st-meta">{seed === 'orbit' ? `Source ${connection.source_id}` : `Site ${connection.site_id}`} · connected {when(connection.connected_at)}{connection.last_sent_at ? ` · last send ${when(connection.last_sent_at)}` : ''}</div>
        {seed === 'vane' ? <div className="st-meta">{connection.stats_key_set ? 'Stats connected' : 'Annotations only'}{connection.signup_goal ? ` · Signup goal ${connection.signup_goal}` : ''}</div> : null}
        {connection.last_error ? <div className="st-error">Last send failed: {connection.last_error}</div> : null}
      </div>
      {admin ? <div className="st-actions">
        <button className="st-button" type="button" onClick={() => setEditing(true)}>Change</button>
        <button className="st-button danger" type="button" disabled={busy} onClick={() => void run(() => runAction('stump.stack.connect', { action: 'disconnect', idempotency_key: key(), seed }), () => `${NAMES[seed]} disconnected. Nothing is sent to it.`).then(onChange)}>Disconnect</button>
      </div> : null}
    </div> : null}
    {connection && !connected && !editing ? <p className="st-meta">Disconnected {when(connection.disconnected_at)}. Nothing is sent.</p> : null}
    {admin && (!connected || editing) ? <form className="st-conn-form" onSubmit={connect} aria-label={`Connect ${NAMES[seed]}`}>
      <div className="st-form">
        <label className="st-field">{NAMES[seed]} address<input name="origin" type="url" required maxLength={300} defaultValue={connection?.origin ?? ''} placeholder={`https://${seed}.example.com`} autoComplete="off" /></label>
        <label className="st-field">{seed === 'orbit' ? 'Signal source ID' : 'Site ID'}<input name="id" required maxLength={100} defaultValue={(seed === 'orbit' ? connection?.source_id : connection?.site_id) ?? ''} autoComplete="off" /></label>
        <label className="st-field">{seed === 'orbit' ? 'Source secret' : 'Annotation secret'}<input name="secret" type="password" required minLength={20} maxLength={256} autoComplete="new-password" /></label>
        {seed === 'vane' ? <>
          <label className="st-field">Stats API key (optional)<input name="stats_key" type="password" minLength={20} maxLength={256} autoComplete="new-password" /></label>
          <label className="st-field">Signup goal (optional)<input name="signup_goal" maxLength={100} defaultValue={connection?.signup_goal ?? ''} placeholder="Exact goal name in Vane" /></label>
        </> : null}
      </div>
      {seed === 'vane' ? <p className="st-meta">Use a read-only key for this site. Leave both optional fields empty for annotations only.{connection?.stats_key_set ? ' Saving without the key removes access to stats.' : ''}</p> : null}
      <Outcome message={message} />
      <div className="st-actions">
        <button className="st-button primary" type="submit" disabled={busy}>Connect {NAMES[seed]}</button>
        {editing ? <button className="st-button" type="button" onClick={() => setEditing(false)}>Cancel</button> : null}
      </div>
    </form> : <Outcome message={message} />}
    {connected && waiting.length ? <Waiting offers={waiting} onChange={onChange} /> : null}
  </section>
}

function Waiting({ offers, onChange }: { offers: OfferView[]; onChange(): Promise<void> }) {
  const { busy, message, run } = useRun()
  return <>
    <p className="st-meta">{offers.length} waiting to send</p>
    <ul className="st-list st-conn-offers">{offers.map(offer => <li className="st-row" key={offer.id}>
      <div className="st-row-main">
        <div className="st-name">{offer.kind === 'engager' ? [handleWord(String(offer.handle ?? ''), offer.network), networkWord(offer.network), offer.engagement ?? 'engaged'].filter(Boolean).join(' · ') : offer.post_url?.replace(/^https?:\/\/(www\.)?/, '') ?? 'A post'}</div>
        <div className="st-meta">{offer.kind === 'engager' ? when(offer.occurred_at ?? offer.created_at) : 'Annotation'}{(offer.outcome as { ok?: boolean } | null)?.ok === false ? ` · last send failed: ${(offer.outcome as { error?: string }).error ?? 'try again'}` : ''}</div>
      </div>
      <button className="st-button" type="button" disabled={busy} onClick={() => void run(() => runAction<{ sent: boolean; outcome: { error?: string } | null }>('stump.stack.send', { action: 'send', idempotency_key: key(), offer_id: offer.id }), done => done.sent ? 'Sent.' : `Not sent: ${done.outcome?.error ?? 'try again'}`).then(onChange)}>Send</button>
    </li>)}</ul>
    <Outcome message={message} />
  </>
}

function Links({ rules, admin, onChange }: { rules: RulesView; admin: boolean; onChange(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const { shown, saved } = useSaved()
  const [sample, setSample] = useState<PreviewView | null>(null)
  const [long, setLong] = useState<TooLong[]>([])
  const form = useRef<HTMLFormElement>(null)
  const tagged = rules.own_domains.length > 0
  /** Settings save as you go (L15): each change saves the rules as they now stand; a failed save keeps what was typed. */
  async function save() {
    const data = new FormData(form.current!)
    const own_domains = String(data.get('domains')).split(/[\s,]+/).filter(Boolean)
    if (!own_domains.length && !rules.own_domains.length) return
    const done = await run(() => runAction<{ too_long?: TooLong[] }>('stump.links.manage', { action: 'set_rules', idempotency_key: key(), own_domains, mediums: { published: data.get('published'), handoff: data.get('handoff') } }))
    if (done !== undefined) { saved(); setLong(done.too_long ?? []); await onChange() }
  }
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const result = await run(() => runAction<PreviewView>('stump.links.manage', { action: 'preview', text: form.get('text'), route: form.get('route'), source: form.get('source'), campaign: form.get('campaign') || undefined, content: 'preview' }))
    if (result) setSample(result)
  }
  return <>
    <section className="st-panel" aria-labelledby="conn-links">
    <PanelTitle icon="send" id="conn-links">Link tags</PanelTitle>
    {admin ? <form className="st-conn-form" ref={form} onSubmit={event => { event.preventDefault(); void save() }} aria-label="Link tagging rules">
      <div className="st-form">
        <label className="st-field">Your domains<input name="domains" defaultValue={rules.own_domains.join(', ')} placeholder="example.com, docs.example.com" autoComplete="off"
          onBlur={event => { if (event.target.value.trim() !== rules.own_domains.join(', ')) void save() }} /></label>
        <SelectField label="Medium for posts Stump publishes" name="published" defaultValue={rules.mediums?.published ?? 'social'} onChange={() => void save()}>{MEDIUMS.map(item => <option key={item} value={item}>{item}</option>)}</SelectField>
        <SelectField label="Medium for hand-offs" name="handoff" defaultValue={rules.mediums?.handoff ?? 'community'} onChange={() => void save()}>{MEDIUMS.map(item => <option key={item} value={item}>{item}</option>)}</SelectField>
      </div>
      <p className="st-meta">Links to your domains go out with utm_ tags, which readers can see in the address, in posts already planned too. Leave the field empty and links go out as they are written.</p>
      <div className="st-actions"><Outcome message={message?.error ? message : null} /><Saved shown={shown && !busy} /></div>
      {long.length ? <div className="st-note" role="status"><p>{long.length === 1 ? 'One planned post is' : `${long.length} planned posts are`} too long with the tags and will not go out. Shorten {long.length === 1 ? 'it' : 'each one'}, or clear the field again.</p>
        <ul>{long.map(post => <li key={post.item_id}><a href={`/app/compose?item=${post.item_id}`}>{networkWord(post.network)}{post.scheduled_at ? `, ${when(post.scheduled_at)}` : ''}</a>: {post.count} of {post.limit}</li>)}</ul></div> : null}
    </form> : tagged ? <p>{rules.own_domains.join(', ')} · posts {rules.mediums?.published}, hand-offs {rules.mediums?.handoff}</p> : <p className="st-meta">Links go out as they are written, without tags.</p>}
    </section>
    {tagged ? <section className="st-panel" aria-labelledby="conn-try">
      <PanelTitle icon="check" id="conn-try">Try a link</PanelTitle>
      <form className="st-conn-form" onSubmit={preview} aria-label="Try a link">
        <div className="st-form">
          <label className="st-field">Text<input name="text" required defaultValue={`See https://${rules.own_domains[0] ?? 'example.com'}/pricing`} /></label>
          <label className="st-field">Goes to<input name="source" required defaultValue="bluesky" /></label>
          <SelectField label="Route" name="route" defaultValue="published"><option value="published">Published</option><option value="handoff">Hand-off</option></SelectField>
          <label className="st-field">Campaign<input name="campaign" placeholder="launch" /></label>
        </div>
        <div className="st-actions"><button className="st-button" type="submit" disabled={busy}>Show tags</button></div>
        {sample ? <>
          <div className="st-secret" style={{ marginTop: 12 }}>{sample.text}</div>
          <p className="st-meta">Links to {rules.own_domains.join(', ')} get utm_source (where it goes), utm_medium, utm_campaign and utm_content (the post). Links to other sites stay as they are.</p>
        </> : null}
      </form>
    </section> : null}
  </>
}
