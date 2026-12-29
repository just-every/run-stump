// A hand-off as D1 holds it and as both doors answer it (V1 "Records":
// Hand-off), with its history. States: open join_first held posted skipped expired.
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { CHANGE_WINDOW, DuplicateMatch } from '../drafting/duplicates.ts'
import { limitOf, rulesOf, type VenueRow } from '../venues/model.ts'

import type { ShowHn } from './show-hn.ts'

export const STATES = ['open', 'join_first', 'held', 'posted', 'skipped', 'expired'] as const
export type HandoffState = typeof STATES[number]
/** States that still wait on the named person. */
export const ACTIVE: readonly HandoffState[] = ['open', 'join_first', 'held']
export type { Lapse } from '../profile.ts'
import type { Lapse } from '../profile.ts'

export interface Fact { claim_id: string; text: string; proof: unknown }
/** Who holds a hand-off and why: a person until a review date, or a venue rule until it no longer applies. */
export interface Hold {
  kind: 'person' | 'rule'; reason: string; by: string | null; by_name: string | null; agent: { id: string; name: string } | null
  review_at: string | null; rule: string | null; source_url: string | null; at: string
  /** A shared-limit hold: when the venue next has room. */
  next_open_at?: string | null
  /** A near-duplicate hold (STUMP-TRUTH-004): the ledger entries and queued items the draft nearly repeats. */
  matches?: DuplicateMatch[]
  /** The company's near-duplicate window, and the setting that changes it. */
  window_days?: number; change_window?: typeof CHANGE_WINDOW
}

export interface HandoffRow {
  answer_review_id: string | null
  id: string; item_id: string | null; venue_id: string; person_id: string; product_id: string | null; state: HandoffState; due_at: number | null
  lapse: Lapse | null; rules: string; facts: string; disclosure_line: string | null; draft_text: string | null; talking_points: string; own_words: string | null
  own_words_required: number; attestation_required: number; join_steps: string; next_open_at: number | null; hold: string | null; thread_url: string | null
  url: string | null; ledger_id: string | null; campaign: string | null; agent: string | null; revision: number; created_by: string; created_at: number; updated_at: number
  show_hn: string | null
  route: 'handoff_draft' | 'handoff_brief' | null; recommends: number; confirmation: 'network' | 'person' | null; posted_at: number | null; attested_at: number | null
}

/** Whoever moves a hand-off: a person (and their agent), or the scheduled tick with neither. */
export interface Actor { db: D1Database; person: { id: string } | null; agent: { id: string; name?: string } | null; now(): number }

const json = <T,>(value: string | null, fallback: T): T => value === null ? fallback : JSON.parse(value) as T
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString()

export const showHnOf = (row: HandoffRow): ShowHn | null => json<ShowHn | null>(row.show_hn, null)

export const readHandoff = (db: D1Database, id: unknown) => typeof id === 'string' ? db.prepare('SELECT * FROM stump_handoffs WHERE id=?').bind(id).first<HandoffRow>() : Promise.resolve(null)

/** The hand-off a person may see: a poster sees only their own (STUMP-TEAM-001.2, STUMP-HANDOFF-001.6). */
export async function handoffOrRefuse(ctx: Pick<ActionContext, 'db' | 'person'>, id: unknown): Promise<HandoffRow> {
  const row = await readHandoff(ctx.db, id)
  if (!row || (ctx.person.role === 'poster' && row.person_id !== ctx.person.id)) refuse('not_found', { handoff_id: String(id) })
  return row
}

/** One history row: what happened, the states either side, who did it and the facts of it. */
export function history(actor: Actor, handoffId: string, action: string, from: HandoffState | null, to: HandoffState | null, detail: Record<string, unknown> = {}) {
  return actor.db.prepare('INSERT INTO stump_handoff_history(id,handoff_id,action,from_state,to_state,person_id,agent_id,detail,at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), handoffId, action, from, to, actor.person?.id ?? null, actor.agent?.id ?? null, JSON.stringify(detail), actor.now())
}

/**
 * Moves a hand-off from the state it was read in, with its history, guarded by
 * that state and revision so a move made meanwhile wins. Extra columns are set
 * in the same write.
 */
export function move(actor: Actor, row: Pick<HandoffRow, 'id' | 'state' | 'revision'>, to: HandoffState, action: string, set: Record<string, unknown> = {}, detail: Record<string, unknown> = {}, guard: { receiptId?: string; afterSave?: boolean } = {}): D1PreparedStatement[] {
  const columns = Object.keys(set)
  if (columns.some(column => !/^[a-z_]+$/.test(column))) throw new Error('Invalid hand-off column')
  const receipt = guard.receiptId ? ' AND EXISTS (SELECT 1 FROM stump_ledger WHERE id=? AND handoff_id=stump_handoffs.id)' : ''
  const assignments = ['state=?', 'revision=revision+1', 'updated_at=?', ...columns.map(column => `${column}=?`)].join(',')
  return [
    actor.db.prepare(`UPDATE stump_handoffs SET ${assignments} WHERE id=? AND state=? AND revision=?${receipt}${guard.afterSave ? ' AND changes()=1' : ''}`)
      .bind(to, actor.now(), ...columns.map(column => set[column]), row.id, row.state, row.revision, ...(guard.receiptId ? [guard.receiptId] : [])),
    actor.db.prepare(`INSERT INTO stump_handoff_history(id,handoff_id,action,from_state,to_state,person_id,agent_id,detail,at) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), row.id, action, row.state, to, actor.person?.id ?? null, actor.agent?.id ?? null, JSON.stringify(detail), actor.now()),
  ]
}

/** How the draft came to be: written through the AI provider, with the person's voice guide, and who prepared it (with `agent` on the record). */
export interface Drafted { ai: boolean; in_voice: boolean; by: { person_id: string; name: string | null } }

interface HistoryRow { action: string; from_state: string | null; to_state: string | null; person_id: string | null; agent_id: string | null; detail: string; at: number }

/** A saved draft is pinned at preparation. Only an edit made in this
 * hand-off can advance its pin. Older preparations have no recorded pin. */
export function boundRevision(history: HistoryRow[]): number | null {
  const last = history.findLast(entry => entry.action === 'edited' || entry.action === 'prepared')
  return last ? (JSON.parse(last.detail) as { item_revision?: number }).item_revision ?? null : null
}

/** The same binding for queries that read a hand-off as h without its full history. */
export const BOUND_REVISION = `(SELECT json_extract(e.detail,'$.item_revision') FROM stump_handoff_history e
  WHERE e.handoff_id=h.id AND e.action IN ('prepared','edited') ORDER BY e.at DESC,e.rowid DESC LIMIT 1)`

function revisionFor(db: D1Database, id: string) {
  return db.prepare(`SELECT ${BOUND_REVISION} AS revision FROM stump_handoffs h WHERE h.id=?`).bind(id).first<number>('revision')
}

export type DraftRevision = { revision: number; text: string | null }

/** An unpinned hand-off covers only a matching first draft. Compare stored
 * words before link tagging. A later save can change just the attachments. */
export function revisionFrom(pinned: number | null, draft: string | null, item: DraftRevision | null) {
  return pinned ?? (item?.revision === 1 && draft !== null && item.text === draft ? item.revision : null)
}

export async function coveredRevision(db: D1Database, row: HandoffRow, item: DraftRevision | null) {
  if (!row.item_id) return null
  return revisionFrom(await revisionFor(db, row.id), row.draft_text, item)
}

export function withdrawn(revision: number | null, current: number | null) {
  if (revision !== null && revision === current) return null
  const reason = revision === null ? 'The draft revision prepared for this hand-off is unknown.' : `Draft revision ${revision} was withdrawn.`
  return `${reason} ${current ? `Revision ${current} is now saved.` : 'The draft is unavailable.'} Do not use earlier copies or downloads. Review the saved draft in Compose before preparing another hand-off.`
}

/** The hand-off as both doors answer it: the venue's rules as they read now, the facts, the brief or draft, the hold and its history. */
export function handoffRecord(row: HandoffRow, venue: VenueRow, extra: { person_name: string | null; product_name: string | null; history: HistoryRow[]; flags: unknown[]; item: DraftRevision | null; draft_text: string | null; drafted?: Drafted | null; link?: string | null }) {
  const howTo = json<Record<string, unknown>>(venue.how_to_post, {})
  const hold = json<Hold | null>(row.hold, null)
  const revision = row.item_id ? boundRevision(extra.history) : null
  const current = extra.item?.revision ?? null
  // A personal hold keeps its original text for review. Warn about the
  // withdrawal separately, without changing the hold or recording a pin.
  const reviewing = revision === null && row.state === 'held' && hold?.kind === 'person'
  const withdrawal = row.item_id && (revision !== null || ACTIVE.includes(row.state))
    ? withdrawn(revisionFrom(revision, row.draft_text, extra.item), current) : null
  return {
    id: row.id, venue_id: row.venue_id, venue: { id: venue.id, name: venue.name, url: venue.url, kind: venue.kind, platform: venue.platform, how_to_post: howTo, shared_limit: limitOf(venue) },
    person_id: row.person_id, person_name: extra.person_name, product_id: row.product_id, product_name: extra.product_name, item_id: row.item_id, state: row.state, route: row.route,
    due_at: iso(row.due_at), lapse: row.lapse, show_hn: showHnOf(row), rules: rulesOf(venue), why: venue.why, thread_url: row.thread_url,
    item_revision: revision, current_item_revision: current, withdrawal,
    facts: json<Fact[]>(row.facts, []), disclosure_line: row.disclosure_line, draft_text: withdrawal && !reviewing ? null : extra.draft_text, link: withdrawal ? null : extra.link ?? null, talking_points: json<string[]>(row.talking_points, []),
    own_words: row.own_words, own_words_required: extra.draft_text === null, attestation_required: row.attestation_required === 1, recommends: row.recommends === 1,
    join_steps: json<string[]>(row.join_steps, []), next_open_at: iso(row.next_open_at), hold, flags: extra.flags,
    url: row.url, ledger_id: row.ledger_id, confirmation: row.confirmation, posted_at: iso(row.posted_at), attested_at: iso(row.attested_at),
    campaign: row.campaign, agent: json<{ id: string; name: string } | null>(row.agent, null), drafted: extra.drafted ?? null, revision: row.revision,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    history: extra.history.map(entry => ({ action: entry.action, from: entry.from_state, to: entry.to_state, person_id: entry.person_id, agent_id: entry.agent_id,
      detail: JSON.parse(entry.detail) as Record<string, unknown>, at: new Date(entry.at).toISOString() })),
  }
}
export type HandoffRecord = ReturnType<typeof handoffRecord>

export async function historyOf(db: D1Database, ids: string[]): Promise<Map<string, HistoryRow[]>> {
  const out = new Map<string, HistoryRow[]>(ids.map(id => [id, []]))
  if (!ids.length) return out
  const rows = (await db.prepare(`SELECT handoff_id,action,from_state,to_state,person_id,agent_id,detail,at FROM stump_handoff_history
    WHERE handoff_id IN (SELECT value FROM json_each(?)) ORDER BY at,rowid`).bind(JSON.stringify(ids)).all<HistoryRow & { handoff_id: string }>()).results
  for (const row of rows) out.get(row.handoff_id)!.push(row)
  return out
}
