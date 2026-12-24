import branding from '../../branding.json'
import { operatorMail } from '../../mail.server.mjs'
import type { StumpEnv } from '../env.ts'
import type { StumpPerson } from '../people/store.ts'
import { DAY, HOUR, MINUTE, openMatters, yesDueAt, yesIsDue, zoneOf, accountWords, type Matter } from './matters.ts'
import { heldBack, readQuiet } from './quiet.ts'
import { noticeMail, type GoingOut, type Waiting } from './words.ts'

// Mail to the people who can act on a post that needs them, through the one
// sender this installation already has (src/mail.server.mjs), so a person who
// closed the browser still hears of it.

/** How far back a post that ended is still told. Older ones stay in the list a person or agent reads. */
export const TOLD_WITHIN = 3 * DAY
/** Whether a mail still tells this, a waiting yes aside. An ended sign-in is told while posts wait on it, however old it is; one that nothing waits on, only while it is news. */
export const isTold = (matter: Matter, now: number) => matter.kind !== 'reconnected' && (matter.at === null || matter.at >= now - TOLD_WITHIN || (matter.kind === 'reconnect' && matter.posts.length > 0))
/** After one mail the next waits this long, so an outage that fails posts one by one is not a mail each. */
const GATHER = 15 * MINUTE
/** How long a claimed mail may run before it reads as unconfirmed. */
export const SENDING = 5 * MINUTE

export interface NoticePerson { person_id: string; mail: number; last_at: number | null; refusals: number; refused_code: string | null; next_at: number | null }

/** Whether this installation can mail anybody. A local or demo runtime keeps its mail to itself, so there nobody is told. */
export const mailWorks = (env: StumpEnv) => env.RER_DEMO !== '1' && env.AUTH_LOCAL !== 'true'
  && !!env.MAIL_PROVIDER && !['none', 'development'].includes(env.MAIL_PROVIDER) && !!env.MAIL_FROM

export const noticePerson = (db: D1Database, personId: string) => db.prepare('SELECT * FROM stump_notice_people WHERE person_id=?').bind(personId).first<NoticePerson>()

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))

/** What still goes out by itself in the next day on the accounts this person works with. */
export async function goingOut(db: D1Database, person: Pick<StumpPerson, 'id' | 'role'>, now: number): Promise<GoingOut> {
  if (await db.prepare("SELECT 1 FROM stump_pause WHERE scope_key='all'").first()) return { posts: 0, next: null, paused: 'all' }
  const mine = "a.state='connected' AND ((a.owner_kind='person' AND a.owner_person_id=?1) OR (a.owner_kind='company' AND ?2))", company = person.role === 'poster' ? 0 : 1
  const paused = await db.prepare(`SELECT 1 FROM stump_pause p JOIN stump_accounts a ON a.id=p.account_id WHERE ${mine} LIMIT 1`).bind(person.id, company).first()
  const rows = (await db.prepare(`SELECT i.scheduled_at,i.time_zone,s.time_zone AS slot_zone,a.network,a.handle,a.display_name,COUNT(*) OVER () AS posts FROM stump_items i
    JOIN stump_accounts a ON a.id=i.account_id LEFT JOIN stump_queue_slots s ON s.account_id=a.id
    WHERE i.state='scheduled' AND i.scheduled_at>?3 AND i.scheduled_at<=?4 AND ${mine} AND NOT EXISTS(SELECT 1 FROM stump_pause p WHERE p.account_id=a.id)
    ORDER BY i.scheduled_at,i.id LIMIT 1`).bind(person.id, company, now, now + DAY)
    .all<{ scheduled_at: number; time_zone: string | null; slot_zone: string | null; network: string; handle: string; display_name: string | null; posts: number }>()).results
  const next = rows[0]
  return { posts: next?.posts ?? 0, paused: paused ? 'some' : null,
    next: next ? { at: next.scheduled_at, zone: zoneOf(next.time_zone, next.slot_zone), account: accountWords(next), network: next.network } : null }
}

/**
 * One pass, run by the scheduler every minute after the due posts went out. Each
 * person gets at most one mail, naming everything new they can act on. While
 * publishing is held back nobody is mailed about it (quiet.ts).
 *
 * Told once: what a mail names is claimed in one write before it is sent, and a
 * second run that reads the same finds the claim. A refusal says nothing was
 * delivered, so its claim is dropped and it is tried again later, each time as
 * things then stand. When the provider's answer is lost, or the Worker ends
 * mid-send, the mail may have arrived: it is never sent again, and the list
 * says that it is unconfirmed.
 */
export async function tellPeople(env: StumpEnv, now: number): Promise<{ sent: number; refused: number; unconfirmed: number }> {
  const done = { sent: 0, refused: 0, unconfirmed: 0 }, sender = mailWorks(env) ? operatorMail(env) : undefined
  if (!sender) return done
  const db = env.DB, { matters, people } = await openMatters(env, now, now - TOLD_WITHIN)
  const quiet = await readQuiet(db)
  const tell = matters.filter(matter => !heldBack(quiet, matter) && (matter.kind === 'approval' ? yesIsDue(matter, now) : isTold(matter, now)))
  if (!tell.length) return done
  const told = new Set((await db.prepare('SELECT event,person_id FROM stump_notices WHERE event IN (SELECT value FROM json_each(?))').bind(JSON.stringify(tell.map(matter => matter.event)))
    .all<{ event: string; person_id: string }>()).results.map(row => `${row.person_id} ${row.event}`))
  const settings = new Map((await db.prepare('SELECT * FROM stump_notice_people').all<NoticePerson>()).results.map(row => [row.person_id, row]))
  for (const person of people) {
    const own = settings.get(person.id), fresh = tell.filter(matter => matter.people.includes(person.id) && !told.has(`${person.id} ${matter.event}`))
    if (!fresh.length || own?.mail === 0 || (own?.next_at ?? 0) > now) continue
    // A yes that is needed within the hour does not wait to be gathered.
    const urgent = fresh.some(matter => matter.kind === 'approval' && matter.due !== null && matter.due - now <= HOUR)
    if (own?.last_at && now - own.last_at < GATHER && !urgent) continue
    const later = matters.filter(matter => matter.kind === 'approval' && matter.due !== null && yesDueAt(matter, now) > now && matter.people.includes(person.id))
      .sort((a, b) => a.due! - b.due!)
    const waiting: Waiting = { requests: later.length, next: later[0] ? { at: later[0].due!, zone: later[0].zone } : null }
    const result = await tellOne(env, sender, person, fresh, waiting, own?.refusals ?? 0, now)
    if (result) done[result]++
  }
  return done
}

type Sender = NonNullable<ReturnType<typeof operatorMail>>

async function tellOne(env: StumpEnv, sender: Sender, person: StumpPerson, matters: Matter[], waiting: Waiting, refusals: number, now: number): Promise<'sent' | 'refused' | 'unconfirmed' | null> {
  const db = env.DB, mailId = crypto.randomUUID()
  const mail = noticeMail({ product: branding.name, accent: branding.primaryColor, origin: env.AUTH_ORIGIN, matters, waiting, out: await goingOut(db, person, now), now, escape })
  try {
    await db.batch([
      ...matters.map(matter => db.prepare("INSERT INTO stump_notices(event,person_id,kind,subject_id,mail_id,state,told_at) VALUES(?,?,?,?,?,'sending',?)")
        .bind(matter.event, person.id, matter.kind, matter.subject_id, mailId, now)),
      db.prepare('INSERT INTO stump_notice_people(person_id,last_at) VALUES(?1,?2) ON CONFLICT(person_id) DO UPDATE SET last_at=?2').bind(person.id, now),
    ])
  } catch (error) {
    // Another run claimed one of these first and tells it; what is left is told on the next pass.
    if (/UNIQUE constraint failed: stump_notices/.test(String(error))) return null
    throw error
  }
  let status: string, code: string | null
  try {
    const result = await sender.send({ deliveryId: mailId, from: env.MAIL_FROM!, to: [person.email], subject: mail.subject, text: mail.text, html: mail.html, headers: {}, kind: 'transactional' })
    status = result.status; code = result.code ?? null
  } catch (error) {
    // The mail module throws a coded error for a message or setting it refuses before anything leaves.
    const named = (error as { code?: unknown } | null)?.code
    status = typeof named === 'string' ? 'rejected' : 'uncertain'; code = typeof named === 'string' ? named : null
  }
  if (status === 'rejected' || status === 'rate_limited') {
    const wait = Math.min(5 * MINUTE * 2 ** Math.min(refusals, 6), HOUR)
    await db.batch([
      db.prepare('DELETE FROM stump_notices WHERE mail_id=?').bind(mailId),
      db.prepare('UPDATE stump_notice_people SET last_at=NULL,refusals=refusals+1,refused_code=?,next_at=? WHERE person_id=?').bind(code ?? status, now + wait, person.id),
    ])
    return 'refused'
  }
  const state = status === 'accepted' ? 'sent' : 'unconfirmed'
  await db.batch([
    db.prepare('UPDATE stump_notices SET state=? WHERE mail_id=?').bind(state, mailId),
    db.prepare('UPDATE stump_notice_people SET refusals=0,refused_code=NULL,next_at=NULL WHERE person_id=?').bind(person.id),
  ])
  return state
}
