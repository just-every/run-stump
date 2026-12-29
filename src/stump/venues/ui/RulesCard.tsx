import { useRef, useState } from 'react'
import { runAction } from '../../ui/api.ts'
import { Disc, Outcome, sourceName, useRun, SelectField } from '../../ui/kit.tsx'
import { RuleReview, type RuleReviewView } from './RuleReview.tsx'
import { readOn } from './labels.ts'
import type { Rule, RuleKey, Venue } from './types.ts'

const LABELS: Record<RuleKey, string> = { posting: 'Posting', ai_text: 'AI text', self_promotion: 'Self-promotion', links: 'Links', disclosure_line: 'Disclosure line', gates: 'Gates' }
const CHOICES: Partial<Record<RuleKey, Record<string, string>>> = {
  posting: { members_only: 'members only', company_account: 'the company account may post', api: 'software may post by API' },
  ai_text: { allowed: 'allowed', allowed_with_disclosure: 'allowed with disclosure', banned: 'banned' },
  self_promotion: { allowed: 'allowed', thread: 'in its thread only', day: 'on one day only', ratio: 'limited by a ratio', banned: 'banned' },
  links: { allowed: 'allowed', banned: 'banned' },
}
const KEYS = Object.keys(LABELS) as RuleKey[]

type Gates = { karma?: number; account_age_days?: number; approval?: boolean; membership?: boolean }
export function ruleWords(key: RuleKey, rule: Rule | null): string {
  if (!rule) return 'not recorded'
  if (key === 'gates') {
    const gates = rule.value as Gates, parts = [gates.karma !== undefined ? `${gates.karma}\u00a0karma` : null, gates.account_age_days !== undefined ? `account ${gates.account_age_days}\u00a0days old` : null,
      gates.approval ? 'approval to join' : null, gates.membership ? 'membership' : null].filter(Boolean)
    return parts.join(', ') || 'none'
  }
  if (key === 'disclosure_line') return String(rule.value)
  if (key === 'self_promotion' && rule.value === 'thread') return threadWords(rule)
  const word = CHOICES[key]?.[String(rule.value)] ?? String(rule.value)
  return rule.detail ? `${word} (${rule.detail})` : word
}

/** A self-promotion thread in words: its own description, else what its address says ("weekly thread"). */
export function threadWords(rule: Pick<Rule, 'detail' | 'thread_url'>): string {
  if (rule.detail) return rule.detail
  const cadence = /(daily|weekly|monthly)/i.exec(rule.thread_url ?? '')?.[1]?.toLowerCase()
  return cadence ? `${cadence} thread` : 'its thread'
}

const key = () => crypto.randomUUID()

/** A venue's six rules, each with its source and read date; each value edits in place and saves as you go (STUMP-VENUE-002.5). */
export function RulesCard({ venue, review, editor, admin, names, onSaved }: {
  venue: Venue; review: RuleReviewView; editor: boolean; admin: boolean; names: Map<string, string>; onSaved(): void
}) {
  const [editing, setEditing] = useState<RuleKey | null>(null)
  return <section className="st-card" aria-labelledby="rules-title">
    <h2 className="st-panel-title" id="rules-title"><Disc icon="list" />Rules</h2>
    {KEYS.map(name => {
      const rule = venue.rules[name]
      // A self-promotion thread reads as one link to it ("weekly thread ↗"); its label then opens the rule's editor.
      const thread = name === 'self_promotion' && rule?.thread_url ? rule.thread_url : null
      const toggle = () => setEditing(editing === name ? null : name)
      return <div className="st-rule-row" key={name}>
        <div className="st-rule">
          {editor && thread ? <button className="st-value st-rule-label" type="button" aria-expanded={editing === name} onClick={toggle}>{LABELS[name]}</button>
            : <span className="st-rule-label">{LABELS[name]}</span>}
          {/* A thread address is long: it wraps inside the card rather than widening the page. */}
          <span className="st-rule-value">
            {thread ? <a className="st-rule-thread" href={thread} target="_blank" rel="noreferrer noopener">{ruleWords(name, rule)} ↗</a>
              : editor ? <button className="st-value" type="button" aria-expanded={editing === name} onClick={toggle}>{ruleWords(name, rule)}</button>
              : <span>{ruleWords(name, rule)}</span>}
          </span>
          <span className="st-rule-source">{rule ? rule.sourced
            ? <><a href={rule.source_url!} target="_blank" rel="noreferrer noopener">{sourceName(rule.source_url!)} ↗</a> · read {readOn(rule.read_at)}</>
            : <span className="st-chip held">unsourced</span> : null}
            {review.stale_rules.includes(name) ? <> <span className="st-chip held">stale</span></> : null}
          </span>
        </div>
        {editing === name ? <RuleEditor venue={venue} name={name} rule={rule} onSaved={onSaved} onClose={() => setEditing(null)} /> : null}
      </div>
    })}
    <RuleReview venue={venue} review={review} editor={editor} admin={admin} names={names} onSaved={onSaved} />
  </section>
}

function RuleEditor({ venue, name, rule, onSaved, onClose }: { venue: Venue; name: RuleKey; rule: Rule | null; onSaved(): void; onClose(): void }) {
  const { busy, message, run } = useRun()
  const gates = (name === 'gates' ? rule?.value ?? {} : {}) as Gates
  const [value, setValue] = useState<string>(name === 'gates' ? '' : String(rule?.value ?? ''))
  const [source, setSource] = useState(rule?.source_url ?? ''), [readAt, setReadAt] = useState(rule?.read_at ?? '')
  const [detail, setDetail] = useState(rule?.detail ?? ''), [thread, setThread] = useState(rule?.thread_url ?? '')
  const [gate, setGate] = useState({ karma: gates.karma?.toString() ?? '', age: gates.account_age_days?.toString() ?? '', approval: gates.approval === true })
  // Saves as you go, one at a time and each on the revision the last one left, so a value, its source and its read date
  // typed in one pass all land, even when a later field's save starts before the page has re-read the venue.
  const revision = useRef(venue.revision), queue = useRef<Promise<unknown>>(Promise.resolve())
  if (venue.revision > revision.current) revision.current = venue.revision
  // The latest fields typed, read when each queued save runs, so a save never sends a value an earlier keystroke replaced.
  const latest = useRef({ value, source, readAt, detail, thread, gate })
  latest.current = { value, source, readAt, detail, thread, gate }
  const gateValue = (state: typeof gate) => Object.fromEntries(Object.entries({ karma: state.karma ? Number(state.karma) : undefined, account_age_days: state.age ? Number(state.age) : undefined,
    approval: state.approval || undefined }).filter(([, item]) => item !== undefined))
  const save = (next: Partial<{ value: unknown; source: string; readAt: string; detail: string; thread: string }> = {}, remove = false) => {
    const step = queue.current.then(() => run(async () => {
      const now = latest.current
      const chosen = next.value ?? (name === 'gates' ? gateValue(now.gate) : now.value)
      const src = (next.source ?? now.source).trim(), date = next.readAt ?? now.readAt, extra = (next.detail ?? now.detail).trim(), threadUrl = (next.thread ?? now.thread).trim()
      if (!remove && (chosen === '' || (typeof chosen === 'object' && !Object.keys(chosen as object).length))) return src || date ? 'Choose the rule first; its source saves with it.' : undefined
      const saved = await runAction<{ venue: { revision: number } }>('stump.venues.rules', { action: 'set', idempotency_key: key(), venue_id: venue.id, expected_revision: revision.current,
        rules: { [name]: remove ? null : { value: chosen, source_url: src || null, read_at: date || null, ...(extra ? { detail: extra } : {}), ...(chosen === 'thread' && threadUrl ? { thread_url: threadUrl } : {}) } } })
      revision.current = saved.venue.revision
      onSaved()
      // A rule is sourced only with both its page and the day it was read (STUMP-VENUE-002.5): say which half is missing.
      if (remove) return 'Saved.'
      return src && !date ? 'Saved. Add the day you read the source; until then the rule reads unsourced.' : date && !src ? 'Saved. Add the source page; until then the rule reads unsourced.' : 'Saved.'
    }, text => text))
    queue.current = step
    return step
  }
  return <div className="st-panel" role="group" aria-label={`Edit ${LABELS[name]}`}>
    <div className="st-form">
      {CHOICES[name] ? <SelectField label="Rule" value={value} disabled={busy} onChange={event => {
        setValue(event.target.value)
        // The old thread and its description belong only to the previous rule.
        if (name === 'self_promotion' && value === 'thread') { setDetail(''); setThread(''); void save({ value: event.target.value, detail: '', thread: '' }) }
        else void save({ value: event.target.value })
      }}>
        <option value="" disabled>Choose…</option>{Object.entries(CHOICES[name]!).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</SelectField> : null}
      {name === 'disclosure_line' ? <label className="st-field">Line the venue asks for<input value={value} maxLength={280} onChange={event => setValue(event.target.value)} onBlur={() => void save()} /></label> : null}
      {name === 'self_promotion' && value === 'thread' ? <label className="st-field">Thread address<input type="url" value={thread} placeholder="https://" maxLength={2048} onChange={event => setThread(event.target.value)} onBlur={() => void save()} /></label> : null}
      {name === 'self_promotion' ? <label className="st-field">Which thread, day or ratio<input value={detail} maxLength={300} onChange={event => setDetail(event.target.value)} onBlur={() => void save()} /></label> : null}
      {name === 'gates' ? <>
        <label className="st-field">Karma at least<input type="number" min={0} value={gate.karma} onChange={event => setGate({ ...gate, karma: event.target.value })} onBlur={() => void save()} /></label>
        <label className="st-field">Account age in days<input type="number" min={0} value={gate.age} onChange={event => setGate({ ...gate, age: event.target.value })} onBlur={() => void save()} /></label>
        <label className="st-field"><span><input type="checkbox" checked={gate.approval} onChange={event => { const next = { ...gate, approval: event.target.checked }; setGate(next); void save({ value: gateValue(next) }) }} /> Moderators approve new members</span></label>
      </> : null}
      <label className="st-field">Source page<input type="url" value={source} placeholder="https://" maxLength={2048} onChange={event => setSource(event.target.value)} onBlur={() => void save()} /></label>
      <label className="st-field">Read on<input type="date" value={readAt} onChange={event => setReadAt(event.target.value)} onBlur={event => void save({ readAt: event.target.value })} /></label>
    </div>
    {/* The outcome sits beside the buttons, so a save that lands as Done is pressed (a field saves when it loses focus) never moves
        Done from under the pointer. */}
    <div className="st-actions st-rule-actions">
      <button className="st-button pill" type="button" onClick={onClose}>Done</button>
      {rule ? <button className="st-button danger pill" type="button" disabled={busy} onClick={() => void save({}, true).then(onClose)}>Remove this rule</button> : null}
      <Outcome message={message} />
    </div>
  </div>
}
