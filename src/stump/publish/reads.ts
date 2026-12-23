import type { ActionContext } from '../actions/types.ts'
import { readAccount } from '../accounts/store.ts'
import { readVenue } from '../venues/model.ts'
import { readItem, type FullItemRow } from './items.ts'

// The records a request to send rests on (Base modules/agent-door/ADOPTING.md, `reads`). A change to one of them ends
// the request, and the agent and the owner read which one. The door still compares the words, the time, the charge
// and the facts the person was shown; work on anything else leaves the request waiting.

export type Reads = Record<string, unknown>

/** What goes out: the post at its revision, where it stands, its pictures and its sign-off. Not its draft check, which each run makes again. */
async function post(ctx: ActionContext, row: FullItemRow, accountId: string | null) {
  const [media, parts, signoff, path] = await ctx.db.batch([
    ctx.db.prepare('SELECT id,sha256,alt FROM stump_media WHERE item_id=? ORDER BY created_at,id').bind(row.id),
    ctx.db.prepare('SELECT part,network_id FROM stump_item_parts WHERE item_id=? ORDER BY part').bind(row.id),
    ctx.db.prepare('SELECT account_id,path_id,revision,next_step,comment FROM stump_item_signoff WHERE item_id=?').bind(row.id),
    ctx.db.prepare('SELECT id,steps FROM stump_signoff_paths WHERE account_id=?').bind(accountId),
  ])
  return {
    id: row.id, revision: row.revision, state: row.state, account_id: row.account_id, venue_id: row.venue_id, person_id: row.person_id, format: row.format, text: row.text, parts: row.parts,
    reply_to: row.reply_to, options: row.options, scheduled_at: row.scheduled_at, time_zone: row.time_zone,
    media: media!.results, posted: parts!.results, signoff: signoff!.results, signoff_path: path!.results,
  }
}

/** The account at its revision, which connecting, expiry and disconnecting raise. Its follower count is not part of it. */
async function account(ctx: ActionContext, id: string) {
  const row = await readAccount(ctx.db, id)
  return row && { id, revision: row.revision, state: row.state, network: row.network, handle: row.handle, network_user_id: row.network_user_id,
    owner_kind: row.owner_kind, owner_person_id: row.owner_person_id, automated_label: row.automated_label, bot: row.bot }
}

/** The venue at its revision, which every change to its rules, status and shared limit raises. */
async function venue(ctx: ActionContext, id: string) {
  const row = await readVenue(ctx.db, id)
  return row && { id, revision: row.revision, status: row.status, archived: row.archived, rules: row.rules, shared_limit: row.shared_limit }
}

/** The records one post's request rests on; `accountId` where the call names the account it goes out on. An account or venue the post does not have reads null. */
export async function postReads(ctx: ActionContext, itemId: string, accountId?: unknown): Promise<Reads> {
  const row = await readItem(ctx.db, itemId)
  const from = typeof accountId === 'string' ? accountId : row?.account_id ?? null
  return {
    'the post': row && await post(ctx, row, from),
    'the account': from && await account(ctx, from),
    'the venue': row?.venue_id ? await venue(ctx, row.venue_id) : null,
  }
}

/** The door saves at most 100 records for one request. */
const MOST = 100

/** The records every variant of a master rests on; one that joins or leaves the master changes the list too. */
export async function masterReads(ctx: ActionContext, masterId: string): Promise<Reads> {
  const master = await ctx.db.prepare('SELECT revision FROM stump_masters WHERE id=?').bind(masterId).first<{ revision: number }>()
  const { results } = await ctx.db.prepare('SELECT id FROM stump_items WHERE master_id=? ORDER BY created_at,id').bind(masterId).all<{ id: string }>()
  const reads: Reads = { 'the master': master }
  for (const { id } of results) reads[`post ${id}, its account or its venue`] = await postReads(ctx, id)
  return Object.keys(reads).length <= MOST ? reads : { 'the master or one of its posts': reads }
}
