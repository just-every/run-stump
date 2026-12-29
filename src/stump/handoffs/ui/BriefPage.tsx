import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { HydrationUnit } from '../../../base/hydration/unit'
import { me, runAction } from '../../ui/api.ts'
import { Chip, Disc, Outcome, pageName, proofText, useLoaded, useRun } from '../../ui/kit.tsx'
import { extractUrls } from '../../lib/text/index.ts'
import type { LedgerEntry } from '../../ledger/entry.ts'
import type { FindingView } from '../../watches/ui-types.ts'
import { Icon, type IconName } from '../../ui/icons.tsx'
import type { HandoffDetail } from '../view.ts'
import { handoffStyles } from './styles.ts'
import { briefTitle, dayOf, dueLine, LAPSE_AT, limitLine, ruleLines, say, STATE, type Handoff } from './words.ts'

const key = () => crypto.randomUUID()

/** Runs one action at a time and keeps its outcome in plain words that name what a refusal names. */
function useAct() {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  async function act<T>(work: () => Promise<T>, done: string): Promise<T | undefined> {
    setBusy(true); setMessage(null)
    try { const value = await work(); setMessage({ text: done, error: false }); return value }
    catch (cause) { setMessage({ text: say(cause), error: true }); return undefined }
    finally { setBusy(false) }
  }
  return { busy, message, act, setMessage }
}

/** The disclosure's shield, drawn like the kit's line icons (the kit has no shield). */
const Shield = () => <span className="st-disc" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
  <path d="M12 3.5 5 6.2v5.3c0 4.3 2.9 7.6 7 9 4.1-1.4 7-4.7 7-9V6.2z" /><path d="m9 12 2.2 2.2L15.5 10" /></svg></span>

/** One side panel: a heading with its disc at 1440, a row that opens at 390. */
function Side({ icon, title, children }: { icon: IconName | 'shield'; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false), id = `ho-${title.toLowerCase().replace(/\W+/g, '-')}`
  const disc = icon === 'shield' ? <Shield /> : <Disc icon={icon} />
  return <section className={`st-ho-card${open ? ' open' : ''}`} aria-labelledby={id}>
    <button className="st-ho-toggle" type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(!open)}>
      {disc}{title}<span className="st-ho-chevron" aria-hidden="true"><Icon name="chevronRight" /></span></button>
    <h2 className="st-panel-title" id={id}>{disc}{title}</h2>
    <div className="st-ho-body" id={`${id}-body`}>{children}</div>
  </section>
}

/** A hand-off's brief (SPEC §4.2): the draft or talking points first, then the rules with their sources, why it fits, the facts and the disclosure. */
export function BriefPage({ handoffId }: { handoffId: string }) {
  const { data, error, refresh, setData } = useLoaded(async () => {
    const [who, handoff] = await Promise.all([me(), runAction<HandoffDetail>('stump.handoffs.manage', { action: 'get', handoff_id: handoffId })])
    return { who, handoff }
  })
  const handoff = data?.handoff
  const mine = !!handoff && handoff.person_id === data.who.person.id
  function update(next: HandoffDetail) {
    setData(current => current && current.handoff.revision <= next.revision ? { ...current, handoff: next } : current)
  }
  return <HydrationUnit>
    <style>{handoffStyles}</style>
    <section className="st-page st-handoffs" aria-labelledby="brief-title">
      <Link className="st-back" to="/app/handoffs">← Hand-offs</Link>
      {error ? <p className="st-error" role="alert">{error}</p> : null}
      {handoff && !error ? <>
        <header className="st-ho-head">
          <h1 id="brief-title">{briefTitle(handoff)}</h1>
          <p className="st-ho-sub">
            <span>{handoff.state === 'posted' ? handoff.posted_at ? `Posted ${dayOf(handoff.posted_at)}` : 'Post recorded' : dueLine(handoff.due_at)} · {handoff.person_name}</span>
            {/* Posted says itself once, in the line before it: the notice under it carries the link, with no second "Posted". */}
            {handoff.state !== 'open' && handoff.state !== 'posted' ? <Chip tone={STATE[handoff.state]!.tone} tick={STATE[handoff.state]!.tick}>{STATE[handoff.state]!.label}</Chip> : null}
          </p>
          {handoff.item_id ? <div className="st-meta" style={{ overflowWrap: 'anywhere' }}>
            Draft {handoff.item_id}{handoff.item_revision ? ` · Revision ${handoff.item_revision}` : ''}
            {data.who.person.role !== 'poster' ? <> · <Link to="/app/compose" search={{ item: handoff.item_id }}>Open in Compose</Link></> : null}
          </div> : null}
        </header>
        {['open', 'join_first', 'held'].includes(handoff.state) ? <PostingStep handoff={handoff} /> : null}
        <Notice handoff={handoff} mine={mine} onChanged={refresh} />
        <div className="st-ho-grid">
          <Work handoff={handoff} mine={mine} viewer={data.who.person.id} editor={['owner', 'admin', 'editor'].includes(data.who.person.role)} onChanged={refresh} onRead={update} />
          <div className="st-ho-side">
            <Side icon="ledger" title="Rules">
              {ruleLines(handoff.rules).map(line => <div className="st-ho-rule" key={line.key}>
                <span>{line.text}</span>
                <span className="st-ho-rule-source">{line.rule.sourced && line.rule.source_url
                  ? <><a href={line.rule.source_url} target="_blank" rel="noreferrer noopener">source</a> · read {dayOf(`${line.rule.read_at}T12:00:00Z`)}</>
                  : <Chip tone="held">unsourced</Chip>}</span>
              </div>)}
              {/* The company's own limit for the venue, shared by everyone who posts there. */}
              {handoff.venue.shared_limit ? <div className="st-ho-rule"><span>{limitLine(handoff.venue.shared_limit)}</span></div> : null}
            </Side>
            {handoff.why ? <Side icon="check" title="Why it fits"><p>{handoff.why}</p></Side> : null}
            <Side icon="ledger" title="Facts">
              {handoff.facts.length ? handoff.facts.map(fact => <p className="st-ho-fact" key={fact.claim_id}>{fact.text}<FactProof proof={fact.proof} /></p>)
                : <p className="st-ho-proof">No current claims with proof for this product.</p>}
            </Side>
            <Side icon="shield" title="Disclosure"><p>{handoff.disclosure_line}</p></Side>
          </div>
        </div>
        {handoff.show_hn && handoff.state === 'posted' ? <ShowHnComments handoffId={handoff.id} mine={mine} /> : null}
      </> : null}
    </section>
  </HydrationUnit>
}

function ShowHnComments({ handoffId, mine }: { handoffId: string; mine: boolean }) {
  const { data, error, refresh } = useLoaded(() => runAction<{ watch_id: string | null; last_error: string | null; items: FindingView[] }>(
    'stump.launches.kit', { action: 'comments', handoff_id: handoffId }))
  const watchId = data?.watch_id
  const { busy, message, run } = useRun()
  async function check(watchId: string) {
    await run(async () => {
      await runAction('stump.watches.manage', { action: 'poll', watch_id: watchId, idempotency_key: key() })
      await refresh()
    })
  }
  return <section className="st-ho-card st-ho-comments" aria-labelledby="show-hn-comments">
    <div className="st-card-head">
      <h2 id="show-hn-comments" className="st-panel-title"><Disc icon="ledger" />Show HN comments</h2>
      {mine && watchId ? <button className="st-button" type="button" disabled={busy} onClick={() => void check(watchId)}>{busy ? 'Checking…' : 'Check for comments'}</button> : null}
    </div>
    <Outcome message={message} />
    {error || data?.last_error ? <p className="st-error" role="alert">{error ?? data?.last_error}</p> : null}
    {data && !data.items.length && !data.last_error ? <p className="st-meta">No comments yet. Stump checks the story automatically.</p> : null}
    {data?.items.length ? <ul className="st-ho-points">{data.items.map(comment => <li key={comment.id}>
      <p><strong>{comment.author}</strong> · <a href={comment.url} target="_blank" rel="noreferrer noopener">Reply on Hacker News ↗</a></p>
      {comment.excerpts.map(excerpt => <p key={excerpt}>{excerpt}</p>)}
    </li>)}</ul> : null}
  </section>
}

function PostingStep({ handoff }: { handoff: HandoffDetail }) {
  const { step, state } = handoff
  const opening = handoff.hold?.next_open_at ?? handoff.next_open_at
  const action = state === 'join_first' ? `Join ${handoff.venue.name} with your own account`
    : handoff.show_hn ? 'Submit the Show HN as its maker'
    : handoff.thread_url ? 'Reply in the assigned thread' : 'Post in the assigned venue'
  return <section className="st-ho-card st-ho-step" aria-labelledby="posting-step">
    <h2 id="posting-step">{state === 'held' ? 'Posting step on hold' : 'Posting step'}</h2>
    {handoff.withdrawal ? <p>Do not post from this hand-off.</p>
      : <p>{action}{state !== 'join_first' && !handoff.show_hn && handoff.own_words_required ? ' in your own words' : ''}.</p>}
    <dl>
      <div><dt>Reason</dt><dd>{step.requirement?.reason ?? 'No member-only posting rule is recorded.'}
        {step.requirement?.source_url ? <>
          {' '}<a href={step.requirement.source_url} target="_blank" rel="noreferrer noopener">Read the rule ↗</a>
          {step.requirement.read_at ? <> · Checked <time dateTime={step.requirement.read_at}>{step.requirement.read_at}</time></> : null}
        </> : step.requirement && !step.may_post ? ' Source needed.' : null}
      </dd></div>
      <div><dt>Target</dt><dd>{handoff.venue.name}{step.target ? <> · {step.target}</> : null}</dd></div>
      <div><dt>Account</dt><dd>{handoff.person_name}{step.account_handle ? ` · ${step.account_handle}` : ' · No venue handle recorded'}</dd></div>
      {handoff.campaign ? <div><dt>Campaign</dt><dd>{handoff.campaign}</dd></div> : null}
      {opening || handoff.due_at ? <div><dt>Window</dt><dd>
        {opening ? <><span>Next opening </span><WindowTime iso={opening} /></> : null}
        {opening && handoff.due_at ? ' · ' : null}
        {handoff.due_at ? <><span>Due </span><WindowTime iso={handoff.due_at} /></> : null}
      </dd></div> : null}
    </dl>
  </section>
}

function WindowTime({ iso }: { iso: string }) {
  const date = new Date(iso)
  return <time dateTime={iso}>{new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(date)}</time>
}

function FactProof({ proof }: { proof: unknown }) {
  const value = proof && typeof proof === 'object' ? proof as { text?: string; document?: string; url?: string } : null
  const { url, words } = typeof proof === 'string' ? proofText(proof) : { url: value?.url, words: value?.text ?? value?.document }
  const link = url && /^https?:\/\//i.test(url) ? url : null
  return words || link ? <span className="st-ho-proof"> ({link
    ? <a href={link} target="_blank" rel="noreferrer noopener">{words || pageName(link)}</a>
    : words})</span> : null
}

/** What the person needs to know before the draft: join first, a hold and its review date, or that it is posted. */
function Notice({ handoff, mine, onChanged }: { handoff: Handoff; mine: boolean; onChanged(): void }) {
  const { busy, message, act } = useAct()
  if (handoff.state === 'join_first') return <div className="st-ho-notice" role="note">
    <h2>Join {handoff.venue.name} first</h2>
    <ol>{handoff.join_steps.map(step => <li key={step}>{step}</li>)}</ol>
  </div>
  if (handoff.state === 'held' && handoff.hold) return <div className="st-ho-notice held" role="note">
    <h2>Held</h2>
    <p>{handoff.hold.kind === 'rule' ? handoff.hold.reason : `${handoff.hold.by_name ?? 'Someone'}${handoff.hold.agent ? ` (${handoff.hold.agent.name})` : ''}: ${handoff.hold.reason}`}</p>
    {handoff.hold.source_url ? <p><a href={handoff.hold.source_url} target="_blank" rel="noreferrer noopener">{handoff.hold.rule === 'show_hn_try_it' ? 'Show HN rules' : 'Read the rule'} ↗</a></p> : null}
    {handoff.hold.review_at ? <p>{LAPSE_AT[handoff.lapse ?? 'expire']} {dueLine(handoff.hold.review_at).replace(/^Due /, '')}.</p> : null}
    {handoff.hold.next_open_at ? <p>{handoff.venue.name} next has room {dayOf(handoff.hold.next_open_at)}.</p> : null}
    {handoff.hold.kind === 'person' ? <div className="st-actions">
      <button className="st-button" type="button" disabled={busy} onClick={() => void act(() => runAction('stump.handoffs.manage', { action: 'release', handoff_id: handoff.id, idempotency_key: key(), expected_revision: handoff.revision }), 'Back in the queue.').then(done => { if (done) onChanged() })}>Release</button>
    </div> : null}
    <Outcome message={message} />
  </div>
  if (handoff.state === 'posted') return <div className="st-ho-notice" role="note">
    <p><a href={handoff.url!} target="_blank" rel="noreferrer noopener">{handoff.url!.replace(/^https?:\/\/(www\.)?/, '')}</a> · {handoff.confirmation === 'network' ? 'checked with the network' : `confirmed by ${mine ? 'you' : handoff.person_name}`} · on the <a href={`/app/ledger?entry=${encodeURIComponent(handoff.ledger_id ?? '')}`}>ledger</a></p>
  </div>
  if (handoff.state === 'skipped' || handoff.state === 'expired') {
    const last = [...handoff.history].reverse().find(entry => entry.to === handoff.state)
    // The state is on the chip above; the notice gives the reason, when one was given.
    return last?.detail.reason ? <div className="st-ho-notice" role="note"><p>{String(last.detail.reason)}</p></div> : null
  }
  return null
}

/**
 * Whether a draft already carries this hand-off's tagged link: a link in it with the same utm_content. The brief then offers
 * no second link beside it; a draft without one, or talking points, keep the link field to paste from.
 */
function carriesLink(text: string, link: string): boolean {
  const tag = new URL(link).searchParams.get('utm_content')
  return extractUrls(text, { bare: false }).some(match => {
    try { return new URL(match.url).searchParams.get('utm_content') === tag } catch { return false }
  })
}

/** The draft (or talking points and the person's own words), copy and open, then paste the link back. */
/**
 * Whose words the draft is: "In Maya's voice" only when it was written through the AI provider with her voice guide; any other
 * draft names who wrote it ("Written by Dana laptop agent for Dana Reyes", "Written by you").
 */
function draftedBy(handoff: Handoff, viewer: string): string {
  const drafted = handoff.drafted
  if (!drafted) return ''
  if (drafted.in_voice) return `In ${(handoff.person_name ?? '').split(/\s+/)[0] || 'their'}'s voice`
  const yours = drafted.by.person_id === viewer, person = yours ? 'you' : drafted.by.name ?? 'someone who left'
  const who = handoff.agent ? yours ? `your agent, ${handoff.agent.name}` : `${handoff.agent.name} for ${person}` : person
  // A saved draft already existed when the preparer handed it off.
  if (handoff.history.some(entry => entry.action === 'prepared' && (entry.detail.item_revision || entry.detail.answer_review_id))) {
    return `Hand-off prepared by ${who}`
  }
  return drafted.ai ? `AI draft, prepared by ${who}` : `Written by ${who}`
}

function Work({ handoff, mine, viewer, editor, onChanged, onRead }: {
  handoff: HandoffDetail; mine: boolean; viewer: string; editor: boolean; onChanged(): void; onRead(handoff: HandoffDetail): void
}) {
  const [draft, setDraft] = useState(handoff.draft_text ?? ''), [own, setOwn] = useState(''), [url, setUrl] = useState(''), [attest, setAttest] = useState(false)
  const [skipping, setSkipping] = useState(false), [reason, setReason] = useState('')
  const { busy, message, act, setMessage } = useAct()
  useEffect(() => { setDraft(handoff.draft_text ?? '') }, [handoff.draft_text])
  const late = mine && ['held', 'expired', 'skipped'].includes(handoff.state)
  const recorded = useLoaded(() => handoff.ledger_id
    ? runAction<LedgerEntry>('stump.ledger.search', { action: 'get', entry_id: handoff.ledger_id })
    : Promise.resolve(null), handoff.ledger_id ?? '')
  const canAmend = mine && recorded.data?.state === 'posted' && ['unknown', 'person'].includes(recorded.data.handoff_proof?.text.source ?? '')
  const open = handoff.state === 'open' && !handoff.withdrawal, working = ['open', 'join_first', 'held'].includes(handoff.state) && (mine || editor)
  const field = useRef<HTMLTextAreaElement>(null)
  const dirty = draft !== (handoff.draft_text ?? '')
  const mayPost = mine && working && handoff.step.may_post
  const checked = mayPost && !dirty && !busy && handoff.checked_revision !== null
  const canOpenTarget = handoff.draft_text === null ? mayPost : checked
  // The tagged link shows on its own only when the text to copy does not already hold it.
  const share = canOpenTarget && handoff.link && !(handoff.draft_text !== null && carriesLink(draft, handoff.link)) ? handoff.link : null

  async function save() {
    if (busy || !dirty || !draft.trim()) return
    const saved = await act(() => runAction<HandoffDetail>('stump.handoffs.manage', {
      action: 'edit', handoff_id: handoff.id, draft_text: draft, idempotency_key: key(), expected_revision: handoff.revision,
    }), 'Draft saved.')
    if (saved) {
      setDraft(saved.draft_text ?? '')
      onRead(saved)
    } else onChanged()
  }
  async function checkedText() {
    const latest = await runAction<HandoffDetail>('stump.handoffs.manage', { action: 'get', handoff_id: handoff.id })
    onRead(latest)
    return latest.revision === handoff.revision && latest.checked_revision === handoff.checked_revision
      && latest.draft_text === draft && field.current?.value === draft ? draft : null
  }
  const changedMessage = { text: 'The hand-off changed. Review the latest draft.', error: true }
  async function selectChecked() {
    if (!checked) return
    try {
      if (!await checkedText()) { setMessage(changedMessage); return }
      field.current?.focus()
      field.current?.select()
    } catch (cause) {
      onRead({ ...handoff, checked_revision: null })
      setMessage({ text: say(cause), error: true })
    }
  }
  async function copyChecked() {
    if (!checked) return
    let outcome = { text: 'Could not copy. Use Select checked text to copy it yourself.', error: true }
    try {
      // The clipboard write starts in the user gesture, and receives text only after the server rechecks the draft.
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Clipboard unavailable')
      const payload = checkedText().then(text => {
        if (text !== null) return new Blob([text], { type: 'text/plain' })
        outcome = changedMessage
        throw new Error(outcome.text)
      }, cause => {
        onRead({ ...handoff, checked_revision: null })
        outcome = { text: say(cause), error: true }
        throw cause
      })
      // The browser may refuse clipboard access before it asks for the payload.
      void payload.catch(() => {})
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': payload })])
      outcome = { text: 'Checked text copied.', error: false }
    } catch { /* The outcome names the copy or check failure. */ }
    setMessage(outcome)
  }
  async function copy(value: string, done = 'Copied') {
    try { await navigator.clipboard.writeText(value); setMessage({ text: done, error: false }) }
    catch { setMessage({ text: 'Select the text and copy it.', error: true }) }
  }
  async function recordLink(event?: FormEvent) {
    event?.preventDefault()
    const link = canAmend ? handoff.url ?? '' : url.trim()
    if (!link) { setMessage({ text: 'Paste the link to your post first.', error: true }); return }
    const done = await act(() => runAction('stump.handoffs.check_link', { action: 'record', handoff_id: handoff.id, url: link, idempotency_key: key(),
      ...(own.trim() ? { own_words: own } : {}), ...(late ? { late_evidence: true } : {}),
      ...(handoff.attestation_required ? { attest_own_words: attest } : {}) }), 'Recorded. It is on the ledger.')
    if (done) { setOwn(''); void recorded.refresh(); onChanged() }
  }
  async function skip(event: FormEvent) {
    event.preventDefault()
    const done = await act(() => runAction('stump.handoffs.manage', { action: 'skip', handoff_id: handoff.id, reason: reason.trim(), idempotency_key: key(), expected_revision: handoff.revision }), 'Skipped.')
    if (done) { setSkipping(false); onChanged() }
  }

  const copyButton = handoff.show_hn || handoff.withdrawal ? null : handoff.draft_text === null
    ? <button className="st-button primary st-ho-copy" type="button" onClick={() => void copy(own)} disabled={!mayPost || !own.trim()}>Copy your words</button>
    : <button className="st-button primary st-ho-copy" type="button" onClick={() => void copyChecked()} disabled={!checked}>Copy checked text</button>
  return <section className={open && mine && working ? 'st-ho-card st-ho-barred' : 'st-ho-card'} aria-labelledby="draft-title">
    {handoff.withdrawal ? <>
      <h2 className="st-panel-title" id="draft-title"><Disc icon="pause" />Draft withdrawn</h2>
      {handoff.hold?.reason !== handoff.withdrawal ? <p>{handoff.withdrawal}</p> : null}
      {working ? <p>{mine ? 'If you already posted, record the link below.' : 'Ask the member to record the link if they already posted.'}
        {' '}Only skip with a reason once you know nothing went out. The saved draft stays in Compose.</p> : null}
    </> : handoff.draft_text !== null ? <>
      <h2 className="st-panel-title" id="draft-title"><Disc icon="pencil" />Draft</h2>
      <p className="st-ho-voice">{draftedBy(handoff, viewer)}</p>
      {working && handoff.history.some(entry => entry.action === 'prepared' && entry.detail.tone_reviewed)
        ? <p className="st-note">Tone cleared for revision {handoff.item_revision}. Editing saves a new revision in Compose and withdraws this hand-off for another review.</p> : null}
      {/* Only the person who posts it (or an editor) works on the draft; once posted, skipped or expired it reads as the text it is. */}
      {working ? <textarea ref={field} className="st-ho-draft" aria-labelledby="draft-title" value={draft} readOnly={busy}
          onChange={event => { setDraft(event.target.value); setMessage(null) }} onBlur={() => void save()} />
        : <div className="st-ho-words"><p>{handoff.draft_text}</p></div>}
    </> : <>
      <h2 className="st-panel-title" id="draft-title"><Disc icon="pencil" />{handoff.show_hn ? 'Launch brief' : 'Talking points'}</h2>
      {handoff.show_hn ? <>
        <p><a href={handoff.show_hn.demo_url} target="_blank" rel="noreferrer noopener">{handoff.show_hn.destination === 'try' ? 'Open demo ↗' : 'Open destination ↗'}</a> · <a href="https://news.ycombinator.com/showhn.html" target="_blank" rel="noreferrer noopener">Show HN rules ↗</a></p>
        {working ? <p className="st-ho-voice">Link to the demo and say how you’re connected in the title or body of the post. Write it in your own words and submit it from your Hacker News account.</p> : null}
      </> : <>
        <p className="st-ho-voice">{handoff.attestation_required ? 'Use your own words and confirm them when you record the post (D-8).'
          : handoff.rules.ai_text?.value === 'banned' ? `${handoff.venue.name} takes no AI-written text.` : 'Write from these talking points and facts.'}</p>
        <ul className="st-ho-points">{handoff.talking_points.map(point => <li key={point}>{point}</li>)}</ul>
      </>}
      {working && !handoff.show_hn ? <label className="st-field">Your own words
        <textarea className="st-ho-draft" value={own} onChange={event => setOwn(event.target.value)} placeholder="Write what you will post." style={{ minHeight: 160 }} /></label>
        // Once posted, the words that went out, as the poster recorded them.
        : handoff.own_words ? <div className="st-ho-words"><h3>{mine ? 'Your own words' : `${(handoff.person_name ?? '').split(/\s+/)[0] || 'Their'}'s own words`}</h3><p>{handoff.own_words}</p></div> : null}
    </>}
    {/* The product's link tagged for this hand-off: pasted into the post, the signups it brings join to it on the ledger. */}
    {share ? <div className="st-ho-share">
      <input readOnly aria-label="Your link" value={share} onFocus={event => event.currentTarget.select()} />
      <button className="st-button" type="button" onClick={() => void copy(share, 'Link copied')}>Copy link</button>
    </div> : null}
    {working ? <>
      {mine && handoff.draft_text !== null ? <p className="st-meta" role="status">{dirty ? 'Leave the draft field to save and check your edits.'
        : checked ? `Checked draft revision ${handoff.checked_revision}` : 'Checked text unavailable. Use only the current checked pack for posting.'}</p> : null}
      {checked && handoff.media.length ? <>
        <h3>Attachments</h3>
        <ol className="st-ho-points">
          {handoff.media.map(asset => <li key={asset.id}>
            <a download href={`/app/api/handoffs/${handoff.id}/assets/${asset.id}?brief=${handoff.revision}&item=${handoff.checked_revision}`}>{asset.name}</a>
            <div className="st-meta">Alt text · {asset.alt}</div>
          </li>)}
        </ol>
      </> : null}
      {mine && !handoff.withdrawal ? <div className="st-ho-buttons">
        {copyButton}
        {handoff.draft_text !== null ? <button className="st-button" type="button" onClick={() => void selectChecked()} disabled={!checked}>Select checked text</button> : null}
        {canOpenTarget && handoff.step.target ? <a className="st-button outline" href={handoff.step.target} target="_blank" rel="noreferrer noopener">
          {handoff.show_hn ? 'Submit on Hacker News ↗' : handoff.thread_url ? 'Open thread ↗' : 'Open venue ↗'}
        </a> : null}
      </div> : null}
      {open && mine && handoff.draft_text !== null ? <details>
        <summary>Supply the words you actually posted</summary>
        <label className="st-field">Posted wording<textarea value={own} onChange={event => setOwn(event.target.value)} /></label>
      </details> : null}
      {open && mine ? <form className="st-ho-link" onSubmit={recordLink}>
        <input type="url" inputMode="url" aria-label="Paste the link" placeholder="Paste the link" value={url} onChange={event => setUrl(event.target.value)} />
        <button className="st-button primary" type="submit" disabled={busy}>Record the link</button>
        {!skipping ? <button className="st-ho-quiet" type="button" onClick={() => setSkipping(true)}>Skip</button> : null}
      </form> : null}
      {open && mine && handoff.attestation_required ? <label className="st-ho-attest"><input type="checkbox" checked={attest} onChange={event => setAttest(event.target.checked)} />These are my own words.</label> : null}
      {!(open && mine) && !skipping ? <div className="st-ho-link"><button className="st-ho-quiet" type="button" onClick={() => setSkipping(true)}>Skip</button></div> : null}
      {skipping ? <form className="st-ho-skip" onSubmit={skip}>
        <label className="st-field">Why skip it<input value={reason} required maxLength={500} onChange={event => setReason(event.target.value)} /></label>
        <div className="st-actions"><button className="st-button" type="submit" disabled={busy}>Skip</button><button className="st-ho-quiet" type="button" onClick={() => setSkipping(false)}>Keep it</button></div>
      </form> : null}
      <Outcome message={message} />
      {open && mine ? <div className="st-ho-bar">
        {copyButton}
        <button className="st-button primary" type="button" disabled={busy} onClick={() => void recordLink()}>Record the link</button>
      </div> : null}
    </> : <Outcome message={message} />}
    {late || canAmend ? <details>
      <summary>{late ? 'Record a post already made' : 'Supply or correct posted wording'}</summary>
      <form onSubmit={recordLink}>
        {late ? <label className="st-field">Link to the existing post<input type="url" required value={url} onChange={event => setUrl(event.target.value)} /></label> : null}
        <label className="st-field">Posted wording<textarea value={own} onChange={event => setOwn(event.target.value)} required={canAmend} /></label>
        {handoff.attestation_required ? <label className="st-ho-attest"><input type="checkbox" checked={attest} onChange={event => setAttest(event.target.checked)} />These are my own words.</label> : null}
        <button className="st-button" type="submit" disabled={busy}>Record evidence</button>
      </form>
    </details> : null}
  </section>
}
