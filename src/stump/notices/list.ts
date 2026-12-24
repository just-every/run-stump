import type { ActionContext } from '../actions/types.ts'
import type { StumpEnv } from '../env.ts'
import { DAY, openMatters, yesDueAt, type Matter, type MatterKind } from './matters.ts'
import { goingOut, isTold, mailWorks, noticePerson, SENDING } from './send.ts'
import { heldBack, readQuiet, type Quiet } from './quiet.ts'
import { goingOutWords, matterWords } from './words.ts'

/** How many are listed at once, the newest first; the total counts them all. */
const LISTED = 100
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString()

export interface MailState { state: 'on' | 'off_for_you' | 'not_set_up' | 'refused' | 'paused'; note: string; refused_code?: string | null; next_try_at?: string | null }

/** Whether this person hears by mail, in words both doors show as they are. */
export async function mailState(env: StumpEnv, personId: string, quiet?: Quiet): Promise<MailState> {
  if (!mailWorks(env)) return { state: 'not_set_up', note: 'Nobody is told by mail when a post fails or a yes is waiting: this installation sends no mail. Read this list each day, and stump.desk.read approvals for requests that are no post. An agent tells its person itself.' }
  const own = await noticePerson(env.DB, personId)
  if (own?.mail === 0) return { state: 'off_for_you', note: 'You turned these mails off, so you are not told when a post fails or a yes is waiting. Others who can act may still be told.' }
  const { all } = quiet ?? await readQuiet(env.DB)
  if (all === 'paused') return { state: 'paused', note: 'Publishing is paused, so no mail goes out about posts. What is still open is told once it goes on; until then, read this list.' }
  if (all) return { state: 'paused', note: 'The company\'s Business is stopped, and while it is Stump sends no mail about posts, also not about the ones people schedule themselves. Read this list each day.' }
  if (own?.refused_code) return { state: 'refused', refused_code: own.refused_code, next_try_at: iso(own.next_at),
    note: `The mail provider refused the last mail to you (${own.refused_code.replace(/_/g, ' ')}), so you have not been told. Stump tries again; until one goes through, read this list.` }
  return { state: 'on', note: 'You get a mail when a post fails, stays unconfirmed or is held, when an account must be connected again, and a day before a post is due that still waits for a yes. A post that went out is no mail.' }
}

export interface NoticeEntry {
  id: string; kind: MatterKind; title: string; what: string; press: string; link: string; url: string; reason: string | null
  subject_id: string; network: string | null; account: string | null; at: string | null; due: string | null; posts_held: number | null; posts_scheduled: number | null
  /** The posts an ended sign-in holds or will hold, or held until it was connected again, with their planned times; null for everything else. */
  posts: Array<{ item_id: string; at: string | null; held: boolean }> | null
  /** What mail said about it to this person: sent, unconfirmed (it may have arrived), or not_told. */
  told: 'sent' | 'unconfirmed' | 'not_told'; told_at: string | null
  /** The earliest time of a mail that has not gone yet; null when none will go. */
  mail_from: string | null
}
export interface NoticeList { items: NoticeEntry[]; total: number; mail: MailState; going_out: { posts: number; next_at: string | null; words: string } }

/** What needs the caller, newest first, with whether a mail told them. */
export async function listNotices(ctx: ActionContext): Promise<NoticeList> {
  const now = ctx.now(), { matters } = await openMatters(ctx.env, now, 0), mine = matters.filter(matter => matter.people.includes(ctx.person.id))
  const told = new Map((await ctx.db.prepare('SELECT event,state,told_at FROM stump_notices WHERE person_id=? AND event IN (SELECT value FROM json_each(?))').bind(ctx.person.id, JSON.stringify(mine.map(matter => matter.event)))
    .all<{ event: string; state: string; told_at: number }>()).results.map(row => [row.event, row]))
  const out = await goingOut(ctx.db, ctx.person, now), quiet = await readQuiet(ctx.db), mailed = await mailState(ctx.env, ctx.person.id, quiet)
  // A yes is mailed about near its time; anything else on the scheduler's next pass, unless it is older than a mail still tells.
  const mailFrom = (matter: Matter) => mailed.state !== 'on' || heldBack(quiet, matter) ? null
    : matter.kind === 'approval' ? matter.due !== null && matter.due - now <= -DAY ? null : Math.max(now, yesDueAt(matter, now))
      : isTold(matter, now) ? now : null
  const items = mine.sort((a, b) => (b.at ?? now) - (a.at ?? now)).slice(0, LISTED).map((matter): NoticeEntry => {
    const mail = told.get(matter.event), sending = mail?.state === 'sending' && now - mail.told_at < SENDING
    return { id: matter.event, kind: matter.kind, ...matterWords(matter, now), url: matter.url, reason: matter.reason, subject_id: matter.subject_id, network: matter.network, account: matter.account,
      at: iso(matter.at), due: iso(matter.due), posts_held: matter.kind === 'reconnect' || matter.kind === 'reconnected' ? matter.held : null, posts_scheduled: matter.kind === 'reconnect' ? matter.scheduled : null,
      posts: matter.kind === 'reconnect' || matter.kind === 'reconnected' ? matter.posts.map(post => ({ item_id: post.id, at: iso(post.at), held: post.held })) : null,
      told: !mail || sending ? 'not_told' : mail.state === 'sent' ? 'sent' : 'unconfirmed', told_at: mail && !sending ? iso(mail.told_at) : null, mail_from: mail ? null : iso(mailFrom(matter)) }
  })
  return { items, total: mine.length, mail: mailed, going_out: { posts: out.posts, next_at: iso(out.next?.at ?? null), words: goingOutWords(out) } }
}

/** What the everyday calendar read says about it: how many things need the caller, and whether anybody is told. */
export async function noticeSummary(ctx: ActionContext) {
  const { items, total, mail } = await listNotices(ctx)
  const ended = items.filter(item => item.kind === 'reconnect'), back = items.filter(item => item.kind === 'reconnected')
  return { total, mail: mail.state, note: mail.note,
    // Connected again, its posts still wait: one call puts back those that are as they were approved.
    ...(back.length ? { held_since_sign_in: back.map(item => ({ account_id: item.subject_id, account: item.account, network: item.network, posts: item.posts, next: 'Read stump.items.schedule put_back_preview for this account and tell the person what notes and look_first ask them to look for at the network. Then call put_back.' })) } : {}),
    // An account that lets nothing go out is named here at once: which one, since when, what waits on it and where a person signs in again.
    ...(ended.length ? { sign_in_ended: ended.map(item => ({ account_id: item.subject_id, account: item.account, network: item.network, since: item.at, posts: item.posts, reconnect_url: item.url })) } : {}), ...(total ? { next: 'Read stump.calendar.notices list, and tell the person you work for what no mail has told or will tell: told is not sent, and mail_from is null.' } : {}) }
}

export async function setMail(ctx: ActionContext, on: boolean): Promise<MailState> {
  await ctx.db.prepare('INSERT INTO stump_notice_people(person_id,mail) VALUES(?1,?2) ON CONFLICT(person_id) DO UPDATE SET mail=?2').bind(ctx.person.id, on ? 1 : 0).run()
  return mailState(ctx.env, ctx.person.id)
}
