import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import type { Account, Flag } from '../stump/drafting/view.ts'
import { flagLine, networkName } from '../stump/drafting/view.ts'
import type { InboxQueue, QueueItem, QueueResult } from '../stump/inbox/triage.ts'
import type { LedgerEntry } from '../stump/ledger/entry.ts'
import { inboxStyles } from '../stump/inbox/styles.ts'
import { HootsuiteHistory } from '../stump/inbox/HootsuiteHistory.tsx'
import { usd } from '../stump/ui/usd.ts'
import { me, runAction } from '../stump/ui/api.ts'
import { Icon } from '../stump/ui/icons.tsx'
import { Chip, Empty, Initials, Outcome, Tip, useLoaded, useRun } from '../stump/ui/kit.tsx'

const queueNames: Record<InboxQueue, string> = { active: 'Active', mine: 'My Inbox', snoozed: 'Snoozed', done: 'Done' }
const queues = Object.keys(queueNames) as InboxQueue[]
const isQueue = (value: unknown): value is InboxQueue => typeof value === 'string' && Object.hasOwn(queueNames, value)
const triageTool = 'stump.inbox.triage'

export const Route = createFileRoute('/app/inbox')({
  validateSearch: (search: Record<string, unknown>): { account?: string; item?: string; view?: InboxQueue; history?: boolean } => ({
    ...(typeof search.account === 'string' ? { account: search.account } : {}), ...(typeof search.item === 'string' ? { item: search.item } : {}),
    ...(isQueue(search.view) ? { view: search.view } : {}),
    ...(search.history === true ? { history: true } : {}),
  }),
  component: InboxPage,
})

interface Teammate { id: string; display_name: string }
interface Checked { passed: boolean; flags: Flag[]; may_reply: boolean; charge_usd: number }
interface Replied { state: string; posted: boolean; url: string | null; ledger_id: string | null; text: string | null; step?: string; hold: { reason?: string } | null; error: { message?: string } | null; flags: Flag[] }

const key = () => crypto.randomUUID()
const at = (iso: string | null) => iso ? new Date(iso) : null
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

/** A time on today's posts, "Yesterday", else the date. */
function shortTime(iso: string | null) {
  const date = at(iso)
  if (!date) return ''
  const now = new Date(), yesterday = new Date(now.getTime() - 86_400_000)
  if (sameDay(date, now)) return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date)
  if (sameDay(date, yesterday)) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date)
}
/** An open item's time: "12:10 PM" today, "Yesterday, 4:10 PM", else "Oct 28, 4:10 PM". */
function longTime(iso: string | null) {
  const date = at(iso)
  if (!date) return ''
  const now = new Date(), clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)
  if (sameDay(date, now)) return clock
  if (sameDay(date, new Date(now.getTime() - 86_400_000))) return `Yesterday, ${clock}`
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}
/** A person as their network shows them: a name on Facebook, a handle elsewhere. */
const handle = (value: string | null, network?: string) => value ? network === 'facebook' ? value : `@${value}` : 'Someone'
/** Why a written reply has not gone out, and what sends it. */
const heldLine = ({ reason }: { reason?: string }) => reason === 'near_duplicate' ? 'Held: it nearly repeats an earlier post. Rewrite it to send.'
  : reason === 'x_ai_reply_approval' ? 'Held at X\'s approval step for AI-drafted replies. Write your own reply to send.' : `Held: ${reason ?? 'it waits for a person'}`
/** Networks whose replies are read one published post at a time. */
const BY_POST = ['bluesky', 'facebook', 'instagram']
/** The post as a person reads it: X writes a reply's leading @handles before its words. */
const shown = (text: string) => text.replace(/^(?:@[A-Za-z0-9_]+\s+)+/, '') || text
const did = (item: QueueItem) => item.kind === 'reply' ? 'Replied' : item.kind === 'quote' ? 'Quoted you' : 'Mentioned you'
const mayTriage = (role: string) => ['owner', 'admin', 'editor'].includes(role)

function InboxPage() {
  const search = Route.useSearch(), navigate = useNavigate({ from: '/app/inbox' })
  const view = search.view ?? 'active'
  const context = useLoaded(async () => {
    const [who, accounts] = await Promise.all([me(), runAction<{ items: Account[] }>('stump.accounts.connect', { action: 'list' })])
    const teammates = mayTriage(who.person.role) ? await runAction<{ items: Teammate[] }>(triageTool, { action: 'teammates' }) : null
    return { who, accounts: accounts.items.filter(account => ['x', ...BY_POST].includes(account.network)), teammates: teammates?.items ?? [] }
  })
  const accounts = context.data?.accounts ?? []
  const accountsById = new Map(accounts.map(account => [account.id, account]))
  const account = accounts.find(item => item.id === search.account) ?? accounts.find(item => item.state === 'connected') ?? accounts[0] ?? null
  const scopedAccount = view === 'active' ? account?.id : undefined
  const scope = `${view}:${scopedAccount ?? ''}`
  const inbox = useLoaded(async () => account ? {
    scope,
    queue: await runAction<QueueResult>(triageTool, { action: 'list', view, account_id: scopedAccount, inbox_item_id: search.item }),
  } : null)
  const refreshInbox = inbox.refresh
  const accountId = account?.id
  const network = account?.network, byPost = !!network && BY_POST.includes(network)
  const [selectedPost, setSelectedPost] = useState('')
  const posts = useLoaded(async () => {
    if (!byPost || !accountId) return null
    const result = await runAction<{ items: LedgerEntry[] }>('stump.ledger.search', {
      action: 'search', account_id: accountId, network, route: 'published', state: 'posted', limit: 50,
    })
    return { forAccount: accountId, items: result.items.filter(entry => entry.confirmation === 'network' && entry.network_id && entry.url) }
  }, accountId)
  const available = posts.data?.forAccount === accountId ? posts.data?.items ?? [] : []
  // Without a chosen post, one check covers the account's latest posts.
  const post = available.find(item => item.id === selectedPost)
  useEffect(() => { void refreshInbox() }, [scope, accountId, search.item, refreshInbox])
  const queue = inbox.data?.scope === scope ? inbox.data.queue : null
  useEffect(() => {
    if (!accountId) return
    const timer = window.setInterval(() => void refreshInbox(), 30_000)
    return () => window.clearInterval(timer)
  }, [accountId, refreshInbox])
  useEffect(() => {
    if (!queue?.next_wake_at || view === 'done') return
    const wait = Date.parse(queue.next_wake_at) - Date.parse(queue.checked_at)
    if (wait > 30_000) return
    const timer = window.setTimeout(() => void refreshInbox(), Math.max(50, wait))
    return () => window.clearTimeout(timer)
  }, [queue, view, refreshInbox])
  const { busy, message, run } = useRun()
  const mayAct = mayTriage(context.data?.who.person.role ?? 'viewer')
  const teammates = context.data?.teammates ?? []
  const items = queue?.items ?? []
  const open = items.find(item => item.id === search.item) ?? null
  const current = open ?? items[0] ?? null
  const currentAccount = current ? accountsById.get(current.account_id) : undefined
  const choose = (item?: string) => void navigate({ search: { account: account?.id, view: search.view, item } })

  async function triage(itemId: string, action: string, fields: Record<string, unknown>, confirmation: string, movesItem = false) {
    const result = await run(() => runAction(triageTool, { action, inbox_item_id: itemId, ...fields, idempotency_key: key() }), () => confirmation)
    if (result) {
      if (movesItem) choose()
      await refreshInbox()
    }
    return Boolean(result)
  }

  async function openAssignment(note: QueueResult['notifications'][number]) {
    const result = await run(() => runAction<{ state: QueueItem['state'] }>(triageTool, {
      action: 'acknowledge_assignment', inbox_item_id: note.inbox_item_id, idempotency_key: key(),
    }))
    if (result) void navigate({ search: {
      account: note.account_id, item: note.inbox_item_id, view: result.state === 'active' ? 'mine' : result.state,
    } })
    await refreshInbox()
  }

  async function poll() {
    if (!account || (byPost && !available.length)) return
    await run(() => runAction<{ added: number; reads: number; charge_usd: number; not_read?: unknown[] } | { added: 0; reads: null; charge_usd: null }>('stump.inbox.read', { action: 'poll', account_id: account.id, idempotency_key: key(), ...(byPost && post ? { entry_id: post.id } : {}) }),
      done => done.reads === null ? 'X’s answer was lost, so it is not known whether anybody wrote, or what X charged. Read again later.' : `${done.added ? `${done.added} new · read ${done.reads} ${done.reads === 1 ? 'post' : 'posts'} for ${usd(done.charge_usd)}` : `Nothing new · ${done.reads ? `read ${done.reads} for ${usd(done.charge_usd)}` : 'no charge'}`}${
        done.not_read?.length ? ` · ${done.not_read.length} ${done.not_read.length === 1 ? 'post' : 'posts'} could not be read` : ''}`)
    await inbox.refresh()
  }

  const last = queue?.last_poll
  const empty = {
    active: `No active items for ${handle(account?.handle ?? null, network)}`,
    mine: 'No active items assigned to you',
    snoozed: 'No snoozed items',
    done: 'No completed items',
  }
  return <HydrationUnit>
    <style>{inboxStyles}</style>
    <section className={open ? 'st-page st-inbox reading' : 'st-page st-inbox'} aria-labelledby="inbox-title">
      <h1 id="inbox-title">Inbox</h1>
      <p className="st-lead">Replies and mentions across your accounts</p>
      {context.error ? <p className="st-error">{context.error}</p> : null}
      {context.data?.who.person.role === 'owner' ? <div className="st-actions">
        {search.history ? <a href="/app/inbox" className="st-button">Live inbox</a>
          : <a href="/app/inbox?history=true" className="st-button">Hootsuite history</a>}
      </div> : null}
      {search.history && context.data?.who.person.role === 'owner' ? <HootsuiteHistory /> : <>
      {context.data && !account ? <Empty title="Connect a Bluesky, X, Facebook or Instagram account" actions={<a className="st-button primary" href="/app/settings/accounts">Connect an account</a>}>
        Mentions of the account and replies to its posts arrive here, and you answer the people who engaged first. Stump does not collect them from Mastodon or LinkedIn: look there for answers to your posts.</Empty> : null}
      {account ? <>
        <nav className="st-inbox-views" aria-label="Inbox views">
          {queues.map(name => <button className={name === view ? 'st-button primary' : 'st-button quiet'} type="button" key={name}
            aria-current={name === view ? 'page' : undefined}
            onClick={() => void navigate({ search: { account: account.id, view: name } })}>{queueNames[name]}</button>)}
        </nav>
        {queue?.notifications.length ? <details className="st-inbox-notices">
          <summary>New assignments ({queue.notifications.length})</summary>
          <ul>{queue.notifications.map(note => <li key={note.inbox_item_id}>
            <button type="button" className="st-button quiet" disabled={busy} onClick={() => void openAssignment(note)}>
              {handle(note.author)} · {shown(note.text).slice(0, 90)}
            </button>
          </li>)}</ul>
        </details> : null}
        {view === 'active' && byPost && mayAct && account.state === 'connected' ? <div className="st-inbox-field">
          <label className="st-field">Published post
            <select className="st-select" value={post?.id ?? ''} onChange={event => setSelectedPost(event.target.value)} disabled={!available.length}>
              <option value="">{available.length ? 'The latest posts' : 'No confirmed posts available'}</option>
              {available.map(entry => <option key={entry.id} value={entry.id}>{entry.text?.slice(0, 86) || entry.url}</option>)}
            </select>
          </label>
          {posts.error ? <p className="st-error" role="alert">{posts.error}</p> : null}
        </div> : null}
        {view === 'active' ? <div className="st-inbox-bar">
          <span className="st-meta">{accounts.length > 1
            ? <select className="st-select" aria-label="Account" value={account.id} onChange={event => void navigate({ search: { account: event.target.value } })}>
              {accounts.map(item => <option key={item.id} value={item.id}>{handle(item.handle, item.network)} · {networkName(item.network)}</option>)}</select>
            : <>{handle(account.handle, account.network)} · {networkName(account.network)}</>}
            {last?.at ? ` · checked ${shortTime(last.at)}` : ''}{last?.error?.message ? ` · last check stopped: ${last.error.message}` : ''}</span>
          {/* At phone width Check for new is a refresh icon at the meta line's right, with its words as the tooltip. */}
          {mayAct && account.state === 'connected' ? <>
            <button className="st-button quiet st-inbox-check" type="button" disabled={busy || (byPost && !available.length)} onClick={() => void poll()}>Check for new</button>
            <Tip label="Check for new" align="end" className="st-inbox-check-icon"><button className="st-icon-button" type="button" aria-label="Check for new" disabled={busy || (byPost && !available.length)} onClick={() => void poll()}><Icon name="refresh" /></button></Tip>
          </> : null}
        </div> : null}
        <Outcome message={message} />
        {inbox.error ? <p className="st-error">{inbox.error}</p> : null}
        {queue && !items.length ? <Empty title={empty[view]}>{view === 'active' ? 'Mentions and replies arrive here when you check for new ones.' : null}</Empty> : null}
        {items.length ? <div className="st-inbox-grid">
          <ul className="st-inbox-list" aria-label="Mentions and replies">{items.map(item => <li key={item.id}>
            {/* The item on the right is the selected row; with none opened, a phone shows the list alone and selects nothing. */}
            <button type="button" className={open ? 'st-inbox-row' : 'st-inbox-row st-inbox-first'} aria-current={current?.id === item.id ? 'true' : undefined} onClick={() => choose(item.id)}>
              <span className={item.may_reply && !item.reply ? 'st-dot' : 'st-dot off'} aria-hidden="true" />
              <span className="st-inbox-handle">{handle(item.author, item.network)}{item.may_reply && !item.reply ? <span className="st-visually-hidden">, waiting for a reply</span> : null}</span>
              <span className="st-inbox-time">{shortTime(item.occurred_at)}</span>
              <span className="st-inbox-line">{shown(item.text)}</span>
              {view !== 'active' ? <span className="st-inbox-line st-meta">{handle(accountsById.get(item.account_id)?.handle ?? null, item.network)}</span> : null}
              {item.labels.length ? <span className="st-inbox-line st-meta">{item.labels.join(' · ')}</span> : null}
            </button>
          </li>)}</ul>
          {current && currentAccount ? <Item key={current.id} item={current} account={currentAccount} mayAct={mayAct && currentAccount.state === 'connected'} onBack={() => choose()} onChange={refreshInbox}
            triage={<Triage item={current} teammates={teammates} mayAct={mayAct} busy={busy} onChange={triage} />} /> : null}
        </div> : null}
      </> : null}
      </>}
    </section>
  </HydrationUnit>
}

function Triage({ item, teammates, mayAct, busy, onChange }: {
  item: QueueItem; teammates: Teammate[]; mayAct: boolean; busy: boolean
  onChange(id: string, action: string, fields: Record<string, unknown>, status: string, movesItem?: boolean): Promise<boolean>
}) {
  const [labels, setLabels] = useState<string | null>(null)
  const [minutes, setMinutes] = useState(30)
  const assigned = teammates.find(person => person.id === item.assignee_id)
  return <section className="st-inbox-triage" aria-label="Triage">
    {item.snoozed_until ? <p className="st-meta">Snoozed until {longTime(item.snoozed_until)}</p> : null}
    {item.state === 'done' ? <p className="st-meta">Done {longTime(item.done_at)}</p> : null}
    {mayAct ? <>
      <label className="st-inbox-field">Assignee
        <select className="st-select" value={assigned?.id ?? ''} disabled={busy} onChange={event => {
          const id = event.target.value
          void onChange(item.id, 'assign', { assignee_id: id || null }, id ? 'Assigned.' : 'Assignment removed.')
        }}>
          <option value="">Unassigned</option>
          {teammates.map(person => <option value={person.id} key={person.id}>{person.display_name}</option>)}
        </select>
      </label>
      <form className="st-inbox-controls" onSubmit={async event => {
        event.preventDefault()
        if (await onChange(item.id, 'label', { labels: (labels ?? '').split(',').map(label => label.trim()).filter(Boolean) }, 'Labels saved.')) setLabels(null)
      }}>
        <label className="st-inbox-field">Labels (separated by commas)
          <input className="st-input" value={labels ?? item.labels.join(', ')} maxLength={502} onChange={event => setLabels(event.target.value)} disabled={busy} />
        </label>
        <button type="submit" className="st-button quiet" disabled={busy || labels === null}>Save labels</button>
      </form>
      <div className="st-inbox-controls">
        {item.state === 'active' ? <>
          <label className="st-inbox-field">Snooze for
            <select className="st-select" value={minutes} disabled={busy} onChange={event => setMinutes(Number(event.target.value))}>
              <option value={30}>30 minutes</option><option value={60}>1 hour</option><option value={1440}>24 hours</option>
            </select>
          </label>
          <button className="st-button quiet" type="button" disabled={busy} onClick={() => {
            const until = new Date(Date.now() + minutes * 60_000).toISOString()
            void onChange(item.id, 'snooze', { until }, `Snoozed until ${longTime(until)}.`, true)
          }}>Snooze</button>
        </> : <button className="st-button quiet" type="button" disabled={busy}
          onClick={() => void onChange(item.id, 'reopen', {}, 'Returned to the active inbox.', true)}>{item.state === 'done' ? 'Reopen' : 'Wake now'}</button>}
        {item.state !== 'done' ? <button className="st-button quiet" type="button" disabled={busy}
          onClick={() => void onChange(item.id, 'done', {}, 'Marked done.', true)}>Mark done</button> : null}
      </div>
    </> : null}
  </section>
}

function Item({ item, account, mayAct, onBack, onChange, triage }: {
  item: QueueItem; account: Account; mayAct: boolean; onBack(): void; onChange(): Promise<void>; triage: React.ReactNode
}) {
  const reply = item.reply, posted = !!reply && ['posted', 'posting', 'scheduled', 'partly_posted', 'uncertain'].includes(reply.state)
  const [text, setText] = useState(reply && !posted ? reply.text ?? '' : '')
  const [checked, setChecked] = useState<Checked | null>(null)
  const { busy, message, run } = useRun()
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  // The claim, disclosure and near-duplicate checks as the person types, before anything is written.
  useEffect(() => {
    if (!mayAct || !item.may_reply || !text.trim()) { setChecked(null); return }
    const timer = setTimeout(() => {
      runAction<Checked>('stump.inbox.read', { action: 'check', inbox_item_id: item.id, account_id: account.id, text }).then(setChecked, () => setChecked(null))
    }, 400)
    return () => clearTimeout(timer)
  }, [text, item.id, item.may_reply, account.id, mayAct])

  async function send(generate: boolean) {
    setNote(null)
    const done = await run(() => runAction<Replied>('stump.inbox.reply', { action: 'reply', inbox_item_id: item.id, account_id: account.id, idempotency_key: key(), ...(generate ? { generate: true } : { text }) }))
    if (!done) return
    if (done.step) { setText(done.text ?? ''); setNote({ text: 'X asks for its approval before an app posts AI-drafted replies, and it is not recorded for the company. Rewrite this in your own words, then reply.', error: false }) }
    else if (done.posted) { setText(''); setNote({ text: 'Replied. It is on the ledger.', error: false }) }
    else if (done.hold?.reason === 'near_duplicate') setNote({ text: 'Held: it nearly repeats an earlier post. Rewrite it to send.', error: true })
    else setNote({ text: done.error?.message ? `${networkName(account.network)} did not post it: ${done.error.message}` : `Not posted (${done.state}).`, error: true })
    await onChange()
  }
  async function toOrbit() {
    if (!item.offer) return
    await run(() => runAction<{ sent: boolean; outcome: { error?: string } | null }>('stump.stack.send', { action: 'send', offer_id: item.offer!.id, idempotency_key: key() }),
      done => done.sent ? `Sent ${handle(item.author)} to Orbit.` : `Not sent: ${done.outcome?.error ?? 'try again'}`)
    await onChange()
  }

  const blocking = checked?.flags.filter(flag => flag.blocking) ?? []
  const parent = item.company_post ?? null, thread = item.thread
  const offerError = (item.offer?.outcome as { ok?: boolean; error?: string } | null)
  return <article className="st-inbox-open" aria-labelledby={`inbox-${item.id}`}>
    <button type="button" className="st-inbox-back" onClick={onBack}><Icon name="arrowRight" />Inbox</button>
    <header className="st-inbox-who">
      <Initials name={item.author ?? '?'} />
      <div><div className="st-name" id={`inbox-${item.id}`}>{handle(item.author, item.network)}</div>
        <div className="st-meta">{did(item)} on {networkName(item.network)} · {handle(account.handle, account.network)} · {longTime(item.occurred_at)}</div></div>
    </header>
    {parent ? <div className="st-inbox-quote">
      <div className="st-inbox-quote-head"><span className="st-name">{handle(account.handle, account.network)}</span>{parent.url ? <a className="st-meta" href={parent.url} target="_blank" rel="noreferrer noopener">Your post ↗</a> : null}</div>
      <p>{parent.text ?? 'A post of the account\'s, from before Stump.'}</p>
    </div> : thread ? <div className="st-inbox-quote">
      <div className="st-inbox-quote-head"><span className="st-name">{handle(thread.author)}</span><span className="st-meta">In a thread they started</span></div>
      {thread.text ? <p>{thread.text}</p> : null}
    </div> : null}
    <p className="st-inbox-text">{shown(item.text)}</p>
    <div className="st-meta"><a href={item.url} target="_blank" rel="noreferrer noopener">View on {networkName(item.network)} ↗</a>{item.engagement ? ` · ${item.engagement}` : ''}</div>
    {triage}
    <hr className="st-inbox-rule" />
    {posted && reply ? <div className="st-inbox-reply">
      <div className="st-meta">Your reply · {reply.state === 'posted' ? 'posted' : reply.state.replace(/_/g, ' ')}{reply.charge_usd != null ? ` · ${usd(reply.charge_usd)}` : ''}</div>
      <p>{reply.text}</p>
      <div className="st-meta">{reply.url ? <a href={reply.url} target="_blank" rel="noreferrer noopener">View reply ↗</a> : null}{reply.ledger_id ? <> · <a href={`/app/ledger?entry=${encodeURIComponent(reply.ledger_id)}`}>On the ledger</a></> : null}</div>
    </div> : null}
    {!item.engaged_first ? <p className="st-note">{handle(item.author, item.network)} has not engaged with {handle(account.handle, account.network)}, so the account does not reply here. Answer in the {networkName(item.network)} app yourself if it fits.</p> : null}
    {item.may_reply && mayAct ? <div className="st-inbox-compose">
      <label className="st-visually-hidden" htmlFor={`reply-${item.id}`}>Reply to {handle(item.author, item.network)}</label>
      <textarea id={`reply-${item.id}`} placeholder="Write a reply…" value={text} maxLength={4000} onChange={event => setText(event.target.value)} />
      {reply?.hold && !posted && reply.state === 'held' ? <p className="st-note">{heldLine(reply.hold as { reason?: string })}</p> : null}
      {checked ? <ul className="st-inbox-checks" aria-label="Checks">
        {blocking.length ? blocking.map((flag, index) => <li key={`${flag.code}-${index}`} className="bad">{flagLine(flag)}</li>)
          : <li className="ok">Claims, disclosure and repeats check out{account.network === 'x' ? ` · X charges ${usd(checked.charge_usd)}` : ''}</li>}
      </ul> : null}
      {text.length ? <span className="st-meta st-inbox-count">{[...new Intl.Segmenter().segment(text)].length}{'\u00a0'}characters</span> : null}
    </div> : null}
    {item.offer?.state === 'sent' ? <div><Chip tone="success" tick>Sent to Orbit</Chip></div> : null}
    {offerError?.ok === false && item.offer?.state !== 'sent' ? <p className="st-error">Last send to Orbit failed: {offerError.error ?? 'try again'}</p> : null}
    {mayAct && (item.may_reply || (item.offer && item.offer.state !== 'sent')) ? <div className="st-inbox-actions">
      {item.may_reply ? <button className="st-button primary" type="button" disabled={busy || !text.trim() || blocking.length > 0} onClick={() => void send(false)}>Reply</button> : null}
      {item.offer && item.offer.state !== 'sent' ? <button className="st-button quiet" type="button" disabled={busy} onClick={() => void toOrbit()}>Send to Orbit</button> : null}
      {item.may_reply && account.network === 'x' ? <button className="st-button quiet st-inbox-ai" type="button" disabled={busy} onClick={() => void send(true)}>Draft with AI</button> : null}
    </div> : null}
    <Outcome message={note ?? message} />
  </article>
}
