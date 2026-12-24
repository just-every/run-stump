import type { ReactNode } from 'react'

// The homepage's pictures of Stump, as live text. Each one is a tidier copy of a
// screen in src/routes: its words, fields and results are the screen's own, and
// its company is the invented one `rer dev --demo` opens (src/stump/demo).
// No test compares them with the tool: change a screen's words here too.

const Check = () => <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
export const Tick = ({ size = 'md' }: { size?: 'sm' | 'md' }) => <span className={`lp-tick lp-tick--${size}`} aria-hidden="true"><Check /></span>
const Pill = ({ kind = 'ink', children }: { kind?: 'ink' | 'outline'; children: ReactNode }) => <span className={`lp-pill lp-pill--${kind}`}>{children}</span>

/** The three hero cards: a post written, a hand-off recorded, and what the network counted. */
export function Steps() {
  return <ol className="lp-steps" aria-label="Stump at work: one post written for four networks, a hand-off Nadia posted in a forum, and the likes a Bluesky post had on its second day.">
    <li className="lp-card lp-step">
      <div className="lp-step-head"><span className="lp-num" aria-hidden="true">1</span><p className="lp-step-title">Written once</p></div>
      <p className="lp-step-main">Juniper Calendar exports bookings as CSV.</p>
      <ul className="lp-chips" aria-label="Networks"><li>Bluesky</li><li>X</li><li>LinkedIn</li><li>Mastodon</li></ul>
      <p className="lp-step-foot"><Tick />1 claim matched</p>
    </li>
    <li className="lp-card lp-step">
      <div className="lp-step-head"><span className="lp-num" aria-hidden="true">2</span><p className="lp-step-title">Handed off</p></div>
      <p className="lp-step-main">Nadia posts by hand in Field Notes Forum</p>
      <p className="lp-step-quiet">Disclosure: I work on Juniper Calendar.</p>
      <p className="lp-step-foot"><Tick />Posted · link recorded</p>
    </li>
    <li className="lp-card lp-step">
      <div className="lp-step-head"><span className="lp-num" aria-hidden="true">3</span><p className="lp-step-title">On the record</p></div>
      <p className="lp-step-main">Elena Park · Bluesky</p>
      <p className="lp-big"><span>14</span> likes by day 2</p>
    </li>
  </ol>
}

/** Venues: each place with its kind and status, and the route its rules allow once it is past a candidate. */
export function Venues() {
  const rows: Array<[name: string, kind: string, status: string, route?: string]> = [['Field Notes Forum', 'Forum', 'Ready', 'Hand off with brief'], ['The Dispatch Roundup', 'Newsletter', 'Editorial', 'Pitch'], ['Hacker News', 'Forum', 'Ready', 'Hand off with brief'], ['Workshop Radio', 'Podcast', 'Candidate']]
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">Venues</p>
    <ul className="lp-rows">{rows.map(([name, kind, status, route]) => <li key={name}><span className="lp-row-text"><span className="lp-row-name">{name}</span><span className="lp-row-meta">{kind} · <span className="lp-row-status">{status}</span></span></span>{route ? <span className="lp-chip">{route}</span> : null}</li>)}</ul>
  </div>
}

/** Compose: one post, its variants counted as each network counts (tagged link included), and the one press. */
export function Composer() {
  const variants: Array<[string, string]> = [['Bluesky', '258 / 300'], ['X', '161 / 280'], ['LinkedIn', '259 / 3,000'], ['Mastodon', '161 / 500']]
  return <div className="lp-card lp-feature">
    <p className="lp-master">Planning Monday on paper? Juniper Calendar exports bookings as CSV. Print the list, or open it in the spreadsheet your crew already uses. <span className="lp-master-link">https://juniper-fieldwork.example/docs/export-bookings</span></p>
    <ul className="lp-variants">{variants.map(([network, count]) => <li key={network}><span className="lp-variant-name">{network}</span><span className="lp-variant-count">{count}</span></li>)}</ul>
    <div className="lp-pills"><Pill>Schedule all</Pill><Pill kind="outline">Add to queue</Pill></div>
  </div>
}

/** What a company needs before Stump can post to each network: the whole list, from docs/accounts.md. */
export const NETWORK_NEEDS: Array<[network: string, needs: string]> = [
  ['Bluesky', 'Your account'],
  ['Mastodon', 'Your account'],
  ['X', 'Your own X app, paid per post and read'],
  ['LinkedIn', 'Personal profiles, your own app'],
  ['Facebook', 'A Page, your own Meta app'],
  ['Instagram', 'Professional account and a picture, same Meta app'],
]

export function Networks() {
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">What you need first</p>
    <ul className="lp-rows lp-needs">{NETWORK_NEEDS.map(([network, needs]) => <li key={network}><span className="lp-row-name">{network}</span><span className="lp-row-meta">{needs}</span></li>)}</ul>
    <p className="lp-note">Mastodon’s own servers and the real Facebook and Instagram have not been tried yet: check your first post there yourself. Facebook and Instagram need Stump at a public address, and Meta may ask to verify your business. On X, an agent posts only from an account that carries X’s Automated label, and Stump holds every reply your AI provider drafts: write those yourself.</p>
  </div>
}

/** A hand-off's brief, for a venue that takes no AI-written text: the member has written their own words. */
export function Handoff() {
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">Post in: Field Notes Forum</p>
    <p className="lp-label">Rules</p>
    <ul className="lp-rules">{['Members post', 'No AI-written text'].map(rule => <li key={rule}><Tick size="sm" /><span>{rule}</span><span className="lp-row-meta">source · read Dec 21</span></li>)}</ul>
    <div className="lp-hairline" />
    <p className="lp-small">Facts: Juniper Calendar exports bookings as CSV. (export bookings)</p>
    <p className="lp-small">Disclosure: I work on Juniper Calendar.</p>
    <p className="lp-label">Your own words</p>
    <p className="lp-words">I work on Juniper Calendar. On day one, give a cover dispatcher the week’s bookings and who to call.</p>
    <div className="lp-pills"><Pill>Copy your words</Pill><Pill kind="outline">Record the link</Pill></div>
  </div>
}

/** A finding in Listening above a reply in the Inbox. */
export function Inbox() {
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">What should go in a cover dispatcher’s handover?</p>
    <ul className="lp-chips lp-chips--quiet"><li>asks a question</li><li>matches cover dispatcher, handover</li><li>fits Juniper Calendar</li></ul>
    <Pill>Hand off with brief</Pill>
    <div className="lp-hairline" />
    <div className="lp-reply"><div><p className="lp-reply-who">@tomas_reed replied on X</p><p className="lp-small">Does the CSV include the crew assigned to each visit?</p></div><Pill kind="outline">Reply</Pill></div>
  </div>
}

/** The Ledger, with one entry's daily counts from its network. */
export function Ledger() {
  const rows: Array<[string, string, string, string]> = [['Dec 23', 'X', 'Elena Park', 'Published'], ['Dec 23', 'Field Notes Forum', 'Nadia Flores', 'Handed off'], ['Dec 20', 'Bluesky', 'Elena Park', 'Published']]
  return <div className="lp-card lp-feature lp-ledger">
    <table>
      <thead><tr><th scope="col">When</th><th scope="col">Where</th><th scope="col">Who</th><th scope="col">Route</th><th scope="col">State</th></tr></thead>
      <tbody>{rows.map(([when, where, who, route]) => <tr key={where}><td>{when}</td><td>{where}</td><td>{who}</td><td>{route}</td><td><span className="lp-chip">Posted</span></td></tr>)}</tbody>
    </table>
    <div className="lp-counts">
      <p className="lp-check-title">First-week performance</p>
      <p className="lp-row-meta">Bluesky · Day 2</p>
      <ul><li>Likes: <strong>14</strong></li><li>Reposts: <strong>3</strong></li><li>Replies: <strong>4</strong></li></ul>
    </div>
  </div>
}

/** A teammate's post above Compose's Checks panel. */
export function Checks() {
  const checks: Array<[string, string?]> = [['1 claim matched', 'Juniper Calendar exports bookings as CSV. · export bookings'], ['Disclosure · in place'], ['No near-duplicates']]
  return <div className="lp-card lp-feature">
    <p className="lp-label">Nadia Flores · LinkedIn</p>
    <p className="lp-words">I work on Juniper Calendar. Juniper Calendar exports bookings as CSV.</p>
    <ul className="lp-checks">{checks.map(([title, detail]) => <li key={title}><Tick /><div><p className="lp-check-title">{title}</p>{detail ? <p className="lp-row-meta">{detail}</p> : null}</div></li>)}</ul>
  </div>
}

/** The keys on /agents/keys: what each may do, when it was last used, and Stop. */
export function Keys() {
  const keys: Array<[name: string, access: string, used: string]> = [['Desk worker', 'Look and work', 'Last used Dec 23, 9:12 AM'], ['Morning reader', 'Look only', 'Not used yet']]
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">Keys</p>
    <ul className="lp-rows lp-keys">{keys.map(([name, access, used]) => <li key={name}><div><p className="lp-key-name"><span className="lp-row-name">{name}</span><span className="lp-chip">{access}</span></p><p className="lp-key-meta">Can call · end date Jan 22</p><p className="lp-key-meta">{used}</p></div><Pill kind="outline">Stop</Pill></li>)}</ul>
  </div>
}

/** The mail about a post held because the X credits ran out, in the words src/stump/notices/words.ts writes. */
export function Mail() {
  return <div className="lp-card lp-feature">
    <p className="lp-card-title">Held: @juniper_demo on X, due Wed 23 Dec, 14:00 (America/Denver)</p>
    <p className="lp-small">Stump stopped this post before it went out (credits exhausted). It does not go out by itself.</p>
    <p className="lp-small">Open the post, mend what stopped it, pick a new time and press Schedule.</p>
    <div className="lp-pills"><Pill>Open the post</Pill></div>
    <div className="lp-hairline" />
    <p className="lp-label">Still going out</p>
    <p className="lp-small">No other post is scheduled for the next 24 hours.</p>
  </div>
}

/** The install doc's first line, with its Copy button. */
export function Terminal() {
  return <div className="lp-terminal" data-copy-scope>
    <p className="lp-command"><span className="lp-prompt" aria-hidden="true">&gt; </span><code>curl -fsSL https://runeditrun.com<wbr />/install.sh | sh -s -- dev just-every/run-stump</code></p>
    <span className="lp-tip">
      <button type="button" className="lp-copy" data-copy aria-label="Copy command" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="8" y="8" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.75" /><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" /></svg>
      </button>
      <span role="tooltip">Copy command</span>
    </span>
  </div>
}
