import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { me, runAction } from '../stump/ui/api.ts'
import { Outcome, useLoaded, useRun, SelectField } from '../stump/ui/kit.tsx'
import { shownHandle } from '../stump/accounts/handle.ts'
import { SignoffPathForm } from '../stump/signoff/PathForm.tsx'
import type { Team, TeamPerson } from '../stump/ui/types.ts'
import { Icon } from '../stump/ui/icons.tsx'

export const Route = createFileRoute('/app/settings/accounts')({ component: AccountsPage })

const NAMES: Record<string, string> = { bluesky: 'Bluesky', mastodon: 'Mastodon', x: 'X', linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram' }
const key = () => crypto.randomUUID()

interface Account {
  id: string; network: string; handle: string; display_name: string | null; owner: { kind: 'person' | 'company'; person_id: string | null }
  connected_by: string | null; connected_at: string | null; state: 'connected' | 'expired' | 'disconnected'; state_reason: string | null; reconnect_url: string | null
  instance: string | null; automated_label: boolean; operator_bio: string | true | null
}
interface App { network: string; state: 'not_needed' | 'not_created' | 'connected' }
interface Started { connection_id: string; consent_url?: string; needs?: 'app_password'; handle?: string | null }
interface Disconnected { unscheduled: Array<{ item_id: string }>; revoked: string }

const shortDate = (iso: string | null) => iso ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso)) : ''

function AccountsPage() {
  const { data, error, refresh } = useLoaded(async () => ({
    me: await me(),
    accounts: await runAction<{ items: Account[]; apps: App[] }>('stump.accounts.connect', { action: 'list' }),
    team: await runAction<Team>('stump.team.manage', { action: 'list' }).catch(() => ({ items: [], total: 0 }) as Team),
  }))
  const [connecting, setConnecting] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // ?connect=<network> (from first-run setup) opens the connect form on that network.
  const [network, setNetwork] = useState<string | null>(null)
  useEffect(() => {
    const query = new URLSearchParams(window.location.search), wanted = query.get('reconnect'), connect = query.get('connect')
    if (wanted) setOpen(wanted)
    if (connect && Object.hasOwn(NAMES, connect)) { setNetwork(connect); setConnecting(true) }
  }, [])
  // An account the network refused opens on its reconnect step for whoever can reconnect it.
  useEffect(() => {
    if (!data || open) return
    const admin = ['owner', 'admin'].includes(data.me.person.role)
    const waiting = data.accounts.items.find(account => account.state === 'expired' && (account.owner.kind === 'company' ? admin : account.owner.person_id === data.me.person.id))
    if (waiting) setOpen(waiting.id)
  }, [data])
  const name = (id: string | null) => data?.team.items.find(person => person.id === id)?.display_name ?? 'someone who left'
  const admin = data ? ['owner', 'admin'].includes(data.me.person.role) : false
  const viewer = data?.me.person.role === 'viewer'
  const accounts = data?.accounts.items ?? []
  const showForm = connecting || (data !== null && !accounts.length && !viewer)
  return <HydrationUnit>
    <section className="st-page st-accounts" aria-labelledby="accounts-title">
      <h1 id="accounts-title" className="st-sr">Accounts</h1>
      {error ? <p className="st-error">{error}</p> : null}
      {note ? <p className="st-note" role="status">{note}</p> : null}
      {accounts.length ? <ul className="st-list st-box">
        {accounts.map(account => <AccountRow key={account.id} account={account} owner={account.owner.kind === 'company' ? 'Company' : name(account.owner.person_id)}
          connectedBy={name(account.connected_by)} reviewers={account.owner.kind === 'company' && data?.me.person.role === 'owner' ? data.team.items : null} open={open === account.id} onToggle={() => setOpen(open === account.id ? null : account.id)}
          mine={account.owner.kind === 'company' ? admin : account.owner.person_id === data?.me.person.id}
          onChange={text => { setNote(text); void refresh() }} />)}
      </ul> : null}
      {showForm && data ? <Connect key={network ?? 'any'} initial={network ?? 'bluesky'} admin={admin} apps={data.accounts.apps} onCancel={accounts.length ? () => setConnecting(false) : null} />
        : !viewer ? <p><button className="st-button primary" type="button" onClick={() => { setNote(null); setConnecting(true) }}>+ Connect an account</button></p> : null}
    </section>
  </HydrationUnit>
}

/** An imported account that nobody has signed in to from Stump yet. */
const neverSignedIn = (account: Account) => account.state === 'expired' && !account.connected_at

function status(account: Account, connectedBy: string) {
  if (account.state === 'connected') return { dot: 'st-dot', text: `connected by ${connectedBy}, ${shortDate(account.connected_at)}` }
  if (account.state === 'disconnected') return { dot: 'st-dot off', text: 'disconnected' }
  return { dot: 'st-dot paused', text: neverSignedIn(account) ? 'waits for its first sign-in' : 'expired · reconnect' }
}

function AccountRow({ account, owner, connectedBy, reviewers, open, mine, onToggle, onChange }: { account: Account; owner: string; connectedBy: string; reviewers: TeamPerson[] | null; open: boolean; mine: boolean; onToggle(): void; onChange(text: string): void }) {
  const { busy, message, run } = useRun()
  const [confirming, setConfirming] = useState(false)
  const [password, setPassword] = useState<Started | null>(null)
  // An imported account is known by the name its old tool had; one renamed since is named here.
  const [renamed, setRenamed] = useState('')
  const imported = neverSignedIn(account)
  const state = status(account, connectedBy)
  async function reconnect() {
    const started = await run(() => runAction<Started>('stump.accounts.connect', { action: 'reconnect', account_id: account.id, ...(renamed.trim() ? { handle: renamed.trim() } : {}), idempotency_key: key() }))
    if (started?.consent_url) window.location.assign(started.consent_url)
    else if (started?.needs === 'app_password') setPassword(started)
  }
  async function disconnect() {
    const done = await run(() => runAction<Disconnected>('stump.accounts.connect', { action: 'disconnect', account_id: account.id, idempotency_key: key() }))
    if (done) onChange(`${shownHandle(account)} disconnected.${done.unscheduled.length ? ` ${done.unscheduled.length} scheduled ${done.unscheduled.length === 1 ? 'item is' : 'items are'} back in draft.` : ''}`)
  }
  // The bio's text when typed; otherwise what was recorded before, which may be just the fact.
  const bio = (typed: string): string | boolean => typed || (account.operator_bio === true ? true : '')
  async function label(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const saved = await run(() => runAction('stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label: form.get('label') === 'on',
      operator_bio: bio(String(form.get('bio') ?? '').trim()), idempotency_key: key() }), () => 'Saved')
    if (saved) onChange(`${shownHandle(account)}: X's Automated label recorded.`)
  }
  return <li className="st-row st-stack">
    <button className="st-row-toggle" type="button" aria-expanded={open} onClick={onToggle}>
      <span className="st-row-main">
        <span className="st-name st-handle">{shownHandle(account)}</span>
        <span className="st-meta">{NAMES[account.network] ?? account.network} · {owner}</span>
      </span>
      <span className="st-state"><span className={state.dot} aria-hidden="true" />{state.text}</span>
      <span className="st-chevron" aria-hidden="true"><Icon name="chevronRight" /></span>
    </button>
    {open ? <div className="st-panel">
      {imported ? <p className="st-note">Nobody has signed in to it from Stump yet. Until somebody does, Stump sends nothing there.</p>
        : account.state === 'expired' ? <p className="st-note">{account.state_reason ?? 'The network refused its access.'} Its posts are not sent. Once it is reconnected, those Stump is holding wait until you put them back on Today.</p> : null}
      {account.instance ? <div className="st-meta">Server: {account.instance}</div> : null}
      {account.network === 'x' ? <div className="st-meta">{account.automated_label ? `Automated label recorded · ${account.operator_bio === true ? 'operator named in the bio' : `operator: ${account.operator_bio ?? ''}`}` : 'No Automated label recorded. Agents cannot publish here until it is.'}</div> : null}
      {mine && (imported || account.network === 'linkedin') ? <div className="st-form"><label className="st-field">{account.network === 'linkedin' ? 'Name on LinkedIn, if it is another one' : 'New handle, if it was renamed'}<input value={renamed} maxLength={300} autoComplete="off" placeholder={account.handle} onChange={event => setRenamed(event.target.value)} /></label></div> : null}
      {mine && account.state === 'connected' && !password ? <p className="st-meta">This account works. If you reconnect it, planned posts keep their times. Requests for its posts that wait for a yes end, and your agent asks again.</p> : null}
      {password ? <AppPassword started={password} onCancel={() => setPassword(null)} /> : mine ? <div className="st-actions st-spaced">
        {/* Also while it works: its access can have a last day, and LinkedIn asks again after another app. What is planned keeps its time. */}
        <button className={account.state === 'connected' ? 'st-button' : 'st-button primary'} type="button" disabled={busy} onClick={() => void reconnect()}>{imported ? 'Sign in' : 'Reconnect'}</button>
        {account.state !== 'disconnected' ? confirming
          ? <button className="st-button danger" type="button" disabled={busy} onClick={() => void disconnect()}>Confirm disconnect</button>
          : <button className="st-button danger" type="button" onClick={() => setConfirming(true)}>Disconnect</button> : null}
      </div> : <p className="st-meta">Only {account.owner.kind === 'company' ? 'owners and admins' : 'its owner'} can change this account.</p>}
      {mine && account.network === 'x' && account.state === 'connected' ? <form className="st-spaced" onSubmit={label} aria-label="X's Automated label">
        <div className="st-form">
          <label className="st-field">Operator named in the bio<input name="bio" maxLength={500} defaultValue={typeof account.operator_bio === 'string' ? account.operator_bio : ''} /></label>
          <label className="st-field st-check"><input type="checkbox" name="label" defaultChecked={account.automated_label} />The account carries X's Automated label</label>
        </div>
        <div className="st-actions st-spaced"><button className="st-button" type="submit" disabled={busy}>Record</button></div>
      </form> : null}
      {reviewers ? <SignoffPathForm accountId={account.id} people={reviewers} /> : null}
      <Outcome message={message} />
    </div> : null}
  </li>
}

function Connect({ initial, admin, apps, onCancel }: { initial: string; admin: boolean; apps: App[]; onCancel: (() => void) | null }) {
  const { busy, message, run } = useRun()
  const [network, setNetwork] = useState(initial)
  const [password, setPassword] = useState<Started | null>(null)
  const app = apps.find(item => item.network === network)
  const needsApp = app?.state === 'not_created'
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const text = (field: string) => String(form.get(field) ?? '').trim()
    const started = await run(() => runAction<Started>('stump.accounts.connect', { action: 'start', network, owner: form.get('owner') ?? 'me', idempotency_key: key(),
      ...(network === 'mastodon' ? { instance: text('instance') } : {}), ...(network === 'bluesky' ? { handle: text('handle'), ...(text('service') ? { service: text('service') } : {}) } : {}) }))
    if (started?.consent_url) window.location.assign(started.consent_url)
    else if (started?.needs === 'app_password') setPassword(started)
  }
  if (password) return <AppPassword started={password} onCancel={() => setPassword(null)} />
  return <form className="st-panel" onSubmit={submit} aria-label="Connect an account">
    <div className="st-form">
      <SelectField label="Network" name="network" value={network} onChange={event => setNetwork(event.target.value)}>
        {Object.entries(NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <SelectField label="Whose account" name="owner" defaultValue="me"><option value="me">Mine</option>{admin ? <option value="company">The company's</option> : null}</SelectField>
      {network === 'mastodon' ? <label className="st-field">Server<input name="instance" required maxLength={300} placeholder="mastodon.social" autoComplete="off" /></label> : null}
      {network === 'bluesky' ? <>
        <label className="st-field">Handle<input name="handle" required maxLength={300} placeholder="yourname.bsky.social" autoComplete="off" /></label>
        <label className="st-field">Server (if not bsky.social)<input name="service" maxLength={300} placeholder="https://bsky.social" autoComplete="off" /></label>
      </> : null}
    </div>
    {network === 'facebook' || network === 'instagram' ? <p className="st-meta">Sign in at Facebook as someone who manages {network === 'facebook' ? 'the Page' : 'the Page the Instagram professional account is linked to'} and has a role on the company's Meta app.</p> : null}
    {needsApp ? <p className="st-note">{NAMES[network]} needs the company's own app first. <a href="/app/settings/publishing">Set it up in Publishing</a>.</p> : null}
    <Outcome message={message} />
    <div className="st-actions st-spaced">
      <button className="st-button primary" type="submit" disabled={busy || needsApp}>Continue to {NAMES[network]}</button>
      {onCancel ? <button className="st-button" type="button" onClick={onCancel}>Cancel</button> : null}
    </div>
  </form>
}

function AppPassword({ started, onCancel }: { started: Started; onCancel(): void }) {
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const done = await run(() => runAction('stump.accounts.connect', { action: 'complete', connection_id: started.connection_id,
      app_password: String(new FormData(event.currentTarget).get('password') ?? ''), idempotency_key: key() }))
    if (done) window.location.assign('/app/settings/accounts')
  }
  return <form className="st-panel" onSubmit={submit} aria-label="App password">
    <p>{started.handle ? `@${started.handle}` : 'This account'}'s server has no consent screen. In Bluesky's settings, create an app password for Stump and enter it here.</p>
    <label className="st-field">App password<input name="password" type="password" required maxLength={200} autoComplete="off" /></label>
    <Outcome message={message} />
    <div className="st-actions st-spaced">
      <button className="st-button primary" type="submit" disabled={busy}>Connect</button>
      <button className="st-button" type="button" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

