import { ToolRefusal, type ApprovalSummary } from '../../modules/agent-door/index.ts'
import { NETWORK_NAMES, xPrices } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { isMeta } from '../accounts/meta.ts'
import { LOST_SIGN_IN, readableView, readAccount, type AccountRow } from '../accounts/store.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { repeats, type DuplicateMatch } from '../drafting/duplicates.ts'
import { ownPostIds } from '../inbox/store.ts'
import { pauseFor, type Pause } from '../items/state.ts'
import { DEFAULT_DUPLICATE_THRESHOLD, normalizeForSimilarity, similarityScore } from '../lib/text/similarity.ts'
import { variantReservation } from '../venues/limits.ts'
import { askedRequest } from './asked.ts'
import { agentMaySend } from './dispatch.ts'
import { approvalLine } from './evidence.ts'
import type { FullItemRow } from './items.ts'
import { textsOf } from './parts.ts'
import { lookAt } from './look.ts'
import { publishers } from './publishers.ts'
import type { Reads } from './reads.ts'
import { mayPublishTo, money, place, prepare, publishClasses, type Plan } from './schedule.ts'
import { outgoingWords, sendKind } from './standing.ts'
import { sendable } from './tick.ts'
import { wallTime } from './time.ts'

// One action for the posts an account held while its sign-in was over (STUMP-CONNECT-001.4). It puts back, each at its
// own time, exactly the ones that are still what somebody approved. Every other one stays held or a draft and is named
// with its reason. The scheduler asks company policy, Pause and sign-off again when each of them goes out.

/**
 * How much one call takes on: one yes for an account's whole queue, while the request stays under the 1,000 queries D1 gives it.
 * A yes checks each post in full twice and then writes it. Counted from the records, so every look at them stops at the same post.
 */
const QUERIES = 800
/** Facebook and Instagram pictures are opened to measure them; the other networks need only what is on record about a picture. */
const PICTURE_BYTES = 30_000_000
/** The records one waiting request may name are 100; the account is one of them. */
const NAMED = 99
const EXCERPT = 60

export interface LeftOut { item_id: string; reason: string; why: string; words: string; at: number | null; zone: string }
interface Candidate { row: Row; left: Pick<LeftOut, 'reason' | 'why'> | null }
/** `line` is the post as the approval names it, and `look` says that a person looks for it at the network first: Stump cannot tell whether it is up. */
interface Back extends Plan { line: string; look: boolean }
interface PutBack { account: AccountRow; plans: Back[]; left: LeftOut[]; notes: string[] }

type Row = FullItemRow & { saved_at: number | null; moved_at: number | null; reserved: number; picture_bytes: number }
const wordsOf = (row: FullItemRow) => (row.text ?? (row.parts ? (JSON.parse(row.parts) as string[])[0] : null) ?? '').replace(/\s+/g, ' ').trim()
const excerpt = (row: FullItemRow) => { const words = wordsOf(row); return words.length > EXCERPT ? `${words.slice(0, EXCERPT - 1).trimEnd()}…` : words || 'A post without words' }
const isHeld = (row: FullItemRow) => row.state === 'held' && !!row.hold && (JSON.parse(row.hold) as { kind?: string }).kind === 'reconnect'
const leftOut = (row: FullItemRow, reason: string, why: string): LeftOut => ({ item_id: row.id, reason, why, words: excerpt(row), at: row.scheduled_at, zone: row.time_zone ?? 'UTC' })

/** The account these posts wait on: connected again, and one this person may publish to. */
async function reconnected(ctx: ActionContext, accountId: string): Promise<AccountRow> {
  const account = await readAccount(ctx.db, accountId)
  if (!account) refuse('not_found', { account_id: accountId })
  mayPublishTo(ctx, account, { id: '', person_id: ctx.person.id })
  const view = await readableView(ctx.env, account)
  if (view.state !== 'connected') refuse('account_not_connected', { account_id: account.id, state: view.state, reconnect_url: view.reconnect_url })
  return account
}

/**
 * The posts the ended sign-in stopped, the ones still to come first, in the order of their times: the ones still held for it, and the ones it held that
 * were changed since and wait as drafts, until their time is past and the account was connected once more. What is left out from Stump's own records alone says so here.
 */
async function candidates(ctx: ActionContext, account: AccountRow): Promise<Candidate[]> {
  const rows = (await ctx.db.prepare(`SELECT i.*,(SELECT MAX(r.at) FROM stump_item_revisions r WHERE r.item_id=i.id) AS saved_at,
      (SELECT MAX(h.at) FROM stump_item_history h WHERE h.item_id=i.id AND h.reason='moved to the next open slot') AS moved_at,
      EXISTS(${variantReservation.replaceAll('?', 'i.id')}) AS reserved,
      (SELECT COALESCE(SUM(m.size),0) FROM stump_media m WHERE m.item_id=i.id) AS picture_bytes
    FROM stump_items i WHERE i.account_id=?1 AND ((i.state='held' AND json_extract(i.hold,'$.kind')='reconnect')
      OR (i.state IN ('draft','ready','held') AND i.scheduled_by IS NOT NULL AND EXISTS(SELECT 1 FROM stump_item_history h WHERE h.item_id=i.id AND h.to_state='held' AND h.reason=?2
        AND h.at>=unixepoch(json_extract(i.scheduled_by,'$.at'))*1000
        AND (i.scheduled_at>?4 OR h.at>=COALESCE((SELECT MAX(c.completed_at) FROM stump_connections c WHERE c.account_id=?1 AND c.completed_at<?3),0)))))
    ORDER BY COALESCE(i.scheduled_at,0)<=?4,i.scheduled_at,i.id LIMIT ${NAMED}`).bind(account.id, LOST_SIGN_IN, account.connected_at ?? 0, ctx.now()).all<Row>()).results
  return rows.map(row => {
    const by = row.scheduled_by ? JSON.parse(row.scheduled_by) as { at?: string } : null, approved_at = by?.at ? Date.parse(by.at) : null
    const left = approved_at === null ? { reason: 'never_approved', why: 'Nobody has decided on a time for it yet. Schedule it by itself.' }
      : !isHeld(row) || (row.saved_at ?? 0) > approved_at ? { reason: 'changed', why: 'Its words, pictures or settings were changed after it was approved. Schedule it by itself.' }
        : (row.moved_at ?? 0) > approved_at ? { reason: 'time_moved', why: 'Its time was moved after it was approved. Schedule it by itself.' }
          : row.reserved ? { reason: 'handed_off', why: 'Somebody was given it to post by hand.' }
            : row.scheduled_at === null || row.scheduled_at <= ctx.now() ? { reason: 'time_passed', why: 'Its time has passed. Give it a new one.' } : null
    return { row, left }
  })
}

/** The queries one post takes in a yes, beyond the ones all of them share: what a look asks about it, twice, and its three writes. */
function queriesFor(row: Row, network: string): number {
  const look = (isMeta(network) ? 2 : 0) + (row.reply_to || row.venue_id ? 10 : 0)
  return look * 2 + 3
}

/** Which of them one call looks at, in the order of their times; the others wait for the next. */
function atOnce(found: Candidate[], args: Args, network: string): Candidate[] {
  const asked = Array.isArray(args.item_ids) ? new Set(args.item_ids as string[]) : null
  let posts = 0, queries = 0, bytes = 0, full = false
  return found.map(({ row, left }) => {
    if (left) return { row, left }
    if (asked && !asked.has(row.id)) return { row, left: { reason: 'not_asked', why: 'This call does not name it.' } }
    queries += queriesFor(row, network); if (isMeta(network)) bytes += row.picture_bytes
    full ||= posts > 0 && (queries > QUERIES || bytes > PICTURE_BYTES)
    if (full) return { row, left: { reason: 'next_call', why: `One request takes as many posts as Stump can check at once, ${posts} here. This one is for the next.` } }
    posts++
    return { row, left: null }
  })
}

/** An agent's own schedule nobody said yes to counts only while company policy lets that agent post unasked. Posts it scheduled on the same authority are decided once; an answer to somebody has a rule of its own. */
function unapprovedIn(ctx: ActionContext) {
  const decided = new Map<string, Promise<boolean>>()
  return async (row: FullItemRow, plan: Plan): Promise<boolean> => {
    const by = JSON.parse(row.scheduled_by!) as { person_id?: unknown; agent?: unknown; consent?: unknown; standing?: unknown; approved_by?: unknown[] }
    if (!by.agent || by.approved_by?.length || plan.signoff) return false
    const key = JSON.stringify([by.person_id, by.agent, by.consent, by.standing, row.reply_to && row.id]), stopped = decided.get(key) ?? agentMaySend(ctx.env, row, ctx.now()).then(Boolean)
    decided.set(key, stopped)
    return stopped
  }
}

function refusedBecause(error: ToolRefusal): Pick<LeftOut, 'reason' | 'why'> {
  const flag = (error.details?.flags as Array<{ code: string; matches?: DuplicateMatch[]; window_days?: number }> | undefined)?.find(entry => entry.code === 'near_duplicate')
  if (flag) return { reason: 'near_duplicate', why: `It nearly repeats ${repeats(flag.matches ?? [], flag.window_days)}.` }
  if (error.code === 'in_the_past') return { reason: 'time_passed', why: 'Its time has passed. Give it a new one.' }
  return { reason: error.code, why: error.message }
}

/**
 * Leaves out what the account itself already shows: a person who saw that a post did not go out may have put it up by hand.
 * It looks from the time the post was written: one put up by hand before the last yes is out just the same. Posts Stump sent
 * are its own business, so only the ones it has no record of count here. What it cannot tell, a person looks for, and it says so.
 */
async function withoutPosted(ctx: ActionContext, account: AccountRow, plans: Back[]): Promise<{ left: LeftOut[]; notes: string[] }> {
  const network = NETWORK_NAMES[account.network], publisher = publishers[account.network], where = `${shownHandle(account)} on ${network}`
  if (!publisher?.recent) {
    for (const plan of plans) plan.look = true
    return { left: [], notes: [`Look at ${where} first. Stump does not read its posts there, so a post that somebody put up by hand would go out a second time. Discard here what is already up.`] }
  }
  const seen = await publisher.recent(Math.min(...plans.map(plan => plan.item.created_at)), { db: ctx.db, env: ctx.env, account, prices: await xPrices(ctx.db, account.network), now: ctx.now })
  if (!seen.ok) refuse('network_error', { account_id: account.id, network: account.network, reason: `Stump looks at the account's posts first, so that none that is already up goes out again, and could not read them: ${seen.message}` })
  const own = await ownPostIds(ctx.db, account.id, seen.posts.map(post => post.id)), byHand = seen.posts.filter(post => !own.has(post.id))
  const left: LeftOut[] = []
  let unknown = 0
  for (const plan of plans) {
    // A person copies the words as they were written; Stump adds tags to the company's own links. A link alone leaves nothing to compare.
    const texts = plan.due.reply_to ? [] : [wordsOf(plan.item), textsOf(plan.due)[0] ?? ''].filter(text => normalizeForSimilarity(text))
    if (!texts.length) unknown++
    plan.look = !seen.complete || !texts.length
    const same = byHand.find(post => (post.at === null || post.at >= plan.item.created_at) && texts.some(text => similarityScore(post.text, text) >= DEFAULT_DUPLICATE_THRESHOLD))
    if (same) left.push(leftOut(plan.item, 'out_by_hand', `It is already on ${network}, put up by hand: ${same.url}. Discard this copy.`))
  }
  return { left, notes: [
    ...(seen.complete ? [] : [`Look at ${where} first. It has more recent posts than Stump could read, so one of these may be up by hand already. Discard here what is.`]),
    ...(unknown ? [`${unknown === 1 ? 'One of these is an answer to somebody, or a picture or link without words' : `${unknown} of these are answers to somebody, or pictures or links without words`}. Look for ${unknown === 1 ? 'it' : 'them'} on ${network} first: Stump cannot tell whether somebody put ${unknown === 1 ? 'it' : 'them'} up by hand.`] : []),
  ] }
}

/** What one call puts back and what it leaves, with every check of a schedule made again. Changes nothing. */
async function plan(ctx: ActionContext, args: Args): Promise<PutBack> {
  const account = await reconnected(ctx, String(args.account_id)), found = await candidates(ctx, account), known = new Set(found.map(({ row }) => row.id))
  const strangers = (args.item_ids as string[] | undefined ?? []).filter(id => !known.has(id))
  // One that a waiting request names and that was settled by itself since only leaves it.
  if (strangers.length && !await askedRequest(ctx)) refuse('conflict', { account_id: account.id, item_ids: strangers, reason: 'These posts are not held for this account\'s sign-in.' })
  // One look is taken at one moment, so what the posts share is read once for all of them.
  const now = ctx.now(), taken = atOnce(found, args, account.network), db = await lookAt(ctx.db, taken.filter(({ left }) => !left).map(({ row }) => row))
  const look = { ...ctx, db, now: () => now }, plans: Back[] = [], left: LeftOut[] = []
  const unapproved = unapprovedIn(ctx)
  for (const { row, left: because } of taken) {
    if (because) { left.push(leftOut(row, because.reason, because.why)); continue }
    try {
      const one = await prepare(look, 'put_back', { item_id: row.id, account_id: account.id, at: new Date(row.scheduled_at!).toISOString(), ...(row.time_zone ? { time_zone: row.time_zone } : {}) }, { recheck: true, stored: row })
      if (await unapproved(row, one)) { left.push(leftOut(row, 'never_approved', 'An agent scheduled it without anybody\'s yes, and company policy asks for one now. Schedule it by itself.')); continue }
      plans.push({ ...one, line: await approvalLine(look, one.item, account.id, one.due), look: false })
    } catch (error) {
      // A product rule refuses the whole call, as it does for every variant of a master; any other check leaves out this post.
      if (!(error instanceof ToolRefusal) || error.code === 'act_refused') throw error
      const { reason, why } = refusedBecause(error)
      left.push(leftOut(row, reason, why))
    }
  }
  const looked = plans.length ? await withoutPosted(ctx, account, plans) : { left: [], notes: [] }
  const out = new Set(looked.left.map(post => post.item_id))
  return { account, plans: plans.filter(one => !out.has(one.item.id)), left: [...left, ...looked.left].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
    notes: [...looked.notes, ...(found.length === NAMED ? [`${shownHandle(account)} holds more posts than the ${NAMED} looked at here. Read Held on Today for all of them.`] : [])] }
}

const leftView = (post: LeftOut) => ({ item_id: post.item_id, reason: post.reason, why: post.why, words: post.words, scheduled_at: post.at === null ? null : new Date(post.at).toISOString(), time_zone: post.zone })
const nothing = (account: AccountRow, left: ReturnType<typeof leftView>[]) => refuse('conflict', { account_id: account.id, left_out: left,
  reason: left.length ? `None of its held posts can go back as it was approved: left_out says why for each.` : 'It holds no post for a sign-in that ended.' })

/** A cheap first look for the policy: who the account reaches and what X charges. The posts themselves are checked in full before anybody is asked. */
async function covered(ctx: ActionContext, args: Args) {
  const account = await reconnected(ctx, String(args.account_id)), found = await candidates(ctx, account)
  const rows = atOnce(found, args, account.network).filter(({ left }) => !left).map(({ row }) => row)
  if (!rows.length) nothing(account, found.flatMap(({ row, left }) => left ? [leftView(leftOut(row, left.reason, left.why))] : []))
  return { account, rows }
}

export async function putBackClasses(ctx: ActionContext, args: Args) {
  const { account, rows } = await covered(ctx, args), quote = publishers[account.network]?.quote
  let micro = 0
  if (quote) { const once = await lookAt(ctx.db, rows), prices = await xPrices(ctx.db, account.network); for (const row of rows) micro += quote(await sendable(once, row, account, []), prices) }
  const classes = publishClasses(account.follower_count ?? 0, micro), priced = classes.find(item => item.class === 'money')
  // Posts that left a waiting request make it cheaper: it keeps the price that was asked for, which is then the most it costs.
  const most = (await askedRequest(ctx))?.classes.find(item => item.class === 'money')
  return most && most.facts.measure! > (priced?.facts.measure ?? 0) ? [...classes.filter(item => item !== priced), most] : classes
}

export const putBackKind = async (ctx: ActionContext, args: Args) => {
  const { account, rows } = await covered(ctx, args)
  // An answer that left a waiting request leaves posts, which are another kind: the owner still decides on what the request asked.
  return (await askedRequest(ctx))?.kind ?? sendKind(ctx, rows.map(item => ({ item, account_id: account.id })))
}

/** How many posts a waiting request puts back, read from the line the person is shown: its list also names the ones that stay. */
export const postsNamed = (name: string | undefined) => { const found = /^Put back (\d+) post/.exec(name ?? ''); return found ? Number(found[1]) : null }

const named = (one: Back) => `${one.line} for ${wallTime(one.at, one.zone)}`
const lookFirst = (account: AccountRow) => ` · Look for it on ${NETWORK_NAMES[account.network]} first`
/** Names the sign-in, so a yes for this one never serves a later one. In UTC, because the posts of one request can have several zones and any of them can leave it. */
const forSignIn = (account: AccountRow) => `For the sign-in of ${account.connected_at === null ? 'an unknown time' : wallTime(account.connected_at, 'UTC')} only`
const STILL_AS_IT_WAS = 'A post that is changed, scheduled by itself or past its time before you say yes is left out, and the others go back'

/** The posts a yes named and that still read as they did then. One that Stump could tell was not up yet, and now cannot, is no longer among them. */
function approvedOf(all: PutBack, { items = [] }: Readonly<ApprovalSummary>): PutBack {
  if (!items.includes(forSignIn(all.account))) refuse('approval_evidence_changed')
  const lines = new Set(items), good = (one: Back) => lines.has(named(one) + lookFirst(all.account)) || !one.look && lines.has(named(one))
  return { ...all, plans: all.plans.filter(good), left: [...all.left, ...all.plans.filter(one => !good(one)).map(one => leftOut(one.item, 'not_asked', 'The yes does not name it as it is now. Put it back with another call.'))] }
}

/** What the person reads before a yes: every post that goes back with its words, pictures and time, then every one that does not and why. */
function said({ account, plans, left, notes }: PutBack) {
  return {
    ...outgoingWords(plans.map(one => ({ ...one, when: wallTime(one.at, one.zone) }))),
    target: { id: account.id, name: `Put back ${plans.length} ${plans.length === 1 ? 'post' : 'posts'} held on ${account.network} ${shownHandle(account)}, ${plans.length === 1 ? 'at its' : 'each at its'} own time` },
    items: [
      ...notes,
      ...plans.map(one => named(one) + (one.look ? lookFirst(account) : '')),
      ...left.map(post => `Not put back: "${post.words}"${post.at === null ? '' : `, planned for ${wallTime(post.at, post.zone)}`}. ${post.why}`),
      ...(plans.length > 1 ? [STILL_AS_IT_WAS] : []),
      forSignIn(account),
    ],
    ...money(plans.reduce((sum, one) => sum + one.charge_micro, 0)),
  }
}

export async function putBackSummary(ctx: ActionContext, args: Args) {
  const asked = await askedRequest(ctx), found = await plan(ctx, args), all = asked ? approvedOf(found, asked.summary) : found
  if (!all.plans.length) nothing(all.account, all.left.map(leftView))
  return asked?.summary ?? said(all)
}

/** What a Pause means for them: they go back and wait. Beside the request and not in it, so a Pause that starts or ends leaves a yes good. */
const paused = (pause: Pause | null) => pause ? ['Publishing is paused for this account: these go back paused, and go out only once somebody resumes it.'] : []

/** The same, for a page or an agent to read first. */
export async function putBackPreview(ctx: ActionContext, args: Args) {
  const { account, plans, left, notes } = await plan(ctx, args)
  return { account_id: account.id, revision: account.revision, connected_at: account.connected_at === null ? null : new Date(account.connected_at).toISOString(),
    goes_back: plans.map(one => ({ item_id: one.item.id, words: excerpt(one.item), scheduled_at: new Date(one.at).toISOString(), time_zone: one.zone, look_first: one.look })), left_out: left.map(leftView), notes: [...paused(await pauseFor(ctx.db, account.id)), ...notes] }
}

export type PutBackPreview = Awaited<ReturnType<typeof putBackPreview>>
export type PutBackResult = Awaited<ReturnType<typeof putBack>>

/** The account at its connection, and that it still holds something: a change to a post only takes that post out of a request that waits. */
export async function putBackReads(ctx: ActionContext, accountId: string): Promise<Reads> {
  const account = await readAccount(ctx.db, accountId)
  if (!account) return { 'the account': null }
  const posts = await candidates(ctx, account)
  return { 'the account': { id: account.id, revision: account.revision, state: account.state, connected_at: account.connected_at, network: account.network, handle: account.handle, network_user_id: account.network_user_id },
    'the posts held for it': posts.some(({ left }) => !left) }
}

export async function putBack(ctx: ActionContext, args: Args) {
  const found = await plan(ctx, args), all = ctx.approved ? approvedOf(found, ctx.approved) : found
  if (!all.plans.length) nothing(all.account, all.left.map(leftView))
  const back: Array<Awaited<ReturnType<typeof place>> & { one: Plan }> = [], left = [...all.left]
  const pause = await pauseFor(ctx.db, all.account.id)
  let stopped = false
  for (const one of all.plans) {
    if (stopped) { left.push(leftOut(one.item, 'not_reached', 'Stump stopped before it and it stays held. Put it back with another call.')); continue }
    // A post or an account that changes while the others are written stays as it is, and says so.
    try { back.push({ one, ...await place(ctx, one, { reason: 'put back after the account was connected again', connection: all.account.revision, pause }) }) }
    catch (error) {
      // Once some are back, the answer names every post: the one whose write broke off, and those after it.
      if (!(error instanceof ToolRefusal)) {
        if (!back.length) throw error
        stopped = true
        left.push(leftOut(one.item, 'unconfirmed', 'Stump could not confirm whether it went back. Open it to see whether it is scheduled.'))
        continue
      }
      left.push(leftOut(one.item, error.code === 'revision_conflict' ? 'changed' : error.code, error.code === 'revision_conflict' ? 'It or its account changed while this ran.' : error.message))
    }
  }
  return { account_id: all.account.id, put_back: back.map(({ one, state, warnings }) => ({ id: one.item.id, state, network: one.account.network, url: one.item.url, scheduled_at: new Date(one.at).toISOString(), time_zone: one.zone, ...(warnings ? { warnings } : {}) })),
    left_out: left.map(leftView), notes: [...paused(pause), ...all.notes] }
}
