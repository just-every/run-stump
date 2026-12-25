// Settings · Agents (U17, L15): connect an agent, and the company's agent policy, Pause and recent activity in the
// app shell, each a hairline panel with its disc. Every policy choice saves as it changes; Base's own /agents page
// sends here, and its approval pages stay where Base keeps them.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import type { Queue } from '../../../modules/agent-door/queue.ts'
import { HydrationUnit } from '../../../base/hydration/unit'
import { allowImports, credentials, explain, issueCredential, me, revokeCredential, type Credential } from '../../ui/api.ts'
import { Icon } from '../../ui/icons.tsx'
import { Outcome, PanelTitle, Saved, useLoaded, useRun, useSaved, when } from '../../ui/kit.tsx'
import { LastingYeses } from './LastingYeses.tsx'
import {
  ANSWERS, actionName, agentOverview, agentState, answerOf, approvals, classHelp, className, clearAnswers, decisionName, lastingYeses, markReview, narrower, outcomeWords,
  policyClasses, principal, readAnswers, requestAbout, reviews, saveAnswer, savePolicy, setPaused, toolTitles, turnImports, withAnswer,
  type ApprovalItem, type Disposition, type ImportState, type PolicyDocument, type QueuePage, type ReviewItem,
} from './policy.ts'

export function AgentsSettings() {
  const search = useRouterState({ select: state => state.location.searchStr })
  const { data, error, refresh } = useLoaded(async () => {
    const who = await me()
    // Base's state, policy and audit doors answer only the people who answer for agents; everyone else sees their own agents and approvals.
    const role = who.person.role, owner = role === 'owner', auditor = owner || role === 'admin' || role === 'editor'
    const [creds, state, overview, answers, waiting, toReview, titles, yeses] = await Promise.all([
      credentials(), auditor ? agentState() : Promise.resolve(null), auditor ? agentOverview() : Promise.resolve(null),
      owner ? readAnswers().then(answer => answer.answers) : Promise.resolve({} as Record<string, Disposition>),
      approvals(search), reviews(search), toolTitles(), owner ? lastingYeses() : Promise.resolve([]),
    ])
    return { search, me: who.person.id, owner, creds, state, overview, answers, waiting, toReview, titles, yeses, activity: overview?.recent ?? null }
  }, search)
  return <HydrationUnit>
    <section className="st-page st-agents" aria-labelledby="agents-title">
      <h1 id="agents-title" className="st-sr">Agents</h1>
      {error ? <p className="st-error">{error}</p> : null}
      <Connect items={data?.creds.items ?? null} owner={data?.owner ? data.me : null} refresh={refresh} />
      {data?.state ? <Policy owner={data.owner} state={data.state} document={data.overview?.document ?? null} stored={data.answers} refresh={refresh} /> : null}
      {data?.state ? <PausePanel owner={data.owner} paused={data.state.paused} complete={data.state.policy.complete} refresh={refresh} /> : null}
      {data?.overview?.imports ? <RecordsComingIn owner={data.owner} state={data.overview.imports} refresh={refresh} /> : null}
      {data?.search === search ? <Waiting key={search} approvals={data.waiting} reviews={data.toReview} titles={data.titles} refresh={refresh} /> : null}
      {data ? <LastingYeses items={data.yeses} refresh={refresh} /> : null}
      {data?.activity ? <section className="st-panel" aria-labelledby="activity-title">
        <PanelTitle icon="clock" id="activity-title">Recent activity</PanelTitle>
        {data.activity.length ? <ul className="st-list">{data.activity.map(row => <li className="st-row" key={row.id}>
          <div className="st-row-main">
            <div className="st-name">{row.approval ? <a href={`/agents/approvals/${encodeURIComponent(row.approval.id)}`}>{actionName(row.tool, data.titles)}</a> : actionName(row.tool, data.titles)}</div>
            <div className="st-meta">{row.agent.name} for {row.sponsor.name} · {outcomeWords(row)} · {when(row.at)}</div>
          </div>
        </li>)}</ul> : <p className="st-meta">No agent activity yet.</p>}
      </section> : null}
      {data?.overview?.week.counts.length ? <section className="st-panel" aria-labelledby="week-title">
        <PanelTitle icon="clock" id="week-title">This week</PanelTitle>
        <table className="st-table" aria-labelledby="week-title">
          <thead><tr><th scope="col">Kind of action</th><th scope="col">Handled</th><th scope="col">Calls</th></tr></thead>
          <tbody>{data.overview.week.counts.map(row => <tr key={`${row.class}:${row.decision}`}>
            <td><span className="st-name">{className(row.class)}</span></td><td className="st-meta">{decisionName(row.decision)}</td><td>{row.count}</td>
          </tr>)}</tbody>
        </table>
      </section> : null}
    </section>
  </HydrationUnit>
}

/** `owner` is the signed-in owner's id, null for anyone else: only the owner lets an agent import, and only one that acts for them. */
function Connect({ items, owner, refresh }: { items: Credential[] | null; owner: string | null; refresh(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null)
  const [copied, setCopied] = useState<{ text: string; error: boolean } | null>(null)
  async function copy(token: string) {
    try { await navigator.clipboard.writeText(token); setCopied({ text: 'Copied', error: false }) }
    catch { setCopied({ text: 'This browser did not allow copying. Select the token and copy it.', error: true }) }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, name = String(new FormData(form).get('name') ?? '')
    const result = await run(() => issueCredential(name))
    if (result) { setIssued({ name, token: result.token }); setCopied(null); form.reset(); await refresh() }
  }
  const live = items?.filter(item => !item.revoked_at) ?? []
  return <>
    {owner ? <section className="st-panel" aria-labelledby="own-agent-title">
      <div className="st-panel-head">
        <PanelTitle icon="key" id="own-agent-title">Your own agent</PanelTitle>
        <a className="st-button primary" href="/agents/keys">Let your own agent in</a>
      </div>
      <p className="st-meta">Make a key for the agent on your own computer. It looks only, or looks and works. You see every key there, with its last use, and stop it there. No Business account needed.</p>
    </section> : null}
    <form className="st-panel" onSubmit={submit} aria-labelledby="connect-title">
      <div className="st-panel-head"><PanelTitle icon="key" id="connect-title">Connect an agent</PanelTitle></div>
      <div className="st-form">
        <label className="st-field">Agent name<input name="name" required maxLength={80} placeholder="Release writer" autoComplete="off" /></label>
        <div><button className="st-button primary" type="submit" disabled={busy}><Icon name="key" />Create credential</button></div>
      </div>
      <p className="st-meta st-agents-note">{owner ? 'For jobs a key leaves out, such as team, app keys and imports. ' : ''}It acts for you, with exactly your role, under the company's policy below.</p>
      <Outcome message={message} />
      {issued ? <div className="st-panel side">
        <p className="st-name">Give this token to {issued.name}.</p>
        <p className="st-meta">It is shown once. Copy it now and hand it to the agent. If it is to bring in posts from another tool, press Allow imports beside its name as well. For the agent: it is the Bearer token for <code>POST /mcp</code>.</p>
        <div className="st-agents-token">
          <div className="st-secret">{issued.token}</div>
          <button className="st-button small" type="button" onClick={() => void copy(issued.token)}>Copy</button>
        </div>
        <Outcome message={copied} />
      </div> : null}
    </form>
    <section className="st-panel" aria-labelledby="connected-title">
      <div className="st-panel-head"><PanelTitle icon="people" id="connected-title">Connected agents</PanelTitle></div>
      {items && !live.length ? <p className="st-meta">{owner ? <>No agent has a credential from this page. <a href="/agents/keys">See the keys of your own agent</a>.</> : 'No agent acts for you yet.'}</p> : null}
      {live.length ? <table className="st-table" aria-labelledby="connected-title">
        <thead><tr><th scope="col">Name</th><th scope="col">Created</th><th scope="col"><span className="st-sr">Actions</span></th></tr></thead>
        <tbody>{live.map(item => <tr key={item.client_id}>
          <td><span className="st-name">{item.name}</span>{item.may_import ? <div className="st-meta">May move data in from another tool</div> : null}</td>
          <td className="st-meta">{when(item.created_at)}</td>
          <td>{owner === item.person_id ? <button className="st-button small" type="button" disabled={busy} onClick={() => void run(() => allowImports(item.client_id, !item.may_import),
            () => item.may_import ? `${item.name} can no longer import.` : `${item.name} can preview, apply and undo imports. Queued posts stay held until you confirm the old queue is empty.`).then(refresh)}>{item.may_import ? 'Stop imports' : 'Allow imports'}</button> : null} <button className="st-button danger small" type="button" disabled={busy} onClick={() => void run(() => revokeCredential(item.client_id), () => `${item.name} can no longer act.`).then(refresh)}>Revoke</button></td>
        </tr>)}</tbody>
      </table> : null}
    </section>
  </>
}

/**
 * What agents may do, one answer per kind of action. Each answer saves as it changes (L15): Stump keeps the answers given so far,
 * agents wait until every kind has one, and the last answer sends the whole policy to Base. A complete policy changes in Base directly.
 */
function Policy({ owner, state, document, stored, refresh }: { owner: boolean; state: Awaited<ReturnType<typeof agentState>>; document: PolicyDocument | null
  stored: Record<string, Disposition>; refresh(): Promise<void> }) {
  const [pending, setPending] = useState<Record<string, Disposition>>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { shown, saved } = useSaved()
  const classes = policyClasses(document, [...state.policy.unanswered, ...Object.keys(stored)])
  const answer = (cls: string) => pending[cls] ?? stored[cls] ?? answerOf(document, cls)
  const left = classes.filter(cls => !answer(cls)).length
  const business = state.policy.source === 'business'
  const inBase = state.policy.complete && !Object.keys(stored).length
  async function choose(cls: string, value: Disposition) {
    const next = { ...pending, [cls]: value }
    setPending(next); setFailure(null); setBusy(true)
    try {
      const answers = { ...stored, ...next }
      // A complete policy changes in Base at once; until then each answer waits in Stump, and the last one sends them all.
      if (!inBase) await saveAnswer(cls, value)
      if (classes.every(item => answers[item] ?? answerOf(document, item))) {
        await savePolicy(withAnswer(document, answers))
        if (!inBase) await clearAnswers()
      }
      saved(); await refresh(); setPending({})
    } catch (cause) { setFailure(explain(cause)) }
    finally { setBusy(false) }
  }
  return <section className="st-panel st-agents-policy" aria-labelledby="policy-title">
    <div className="st-panel-head">
      <PanelTitle icon="list" id="policy-title">What agents may do</PanelTitle>
      <Saved shown={shown && !busy} />
    </div>
    <div className="st-agents-sub">
      <p className="st-meta">{business ? 'Managed in Business.' : left ? `${classes.length - left} of ${classes.length} answered · agents start once every kind has an answer` : `All ${classes.length} answered · each change applies at once`}</p>
      {owner && !business ? <p className="st-meta">A new Ask first answer goes to the owner, who has 30 days to answer. Drafting through the company's AI provider counts as Sending outside the company.</p> : null}
    </div>
    <ul className="st-list">{classes.map(cls => {
      const value = answer(cls)
      return <li className="st-row" key={cls}>
        <div className="st-row-main"><div className="st-name" id={`class-${cls}`}>{className(cls)}</div><div className="st-meta">{classHelp(cls)}</div></div>
        {owner && !business
          ? <select className="st-select" aria-labelledby={`class-${cls}`} value={value} disabled={busy} onChange={event => event.target.value && void choose(cls, event.target.value as Disposition)}>
            {value ? null : <option value="">Choose an answer</option>}
            {(Object.keys(ANSWERS) as Disposition[]).map(item => <option key={item} value={item}>{ANSWERS[item]}</option>)}
          </select>
          : <span className="st-agents-answer">{value ? ANSWERS[value] : 'Not answered'}</span>}
      </li>
    })}</ul>
    {narrower(document) ? <p className="st-meta">The policy also has {narrower(document)} narrower {narrower(document) === 1 ? 'rule' : 'rules'} for particular agents or amounts.</p> : null}
    {failure ? <p className="st-error" role="alert">{failure}</p> : null}
    {owner && !business ? <PolicyDocumentEditor document={document} stored={stored} refresh={refresh} /> : null}
  </section>
}

/**
 * The whole policy document, for rules the answers above cannot say: reviewers, approvers, waits and narrower rules for particular
 * agents or amounts. It shows the answers Stump is still holding, so every answer given is in it. It saves as you go (L15): leaving
 * the field saves text that parses, and text that does not stays as typed with the reason beside it.
 */
function PolicyDocumentEditor({ document: policy, stored, refresh }: { document: PolicyDocument | null; stored: Record<string, Disposition>; refresh(): Promise<void> }) {
  const text = JSON.stringify(withAnswer(policy, stored), null, 2)
  const [draft, setDraft] = useState(text)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const { shown, saved } = useSaved()
  // A refresh shows the document as it now stands, unless the owner is in the middle of editing it.
  useEffect(() => { if (document.activeElement !== field.current) setDraft(text) }, [text])
  async function save() {
    if (draft === text) return
    try { JSON.parse(draft) } catch { setFailure('This is not valid JSON, so it is not saved. Your text stays as you typed it.'); return }
    setBusy(true); setFailure(null)
    try {
      // Send the original JSON so the server can check sub-millionth digits.
      await savePolicy(draft)
      // The whole document replaces any answers still waiting in Stump.
      if (Object.keys(stored).length) await clearAnswers()
      saved(); await refresh()
    } catch (cause) { setFailure(explain(cause)) }
    finally { setBusy(false) }
  }
  return <details className="st-agents-document">
    <summary><Icon name="chevronRight" />Edit policy document<Saved shown={shown && !busy} /></summary>
    <textarea ref={field} className="st-input st-agents-json" aria-label="Policy document" value={draft} rows={16} spellCheck={false} aria-invalid={failure ? true : undefined}
      onChange={event => { setDraft(event.target.value); setFailure(null) }} onBlur={() => void save()} />
    {failure ? <p className="st-error" role="alert">{failure}</p> : null}
  </details>
}

/** Pause for agents that are on. Until every kind of action has an answer no agent runs, so the panel says that and offers no Pause. */
function PausePanel({ owner, paused, complete, refresh }: { owner: boolean; paused: { business: boolean; local: boolean }; complete: boolean; refresh(): Promise<void> }) {
  const { busy, message, run } = useRun()
  const off = paused.business || paused.local
  const waiting = !complete && !off
  return <section className="st-panel" aria-labelledby="agents-pause-title">
    <div className="st-panel-head">
      <PanelTitle icon="pause" id="agents-pause-title">Pause agents</PanelTitle>
      {owner && !waiting ? <button className={paused.local ? 'st-button primary' : 'st-button'} type="button" disabled={busy}
        onClick={() => void run(() => setPaused(!paused.local), () => paused.local ? 'Agents are on again.' : 'Agents are paused.').then(refresh)}>{paused.local ? 'Resume agents' : 'Pause agents'}</button> : null}
    </div>
    <p className="st-meta" data-agents-state>{waiting ? 'Agents start once every kind above has an answer.' : off ? 'Agents are paused. Every agent call waits until they resume.' : 'Agents are on. Pausing stops every agent call at once; people keep working.'}{paused.business ? ' Paused in Business.' : ''}</p>
    <Outcome message={message} />
  </section>
}

const RECORDS_IN: Record<ImportState, string> = {
  open: 'Agents can bring records in from another tool. Each import still asks first where your answers above say so, and an agent with its own key also needs “Allow imports” beside it.',
  off: 'Agents cannot bring records in. An earlier import can still be undone.',
  paused: 'Agents are paused, so no records come in until they resume.',
  ended: 'The link to your Business ended, so no records come in. The owner can turn this on again for Stump’s own agents.',
  deployment: 'Turned off where this Stump is deployed.',
}
/** The owner's switch for every agent's imports, in a Stump linked to a Business. */
function RecordsComingIn({ owner, state, refresh }: { owner: boolean; state: ImportState; refresh(): Promise<void> }) {
  const { busy, message, run } = useRun(), on = state === 'off' || state === 'ended'
  return <section className="st-panel" aria-labelledby="agents-imports-title">
    <div className="st-panel-head">
      <PanelTitle icon="arrows" id="agents-imports-title">Records coming in</PanelTitle>
      {owner && state !== 'deployment' ? <button className="st-button" type="button" disabled={busy}
        onClick={() => void run(() => turnImports(on), () => on ? 'Imports are on.' : 'Imports are off.').then(refresh)}>{on ? 'Turn on' : 'Turn off'}</button> : null}
    </div>
    <p className="st-meta" data-imports={state}>{RECORDS_IN[state]}</p>
    <Outcome message={message} />
  </section>
}

function QueueLinks({ queue, page }: { queue: Queue; page: QueuePage<unknown> }) {
  if (!page.paged && !page.next) return null
  const position = (after?: number) => (previous: Record<string, unknown>) => ({ ...previous, [queue + 'After']: after })
  return <nav className="st-actions" aria-label={`Browse ${queue}`}>
    {!page.items.length ? <span className="st-meta">No pending {queue} on this page.</span> : null}
    {page.paged ? <Link className="st-button small" to="/app/settings/agents" search={position()} resetScroll={false}>Newest {queue}</Link> : null}
    {page.next ? <Link className="st-button small" to="/app/settings/agents" search={position(page.next)} resetScroll={false}>Older {queue}</Link> : null}
  </nav>
}

function Waiting({ approvals: asks, reviews: marks, titles, refresh }: { approvals: QueuePage<ApprovalItem>; reviews: QueuePage<ReviewItem>; titles: Record<string, string>; refresh(): Promise<void> }) {
  const { busy, message, run } = useRun()
  if (![asks, marks].some(page => page.items.length || page.paged || page.next)) return null
  return <section className="st-panel" aria-labelledby="agents-waiting-title">
    <PanelTitle icon="check" id="agents-waiting-title">Waiting for you</PanelTitle>
    <ul className="st-list">
      {asks.items.map(item => <li className="st-row" key={item.id}>
        <div className="st-row-main"><div className="st-name">{actionName(item.tool, titles)}</div>
          {requestAbout(item) ? <div className="st-meta">{requestAbout(item)}</div> : null}
          <div className="st-meta">{principal(item.prepared_by.agent)} for {principal(item.prepared_by.for)} · expires {when(item.expires_at)}</div></div>
        <a className="st-button small" href={`/agents/approvals/${encodeURIComponent(item.id)}`}>Open</a>
      </li>)}
    </ul>
    <QueueLinks queue="approvals" page={asks} />
    <ul className="st-list">
      {marks.items.map(item => <li className="st-row" key={item.id}>
        <div className="st-row-main"><div className="st-name">{actionName(item.tool, titles)}{item.state === 'flagged' ? ' · Flagged' : ''}</div>
          <div className="st-meta">{principal(item.prepared_by.agent)} for {principal(item.prepared_by.for)} · done, to review</div></div>
        <div className="st-actions">
          <button className="st-button small primary" type="button" disabled={busy} onClick={() => void run(() => markReview(item.id, 'reviewed'), () => 'Marked reviewed.').then(refresh)}>Mark reviewed</button>
          {item.state === 'flagged' ? null : <button className="st-button small" type="button" disabled={busy} onClick={() => void run(() => markReview(item.id, 'flag'), () => 'Flagged.').then(refresh)}>Flag</button>}
        </div>
      </li>)}
    </ul>
    <QueueLinks queue="reviews" page={marks} />
    <Outcome message={message} />
  </section>
}
