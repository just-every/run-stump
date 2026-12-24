import type { ReactNode } from 'react'
import { Footer } from '../shell/Footer'
import { Header } from '../shell/Header'
import { links } from '../shell/links'
import { Checks, Composer, Handoff, Inbox, Keys, Ledger, Mail, Networks, Steps, Terminal, Tick, Venues } from './pictures'
import '../styles/site.css'
import '../styles/landing.css'

// The homepage (final design SPEC §2): every word is live text over pastel
// plates that carry none.

const Arrow = () => <span aria-hidden="true" className="lp-arrow">→</span>

function Actions({ className = '' }: { className?: string }) {
  return <div className={`lp-actions ${className}`}>
    <a className="site-pill site-pill--large" href={links.run}>Run Stump <Arrow /></a>
    <a className="lp-textlink" href={links.docs}>Read the docs</a>
  </div>
}

function Hero() {
  return <section className="lp-hero" aria-labelledby="lp-title">
    <img className="lp-hero-plate" src="/art/stump-hero.webp" alt="" width="896" height="526" fetchPriority="high" />
    <div className="site-wrap lp-hero-copy">
      <h1 id="lp-title">Be heard in your own voice.</h1>
      <p className="lp-sub">Write a post once and publish it to your own accounts. Where only members may post, Stump briefs the right person. Everything that went out stays on one record.</p>
      <p className="lp-switch">An alternative to <strong>Hootsuite</strong>, <strong>Buffer</strong> and <strong>Brand24</strong></p>
      <Actions />
    </div>
    <div className="site-wrap"><Steps /></div>
  </section>
}

const TUFT = { left: { width: 235, height: 201 }, right: { width: 175, height: 226 } }

/** One band: a 5/12 text column beside a 7/12 card, the sides alternating. */
function Band({ id, eyebrow, title, children, card, flip, tuft }: { id: string; eyebrow?: string; title: ReactNode; children: ReactNode; card: ReactNode; flip?: boolean; tuft: 'left' | 'right' }) {
  return <section className={flip ? 'lp-band lp-band--flip' : 'lp-band'} aria-labelledby={id}>
    <div className="site-wrap lp-band-grid">
      <div className="lp-band-text">
        {eyebrow ? <p className="lp-eyebrow">{eyebrow}</p> : null}
        <h2 id={id}>{title}</h2>
        <p className="lp-body">{children}</p>
      </div>
      <div className="lp-band-card">
        <img className={`lp-tuft lp-tuft--${tuft}`} src={`/art/tuft-${tuft}.webp`} alt="" {...TUFT[tuft]} loading="lazy" />
        {card}
      </div>
    </div>
  </section>
}

function Details() {
  const tiles: Array<[string, string]> = [['Pause in one press', 'pause'], ['Sign-off before posting', 'team'], ['An inbox your team shares', 'inbox'], ['Reports by week and month', 'ledger'], ['Draft with your own AI', 'ai-provider'], ['Short links of your own', 'links'],['Move from Buffer', 'switch-from-buffer'], ['Move from other tools', 'switch-from-metricool'], ['Take your data with you', 'data']]
  return <section className="lp-details" aria-labelledby="lp-details">
    <div className="site-wrap">
      <h2 id="lp-details">The quiet details.</h2>
      <ul className="lp-tiles">{tiles.map(([title, slug]) => <li key={slug}><a className="lp-card lp-tile" href={links.doc(slug)}><Tick /><span>{title}</span></a></li>)}</ul>
    </div>
  </section>
}

function Closing() {
  return <section className="lp-closing" aria-labelledby="lp-closing">
    <div className="site-wrap lp-closing-grid">
      <div className="lp-closing-copy">
        <h2 id="lp-closing">Go be heard.</h2>
        <Actions />
      </div>
      <img className="lp-closing-plate" src="/art/stump-close.webp" alt="" width="1016" height="640" loading="lazy" />
    </div>
  </section>
}

export function Landing() {
  return <div className="site-page">
    <Header />
    <main id="main">
      <Hero />
      <Band id="lp-composer" eyebrow="COMPOSER" title={<>One post, <span className="lp-keep">six networks.</span></>} card={<Composer />} tuft="right">Write it once and pick your accounts. Stump opens a variant for each, counts it the way that network does, and schedules them all on one calendar with one press. Pictures come in through Ideas or your agent; there is no video. Add your own AI provider and it can draft from a changelog link too.</Band>
      <Band id="lp-networks" eyebrow="NETWORKS" title="Your accounts, your keys." card={<Networks />} flip tuft="left">Stump posts text, links and pictures to these six; Instagram needs a picture and shows no link. Bluesky and Mastodon only ask you to sign in, and so do other servers that speak Mastodon’s API. X, LinkedIn and Meta each want a developer app of your own first; Stump’s settings list the steps, and <a href={links.doc('accounts')}>the accounts guide</a> says what each needs. Anywhere else, a person posts by hand.</Band>
      <Band id="lp-venues" eyebrow="VENUES" title="Know where to show up." card={<Venues />} tuft="right">Keep your own list of the forums, newsletters, podcasts and journalists worth your time. You or your agent record each one’s rules and where you read them, and Stump offers only the routes those rules allow.</Band>
      <Band id="lp-handoffs" eyebrow="HAND-OFFS" title="Members post by hand." card={<Handoff />} flip tuft="left">Where only members may post, the person you name gets a brief: the rules, the facts with their proof and the disclosure, with a draft where the rules allow one. It waits for them under Hand-offs, without a mail. They post it, paste the link back, and the ledger has it. For a page of your own that Stump cannot post to, such as a LinkedIn page, your agent prepares the words to copy and the picture.</Band>
      <Band id="lp-inbox" eyebrow="INBOX & LISTENING" title="Answer the people who asked." card={<Inbox />} tuft="right">Stump watches Hacker News, feeds, Bluesky and public Discourse forums for the words you choose, and Mastodon for hashtags. It does not read Reddit. Press Check for new, and the inbox fetches your mentions on X and the answers to what Stump posted on Bluesky, Facebook and Instagram.</Band>
      <Band id="lp-ledger" eyebrow="LEDGER" title="Every post, on the record." card={<Ledger />} flip tuft="left">Each post keeps its text, author and link; a hand-off keeps its link, and its text when the network or the member gives it. Posts to Bluesky, Mastodon, Facebook and Instagram are counted daily for a week, those to X and LinkedIn are not. Give Stump your website and links to it are tagged for your own analytics; <a href={links.doc('stack')}>connect Vane</a>, our separate analytics tool, to see visits and signups here.</Band>
      <Band id="lp-standards" eyebrow="STANDARDS" title="Your real voice, every time." card={<Checks />} tuft="right">Stump speaks only as real people and the company. It checks product claims against the proof you recorded and stops the phrases you banned. It holds a teammate’s post that should say they work with you and doesn’t, and near-duplicates until they are rewritten or moved further apart.</Band>
      <Band id="lp-agents" eyebrow="AGENTS" title="Let your own agent in." card={<Keys />} flip tuft="left">Answer once for each kind of action: allow it, ask you first, or block it. Agents start when every kind has an answer. Then the owner makes a key in the browser for the agent on their computer, such as Claude Code or Codex. It looks only, or looks and works under those answers, and you can stop it at once. <a href={links.doc('agents')}>The agents guide</a> has the steps.</Band>
      <Band id="lp-mail" eyebrow="NEEDS YOU" title="Hear when a post is stuck." card={<Mail />} tuft="right">When a network refuses a post or does not confirm it, when Stump holds one, when an account’s sign-in ends, or when an agent’s post waits for your yes, the people who can act get one mail. Sign in again, and one press puts back up to 20 held posts nobody has changed. Stump leaves out what it finds you posted by hand, but on X and LinkedIn it cannot look, so you do. The mail needs a deployed Stump with <a href={links.doc('notices')}>a mail service</a>. Without one, Today lists what needs you and your agent can read you the list.</Band>
      <Band id="lp-yours" title="Yours, start to finish." card={<Terminal />} flip tuft="left">Free and open source. With Git installed, this line starts Stump on your computer. It posts while it runs and the computer is awake, and a post missed by more than three hours waits for you; after a restart, start it again with the command in <a href={links.doc('install')}>the install guide</a>. To post with your computer off, <a href={links.doc('deploy')}>put it on your own Cloudflare account</a>. That takes someone used to a command line. Add a mail service and your team can sign in by email.</Band>
      <Details />
      <Closing />
    </main>
    <Footer />
  </div>
}
