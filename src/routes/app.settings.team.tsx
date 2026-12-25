import { createFileRoute } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { inviteTeamMember, me, runAction, type TeamInvitation } from '../stump/ui/api.ts'
import { Icon } from '../stump/ui/icons.tsx'
import { Chip, Initials, MoreMenu, Outcome, PanelTitle, useLoaded, useRun, when, words, SelectField } from '../stump/ui/kit.tsx'
import { rowTitle, shortWhen, type Handoff } from '../stump/handoffs/ui/words.ts'
import { loadNotices, YourMail } from '../stump/notices/NeedsYou.tsx'
import type { RemovedPerson, RoleChange, Team, TeamPerson } from '../stump/ui/types.ts'

export const Route = createFileRoute('/app/settings/team')({ component: TeamPage })

const ROLES = ['admin', 'editor', 'contributor', 'poster', 'viewer'] as const
const CONNECTIONS = ['founder', 'employee', 'contractor', 'investor', 'advisor', 'friend', 'family'] as const
const key = () => crypto.randomUUID()

function TeamPage() {
  const { data, error, refresh } = useLoaded(async () => ({ me: await me(), team: await runAction<Team>('stump.team.manage', { action: 'list' }) }))
  const notices = useLoaded(loadNotices)
  const [inviting, setInviting] = useState(false)
  const [invitation, setInvitation] = useState<TeamInvitation | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const changed = (text: string) => { setInvitation(null); setNote(text); void refresh() }
  const manage = data ? ['owner', 'admin'].includes(data.me.person.role) : false
  const members = data?.team.items.filter(person => person.status === 'active') ?? []
  const invited = data?.team.items.filter(person => person.status === 'invited') ?? []
  const label = (value: string) => value.charAt(0).toUpperCase() + words(value).slice(1)
  return <HydrationUnit>
    <section className="st-page" aria-labelledby="team-title">
      <h1 id="team-title" className="st-sr">Team</h1>
      {error ? <p className="st-error">{error}</p> : null}
      {note ? <p className="st-note" role="status">{note}</p> : null}
      <div className="st-panel">
        <div className="st-panel-head">
          <PanelTitle icon="people" id="people-title">People</PanelTitle>
          {manage && !inviting ? <button className="st-button primary" type="button" onClick={() => { setNote(null); setInvitation(null); setInviting(true) }}><Icon name="plus" />Invite</button> : null}
        </div>
        {manage && inviting ? <Invite onDone={answer => { setInviting(false); setInvitation(answer); void refresh() }} onCancel={() => setInviting(false)} /> : null}
        {manage && invitation ? <InvitationOutcome answer={invitation} onDismiss={() => setInvitation(null)} /> : null}
        <table className="st-table" aria-labelledby="people-title">
          <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Connection</th>{manage ? <th scope="col"><span className="st-sr">Actions</span></th> : null}</tr></thead>
          <tbody>{data ? members.map(person => <Person key={person.id} person={person} manage={manage} owner={data.me.person.role === 'owner'} self={person.id === data.me.person.id} onChange={changed} label={label} />) : null}</tbody>
        </table>
      </div>
      {notices.data ? <YourMail mail={notices.data.mail} onChange={() => void notices.refresh()} /> : null}
      {data?.me.person.role === 'owner' ? <div className="st-panel">
        <div className="st-panel-head"><PanelTitle icon="people" id="owner-key-title">Your owner key</PanelTitle></div>
        <p>A sign-in ends after 30 days, also when you use Stump every day. Then sign in again by email, or without email and without anyone else: make an owner key, keep it in your password manager, and use <strong>Sign in with your owner key</strong> on the sign-in page.</p>
        <a className="st-button" href="/auth/owner-key">Owner key</a>
      </div> : null}
      {invited.length ? <div className="st-panel">
        <div className="st-panel-head"><PanelTitle icon="clock" id="waiting-title">Waiting to sign in</PanelTitle></div>
        <table className="st-table" aria-labelledby="waiting-title">
          <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Invited</th>{manage ? <th scope="col"><span className="st-sr">Actions</span></th> : null}</tr></thead>
          <tbody>{invited.map(person => <Pending key={person.id} person={person} manage={manage} onChange={changed} label={label} />)}</tbody>
        </table>
      </div> : null}
    </section>
  </HydrationUnit>
}

function Invite({ onDone, onCancel }: { onDone(answer: TeamInvitation): void; onCancel(): void }) {
  const { busy, message, run } = useRun()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const line = String(form.get('disclosure') ?? '').trim()
    const invited = await run(() => inviteTeamMember({ idempotency_key: key(), email: form.get('email'), display_name: form.get('name'),
      role: form.get('role'), connection: form.get('connection'), ...(line ? { disclosure_lines: [line] } : {}) }))
    if (invited) onDone(invited)
  }
  return <form className="st-panel side" onSubmit={submit} aria-label="Invite someone">
    <div className="st-form">
      <label className="st-field">Name<input name="name" required maxLength={120} autoComplete="off" /></label>
      <label className="st-field">Email<input name="email" type="email" required maxLength={254} autoComplete="off" /></label>
      <SelectField label="Role" name="role" defaultValue="contributor">{ROLES.map(role => <option key={role} value={role}>{words(role)}</option>)}</SelectField>
      <SelectField label="Connection to the company" name="connection" defaultValue="employee">{CONNECTIONS.map(item => <option key={item} value={item}>{item}</option>)}</SelectField>
      <label className="st-field">Disclosure line (optional)<input name="disclosure" maxLength={280} placeholder="I work on this product." /></label>
    </div>
    <Outcome message={message} />
    <div className="st-actions">
      <button className="st-button primary" type="submit" disabled={busy}>Send invitation</button>
      <button className="st-button" type="button" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

function InvitationOutcome({ answer: { result: person, invitationDelivery: delivery }, onDismiss }: { answer: TeamInvitation; onDismiss(): void }) {
  if (delivery?.state === 'refused') return 'handoff' in delivery
    ? <InvitationHandoff email={person.email} handoff={delivery.handoff} onDismiss={onDismiss} />
    : <p className="st-error" role="status">Email could not be sent to {person.email}.</p>
  const message = delivery?.state === 'existing'
    ? `No new invitation email was sent to ${person.email}.`
    : person.invitation?.by === 'this_computer'
      ? `${person.display_name} is invited. Mail is off on this computer. At /signin, choose Sign in as ${person.display_name}.`
      : delivery?.state === 'none'
        ? `Invitation created for ${person.email}. No email was sent.`
        : `Stump handed the invitation for ${person.email} to your mail service. If it does not arrive, look in the spam folder. To send another, cancel this one and invite them again.`
  return <><p className="st-note" role="status">{message}</p>
    {delivery?.state === 'existing' && person.status === 'invited' ? <p className="st-note">{person.invitation?.sign_in ? 'They have signed in here before and need no mail: they open /signin and enter this address.' : 'The earlier invitation still works. To send another mail, cancel it and invite them again.'}</p> : null}</>
}

function InvitationHandoff({ email, handoff, onDismiss }: { email: string; handoff: { url: string; expiresAt: number }; onDismiss(): void }) {
  const field = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(handoff.url)
      setNotice('Invitation link copied.')
    } catch {
      field.current?.focus()
      field.current?.select()
      setNotice('Link selected. Copy it with your keyboard or touch menu.')
    }
  }
  return <section className="st-panel side" aria-label="Invitation handoff">
    <p className="st-error" role="status">Email could not be sent to {email}.</p>
    <p className="st-note">Share this one-time link privately with {email}. It expires {when(new Date(handoff.expiresAt).toISOString())}.</p>
    <label className="st-field">One-time invitation link<input ref={field} value={handoff.url} readOnly autoComplete="off" /></label>
    <div className="st-actions">
      <button className="st-button primary" type="button" onClick={() => void copy()}>Copy invitation link</button>
      <button className="st-button" type="button" onClick={onDismiss}>Dismiss</button>
    </div>
    <p className="st-note" role="status">{notice}</p>
  </section>
}

/** What a removal left to answer, read from the removed person's record. */
function removedNote(person: RemovedPerson) {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const left = [person.open_handoffs.length ? `${count(person.open_handoffs.length, 'open hand-off needs', 'open hand-offs need')} someone new` : null,
    person.unscheduled_items.length ? `${count(person.unscheduled_items.length, 'scheduled item is', 'scheduled items are')} back in draft` : null,
    person.disconnected_accounts.length ? `${count(person.disconnected_accounts.length, 'personal account is', 'personal accounts are')} disconnected` : null].filter(Boolean)
  return `${person.display_name} removed.${left.length ? ` ${left.join('; ')}.` : ''}`
}

/** A teammate's row: the role as text with a dot (SPEC §4.2); changing the role and removing them live in the row's ⋯ menu (H13, H15). */
function Person({ person, manage, owner, self, onChange, label }: { person: TeamPerson; manage: boolean; owner: boolean; self: boolean; onChange(note: string): void; label(value: string): string }) {
  const { busy, message, run } = useRun()
  const [mode, setMode] = useState<'role' | 'remove' | null>(null)
  const [open, setOpen] = useState<Handoff[] | null>(null)
  const choices = owner && !self ? ['owner', ...ROLES] : ROLES
  const editable = manage && person.role !== 'owner'
  async function askRemove() {
    setMode('remove')
    // Removing someone lists their open hand-offs first, so nobody is surprised by who must pick them up.
    const queue = await run(() => runAction<{ items: Handoff[] }>('stump.handoffs.manage', { action: 'queue' }))
    setOpen(queue ? queue.items.filter(item => item.person_id === person.id && ['open', 'join_first', 'held'].includes(item.state)) : [])
  }
  return <tr>
    <td><div className="st-cell-person"><Initials name={person.display_name} /><div className="st-row-main">
      <div className="st-name">{person.display_name}{self ? ' (you)' : ''}</div><div className="st-meta">{person.email}</div>
      {mode === 'role' ? <div className="st-team-edit">
        <SelectField label="Role" className="st-select" value={person.role} disabled={busy}
          onChange={event => void run(() => runAction<RoleChange>('stump.team.manage', { action: 'set_role', idempotency_key: key(), person_id: person.id, role: event.target.value }))
            .then(changed => {
              // A transfer moves sign-in ownership too, and both people sign in again.
              if (changed?.sign_in_again) window.location.assign('/app/settings/team')
              else if (changed) { setMode(null); onChange(`${changed.display_name} is now ${words(changed.role)}.`) }
            })}>
          {choices.map(role => <option key={role} value={role}>{role === 'owner' ? 'Owner (transfer)' : label(role)}</option>)}
        </SelectField>
        <button className="st-button quiet small" type="button" onClick={() => setMode(null)}>Done</button>
      </div> : null}
      {mode === 'remove' ? <div className="st-team-edit" role="group" aria-label={`Remove ${person.display_name}`}>
        <p className="st-team-confirm">{open === null ? `Remove ${person.display_name}?` : open.length
          ? `${open.length} open ${open.length === 1 ? 'hand-off needs' : 'hand-offs need'} someone new when ${person.display_name} goes:`
          : `${person.display_name} has no open hand-offs.`}</p>
        {open?.length ? <ul className="st-team-handoffs">{open.map(item => <li key={item.id}><a href={`/app/handoffs/${item.id}`}>{rowTitle(item)}</a> <span className="st-meta">· {shortWhen(item)}</span></li>)}</ul> : null}
        <div className="st-actions">
          <button className="st-button danger small" type="button" disabled={busy || open === null} onClick={() => void run(() => runAction<RemovedPerson>('stump.team.manage', { action: 'remove', idempotency_key: key(), person_id: person.id }))
            .then(removed => { if (removed) onChange(removedNote(removed)) })}>Remove {person.display_name}</button>
          <button className="st-button quiet small" type="button" onClick={() => { setMode(null); setOpen(null) }}>Keep</button>
        </div>
      </div> : null}
      <Outcome message={message?.error ? message : null} />
    </div></div></td>
    <td><span className="st-team-role"><span className="st-dot" aria-hidden="true" />{label(person.role)}</span></td>
    <td>{person.connection ? <Chip>{label(person.connection)}</Chip> : <span className="st-meta">Not set</span>}</td>
    {manage ? <td className="st-team-more">{editable ? <MoreMenu label={`More actions for ${person.display_name}`} items={[
      { label: 'Change role', run: () => setMode('role') },
      { label: 'Remove…', danger: true, run: () => void askRemove() },
    ]} /> : null}</td> : null}
  </tr>
}

function Pending({ person, manage, onChange, label }: { person: TeamPerson; manage: boolean; onChange(note: string): void; label(value: string): string }) {
  const { message, run } = useRun(), ends = person.invitation_ends
  return <tr>
    <td><div className="st-cell-person"><Initials name={person.display_name} /><div className="st-row-main">
      <div className="st-name">{person.display_name}</div><div className="st-meta">{[person.email, person.connection ? label(person.connection) : null].filter(Boolean).join(' · ')}</div><Outcome message={message} />
    </div></div></td>
    <td><span className="st-team-role"><span className="st-dot muted" aria-hidden="true" />{label(person.role)}</span></td>
    <td className="st-meta">{person.invited_at ? when(person.invited_at) : ''}{person.sign_in ? <div>Signed in here before: opens /signin with this address</div> : ends === undefined ? null
      : <div>{ends && Date.parse(ends) > Date.now() ? `Its link works until ${when(ends)}` : 'Its link has run out. Invite them again to send a new one.'}</div>}</td>
    {manage ? <td className="st-team-more"><MoreMenu label={`More actions for ${person.display_name}`} items={[
      { label: 'Cancel invitation', danger: true, run: () => void run(() => runAction<RemovedPerson>('stump.team.manage', { action: 'remove', idempotency_key: key(), person_id: person.id }))
        .then(removed => { if (removed) onChange(`Invitation to ${removed.email} cancelled.`) }) },
    ]} /></td> : null}
  </tr>
}
