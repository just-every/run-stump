import { matchesRef } from '../../modules/agent-door/people.ts'
import type { Runtime } from '../../modules/agent-door/types.ts'
import { shownHandle } from '../accounts/handle.ts'
import { readableView, reconnectUrl, type AccountRow } from '../accounts/store.ts'
import { agentDoorTrust, stumpPeople } from '../agent-door/index.ts'
import type { StumpEnv } from '../env.ts'
import { ADMINS, EDITORS } from '../people/roles.ts'
import { listPeople, type StumpPerson } from '../people/store.ts'
import { postsNamed } from '../publish/put-back.ts'
import { parseAt, validZone } from '../publish/time.ts'

// What needs a person now, read from the records themselves each time: posts
// that failed, are not confirmed or are held for good, accounts whose sign-in
// ended, and agents' requests to post that wait for a yes. The mail (send.ts),
// the tool and Today all read this one list.

export type MatterKind = 'failed' | 'partly_posted' | 'uncertain' | 'held' | 'reconnect' | 'reconnected' | 'approval'

export interface MatterPost { id: string; at: number | null; held: boolean }

export interface Matter {
  /** Names this one happening, the same on every read: a post that fails again later is a new one. */
  event: string
  kind: MatterKind
  subject_id: string
  account_id: string | null
  /** The account and network in words, or null when the item has none. */
  account: string | null
  network: string | null
  /** When it happened or was asked; null when that is not known. */
  at: number | null
  /** The post's time, or the earliest of the posts that wait; null when there is none or it is not known. */
  due: number | null
  zone: string
  /** A code, safe to put in a mail. The full reason can hold a network's own words, so only a signed-in reader gets it. */
  code: string | null
  reason: string | null
  /** Stump's own words about a hold, with nothing from a network or a post in them. */
  step: string | null
  /** For `reconnect` the posts held and still scheduled on the account, for `approval` the posts asked about. */
  held: number
  scheduled: number
  /** The posts behind those two counts for an account, in the order of their times, by id alone. */
  posts: MatterPost[]
  /** A request to post that names no time goes out as soon as someone says yes. */
  asked_by: string | null
  /** When a request ends unanswered; null for everything else. */
  ends: number | null
  url: string
  /** The people who can act on it. */
  people: string[]
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
/** A lost answer is often found within minutes, so it is only called unconfirmed after this. */
const SETTLES = 5 * MINUTE
/** A Bluesky thread that has not ended by now was cut off. The scheduler itself settles any other cut-off send as not confirmed (publish/tick.ts). */
const CUT_OFF = 30 * MINUTE

interface ItemMatterRow {
  id: string; state: string; network: string | null; account_id: string | null; hold: string | null; error: string | null; scheduled_at: number | null
  time_zone: string | null; slot_zone: string | null; handle: string | null; display_name: string | null; owner_kind: string | null; owner_person_id: string | null
  move: string; moved: number; attempt: string | null
}

const parse = <T,>(value: string | null): T | null => value ? JSON.parse(value) as T : null
const safeCode = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/.test(value) ? value : null
export const zoneOf = (...zones: Array<unknown>) => zones.find((zone): zone is string => typeof zone === 'string' && validZone(zone)) ?? 'UTC'
export const accountWords = (row: { network: string; handle: string; display_name?: string | null }) =>
  ['linkedin', 'facebook'].includes(row.network) ? row.display_name || row.handle : shownHandle(row)

/** Who can act on a post: the account's own person, or the company's editors. A send nobody confirmed is settled by an admin or the hold's owner. */
function actors(people: StumpPerson[], row: { owner_kind: string | null; owner_person_id: string | null }, roles: readonly string[], also: string | null = null) {
  return people.filter(person => row.owner_kind === 'person' ? person.id === row.owner_person_id : roles.includes(person.role) || person.id === also).map(person => person.id)
}

/** Posts that ended or stopped by themselves. A hold that is tried again by itself, and one a person placed, need nobody. */
async function itemMatters(env: StumpEnv, people: StumpPerson[], now: number, since: number): Promise<Matter[]> {
  const rows = (await env.DB.prepare(`SELECT i.id,i.state,i.network,i.account_id,i.hold,i.error,i.scheduled_at,i.time_zone,s.time_zone AS slot_zone,
      a.handle,a.display_name,a.owner_kind,a.owner_person_id,h.id AS move,h.at AS moved,
      (SELECT id FROM stump_item_history WHERE item_id=i.id AND to_state='posting' ORDER BY at DESC,rowid DESC LIMIT 1) AS attempt
    FROM stump_items i JOIN stump_item_history h ON h.id=(SELECT id FROM stump_item_history WHERE item_id=i.id AND to_state=i.state ORDER BY at DESC,rowid DESC LIMIT 1)
    LEFT JOIN stump_accounts a ON a.id=i.account_id LEFT JOIN stump_queue_slots s ON s.account_id=i.account_id
    WHERE h.at>=?1 AND (i.state IN ('failed','partly_posted') OR (i.state='uncertain' AND (h.at<=?2 OR h.reason='send_interrupted'))
      OR (i.state='posting' AND h.at<=?3 AND json_extract(i.hold,'$.kind')='bluesky_thread')
      OR (i.state='held' AND h.from_state IN ('scheduled','posting','paused') AND (h.person_id IS NULL OR h.agent_id IS NOT NULL)
        AND json_extract(i.hold,'$.next_attempt_at') IS NULL AND COALESCE(json_extract(i.hold,'$.kind'),'') NOT IN ('reconnect','import','restore')))
    ORDER BY h.at DESC,i.id LIMIT 500`).bind(since, now - SETTLES, now - CUT_OFF).all<ItemMatterRow>()).results.reverse()
  return rows.map(row => {
    const hold = parse<{ owner_id?: string; reason?: string; kind?: string; code?: string }>(row.hold), error = parse<{ code?: string; message?: string }>(row.error)
    const kind = row.state === 'posting' ? 'uncertain' : row.state as 'failed' | 'partly_posted' | 'uncertain' | 'held'
    return {
      // One send is one happening, however its state still moves; a post held before it was sent is named by the hold.
      event: `item:${row.state === 'held' ? row.move : row.attempt ?? row.move}`, kind, subject_id: row.id, account_id: row.account_id, account: row.handle && row.network ? accountWords({ network: row.network, handle: row.handle, display_name: row.display_name }) : null, network: row.network,
      at: row.moved, due: row.scheduled_at, zone: zoneOf(row.time_zone, row.slot_zone),
      code: row.state === 'posting' ? 'interrupted' : safeCode(kind === 'held' ? hold?.code : error?.code), reason: (kind === 'failed' || kind === 'partly_posted' ? error?.message : hold?.reason) ?? null,
      // A network that kept a post past its time is quoted in that hold, so only the holds Stump words itself are named here.
      step: kind === 'held' && (['signoff', 'check'].includes(hold?.kind ?? '') || hold?.code === 'overdue') ? hold?.reason ?? null : null,
      held: 0, scheduled: 0, posts: [], asked_by: null, ends: null, url: `${env.AUTH_ORIGIN}/app/compose?item=${encodeURIComponent(row.id)}`,
      people: kind === 'uncertain' ? actors(people, row, ADMINS, hold?.owner_id ?? null) : actors(people, row, EDITORS),
    }
  })
}

/**
 * One matter for each account whose sign-in ended, however many posts wait on it, also when none does: nothing goes out
 * there and its inbox is not read. A new connection that ends later is a new one. An account an import brought was never
 * signed in to, so it counts only while posts wait on it.
 */
async function accountMatters(env: StumpEnv, people: StumpPerson[]): Promise<Matter[]> {
  type Row = AccountRow & { held: number; scheduled: number; first: number | null; posts: string | null; since: number | null; slot_zone: string | null; item_zone: string | null }
  const waits = "(i.state='scheduled' OR (i.state='held' AND json_extract(i.hold,'$.kind')='reconnect'))"
  const rows = (await env.DB.prepare(`SELECT a.*,s.time_zone AS slot_zone,COALESCE(w.held,0) AS held,COALESCE(w.scheduled,0) AS scheduled,w.first,w.item_zone,w.posts,
      (SELECT MIN(h.at) FROM stump_item_history h JOIN stump_items i ON i.id=h.item_id WHERE i.account_id=a.id AND i.state='held' AND h.to_state='held' AND h.at>=COALESCE(a.connected_at,0)
        AND json_extract(i.hold,'$.kind')='reconnect') AS since
    FROM stump_accounts a LEFT JOIN (SELECT i.account_id,SUM(i.state='held') AS held,SUM(i.state='scheduled') AS scheduled,MIN(i.scheduled_at) AS first,MIN(i.time_zone) AS item_zone,
        json_group_array(json_object('id',i.id,'at',i.scheduled_at,'held',i.state='held')) AS posts
      FROM stump_items i WHERE i.state IN ('scheduled','held') AND i.account_id IS NOT NULL AND ${waits} GROUP BY i.account_id) w ON w.account_id=a.id
    LEFT JOIN stump_queue_slots s ON s.account_id=a.id
    WHERE a.state<>'disconnected' AND (w.account_id IS NOT NULL OR (a.state='expired' AND a.connected_at IS NOT NULL)) ORDER BY a.id`).all<Row>()).results
  const found: Matter[] = []
  for (const row of rows) {
    const view = await readableView(env, row)
    const posts = (parse<Array<{ id: string; at: number | null; held: number }>>(row.posts) ?? []).map(post => ({ ...post, held: post.held === 1 })).sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.id < b.id ? -1 : 1))
    // The minute the sign-in was found ended marks the account; a post held then can be the first to have shown it.
    const ended = row.state === 'expired' && row.connected_at !== null ? Math.min(row.since ?? row.updated_at, row.updated_at) : row.since
    // The person who connected it again was told that its held posts wait; the list keeps them until they are put back or get a new time.
    if (view.state === 'connected' && row.held) found.push({
      event: `reconnected:${row.id}:${row.connected_at ?? 'never'}`, kind: 'reconnected', subject_id: row.id, account_id: row.id, account: accountWords(row), network: row.network,
      at: row.connected_at, due: null, zone: zoneOf(row.slot_zone, row.item_zone), code: null, reason: null, step: null,
      held: row.held, scheduled: 0, posts: posts.filter(post => post.held), asked_by: null, ends: null, url: `${env.AUTH_ORIGIN}/app`, people: actors(people, row, EDITORS),
    })
    if (view.state !== 'expired') continue
    found.push({
      event: `account:${row.id}:${row.connected_at ?? 'never'}`, kind: 'reconnect', subject_id: row.id, account_id: row.id, account: accountWords(row), network: row.network,
      at: ended, due: row.first, zone: zoneOf(row.slot_zone, row.item_zone), code: null, reason: view.state_reason, step: view.state_reason,
      held: row.held, scheduled: row.scheduled, posts, asked_by: null, ends: null, url: reconnectUrl(env, row.id), people: actors(people, row, ADMINS),
    })
  }
  return found
}

/** The actions that put a post out once somebody says yes. */
const SENDS: Record<string, readonly string[]> = {
  'stump.items.schedule': ['schedule', 'publish', 'resume', 'resolve', 'schedule_master', 'put_back'],
  'stump.calendar.plan': ['queue', 'release_import'],
  'stump.inbox.reply': ['reply'],
}
interface Asked {
  tool: string; args?: Record<string, unknown>; approvers: string[]; expires_at: string; withdrawn?: string
  principal: { person: { id: string }; agent: { name: string } }
  summary?: { target?: { name?: string } }
}
interface AskedItem { id: string; state: string; network: string | null; scheduled_at: number | null; time_zone: string | null; slot_zone: string | null; handle: string | null; display_name: string | null; account_id: string | null }

async function approvalMatters(env: StumpEnv, people: StumpPerson[], now: number): Promise<Matter[]> {
  const rows = (await env.DB.prepare(`SELECT p.id,p.saved,p.approvals,(SELECT a.at FROM agent_door_audit a WHERE a.id=json_extract(p.saved,'$.decision_id')) AS asked
    FROM agent_door_approvals p WHERE p.state='pending' AND json_extract(p.saved,'$.tool') IN (SELECT value FROM json_each(?)) AND json_extract(p.saved,'$.expires_at')>? LIMIT 500`)
    .bind(JSON.stringify(Object.keys(SENDS)), new Date(now).toISOString()).all<{ id: string; saved: string; approvals: string; asked: string | null }>()).results
  if (!rows.length) return []
  // The door's own rule for who may answer (Base modules/agent-door/people.ts), asked for each person on the team.
  const door = stumpPeople(env), rt = { options: { trust: agentDoorTrust(env), people: door } } as unknown as Runtime
  const answerers = (await Promise.all(people.map(person => door.person(person.id)))).filter(person => !!person?.active)
  const found: Matter[] = []
  for (const row of rows) {
    const saved = JSON.parse(row.saved) as Asked, args = saved.args ?? {}, action = String(args.action ?? '')
    // Settling an unconfirmed post puts nothing out; only sending it again does.
    if (saved.withdrawn || !SENDS[saved.tool]?.includes(action) || (action === 'resolve' && args.decision !== 'retry')) continue
    const answered = new Set((JSON.parse(row.approvals) as Array<{ ref: string }>).map(mark => mark.ref)), refs = saved.approvers.filter(ref => !answered.has(ref))
    const [where, ...values] = typeof args.master_id === 'string' ? ['i.master_id=?', args.master_id]
      : Array.isArray(args.item_ids) ? ['i.id IN (SELECT value FROM json_each(?))', JSON.stringify(args.item_ids)]
        : action === 'put_back' ? ["i.account_id=? AND i.state='held' AND json_extract(i.hold,'$.kind')='reconnect'", String(args.account_id)] : ['i.id=?', String(args.item_id ?? '')]
    const items = (await env.DB.prepare(`SELECT i.id,i.state,i.scheduled_at,i.time_zone,s.time_zone AS slot_zone,a.id AS account_id,a.network,a.handle,a.display_name FROM stump_items i
      LEFT JOIN stump_accounts a ON a.id=COALESCE(?,i.account_id) LEFT JOIN stump_queue_slots s ON s.account_id=a.id WHERE ${where} ORDER BY i.scheduled_at,i.id`)
      .bind(typeof args.account_id === 'string' ? args.account_id : null, ...values).all<AskedItem>()).results
    const open = items.filter(item => !['posted', 'cancelled', 'posting'].includes(item.state))
    if (items.length && !open.length) continue
    const first = open[0], accounts = new Map(open.filter(item => item.handle && item.network).map(item => [item.account_id, item]))
    const one = accounts.size === 1 ? [...accounts.values()][0]! : null
    const zone = zoneOf(args.time_zone, first?.time_zone, first?.slot_zone)
    // Only a call that carries a time, or puts a post back on the one it has, has a moment to meet; any other goes out on the yes.
    const at = typeof args.at === 'string' ? parseAt(args.at, zone)
      : ['resume', 'release_import', 'put_back'].includes(action) ? open.map(item => item.scheduled_at).find(time => time !== null && time > now) ?? null : null
    const may = await Promise.all(answerers.map(async person => (await Promise.all(refs.map(ref => matchesRef(rt, person!, saved.principal.person.id, ref)))).some(Boolean) ? person!.id : null))
    found.push({
      event: `approval:${row.id}`, kind: 'approval', subject_id: row.id, account_id: one?.account_id ?? null, account: one ? accountWords(one as { network: string; handle: string; display_name: string | null }) : null, network: one?.network ?? null,
      at: row.asked ? Date.parse(row.asked) : null, due: at, zone, code: null, reason: null, step: null, held: 0, scheduled: action === 'put_back' ? postsNamed(saved.summary?.target?.name) ?? open.length : open.length, posts: [], asked_by: saved.principal.agent.name, ends: Date.parse(saved.expires_at),
      url: `${env.AUTH_ORIGIN}/agents/approvals/${encodeURIComponent(row.id)}`, people: may.filter((id): id is string => id !== null),
    })
  }
  return found
}

/** Everything that needs somebody, oldest first; `since` bounds how far back a post that ended is still named, the newest 500 of them. */
export async function openMatters(env: StumpEnv, now: number, since: number): Promise<{ matters: Matter[]; people: StumpPerson[] }> {
  const people = (await listPeople(env.DB)).filter(person => person.status === 'active')
  const matters = await Promise.all([accountMatters(env, people), itemMatters(env, people, now, since), approvalMatters(env, people, now)])
  return { matters: matters.flat(), people }
}

/**
 * Whether a waiting yes is near enough to mail about. A day ahead, because a person who reads mail once a day must still
 * have a turn; and not in the first minutes, because the person is often at the approval already. A request with no time
 * goes out on the yes, so only the asking counts.
 */
export function yesIsDue(matter: Matter, now: number): boolean {
  return yesDueAt(matter, now) <= now && (matter.due === null || matter.due - now > -DAY)
}

/** When a waiting yes is mailed about, at the earliest: before its post is due or the request ends, whichever is first. */
export function yesDueAt(matter: Matter, now: number): number {
  const settled = matter.at === null ? now : matter.at + 10 * MINUTE
  if (matter.due === null) return settled
  const last = Math.min(matter.due, matter.ends ?? matter.due)
  return Math.max(last - DAY, Math.min(settled, last - HOUR))
}
export { DAY, HOUR, MINUTE }
