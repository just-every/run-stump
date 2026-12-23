import { shownHandle } from '../accounts/handle.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { noticeSummary } from '../notices/list.ts'
import { EDITORS } from '../people/roles.ts'

export const CALENDAR_STATES = ['scheduled', 'paused', 'handed_off', 'uncertain', 'posted'] as const
export const CALENDAR_FILTERS = ['account_id', 'person_id', 'venue_id', 'campaign', 'state'] as const
export type CalendarState = typeof CALENDAR_STATES[number]

export interface CalendarEntry {
  id: string
  source: 'item' | 'handoff' | 'ledger'
  state: CalendarState
  at: string
  time_zone: string
  target_url: string | null
  next_step: string | null
  text: string | null
  account_id: string | null
  account_handle: string | null
  network: string | null
  person_id: string | null
  person_name: string | null
  venue_id: string | null
  venue_name: string | null
  product_id: string | null
  product_name: string | null
  campaign: string | null
  revision: number | null
  can_reschedule: boolean
}

/** `paused`: what a Pause covers now, all publishing (account_id null) or one account, so reading the calendar also says whether anything goes out. */
export interface CalendarRange { items: CalendarEntry[]; next_offset: number | null; paused: Array<{ scope: string; account_id: string | null }>
  /** How many things need the caller now, and whether a mail tells anybody about them (src/stump/notices/). */
  needs_you: Awaited<ReturnType<typeof noticeSummary>> }

function day(value: unknown, field: string) {
  const ms = Date.parse(`${String(value)}T00:00:00.000Z`)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    refuse('invalid_arguments', { field, reason: 'Use a real calendar date in YYYY-MM-DD format.' })
  return ms
}

// A post a Pause stopped keeps its place, as paused. So does an import that
// waits for its release, with that step in next_step: only its release moves it.
// Completed hand-offs and native publications are represented by their ledger
// entries. Imports can also have ledger entries without a corresponding item.
const ENTRIES = `
  SELECT 'item' AS source, id, state, scheduled_at AS at,
    COALESCE(text,json_extract(parts,'$[0]')) AS text, account_id, network, person_id, venue_id, product_id, campaign, revision,
    COALESCE(time_zone,'UTC') AS time_zone, json_extract(reply_to,'$.url') AS target_url,
    CASE WHEN json_extract(hold,'$.kind')='import' AND json_extract(hold,'$.clearance.id') IS NOT NULL
      THEN 'Its removal from the old tool is recorded. It waits until it is released here.' ELSE json_extract(hold,'$.reason') END AS next_step
    FROM stump_items WHERE state IN ('scheduled','paused','uncertain') AND scheduled_at>=?1 AND scheduled_at<?2
  UNION ALL
  SELECT 'handoff', h.id, 'handed_off', COALESCE(h.due_at,h.created_at),
    COALESCE(h.draft_text,json_extract(h.talking_points,'$[0]')), i.account_id, i.network, h.person_id,
    h.venue_id, h.product_id, COALESCE(h.campaign,i.campaign), h.revision, COALESCE(i.time_zone,'UTC'), h.thread_url,
    json_extract(h.hold,'$.reason')
    FROM stump_handoffs h LEFT JOIN stump_items i ON i.id=h.item_id
    WHERE h.state IN ('open','join_first','held') AND COALESCE(h.due_at,h.created_at)>=?1 AND COALESCE(h.due_at,h.created_at)<?2
  UNION ALL
  SELECT 'ledger', l.id, 'posted', COALESCE(l.posted_at,l.created_at), l.text,l.account_id,l.network,l.person_id,
    l.venue_id,l.product_id,l.campaign,l.revision,COALESCE(i.time_zone,'UTC'),l.url,NULL
    FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id
    WHERE l.state='posted' AND COALESCE(l.posted_at,l.created_at)>=?1 AND COALESCE(l.posted_at,l.created_at)<?2
  UNION ALL
  SELECT 'item', i.id, 'posted', i.posted_at, COALESCE(i.text,json_extract(i.parts,'$[0]')), i.account_id,
    i.network, i.person_id, i.venue_id, i.product_id, i.campaign, i.revision, COALESCE(i.time_zone,'UTC'), i.url, NULL
    FROM stump_items i WHERE i.state='posted' AND i.posted_at>=?1 AND i.posted_at<?2
      AND NOT EXISTS(SELECT 1 FROM stump_ledger l WHERE l.item_id=i.id)`

/** One page of a UTC date range, with an inclusive start and exclusive end. */
export async function calendarRange(args: Args, ctx: ActionContext): Promise<CalendarRange> {
  const from = day(args.from, 'from'), to = day(args.to, 'to')
  if (to <= from || to - from > 93 * 86_400_000)
    refuse('invalid_arguments', { field: 'to', reason: 'Choose an end date after the start, within 93 days.' })
  const poster = ctx.person.role === 'poster' ? ctx.person.id : null
  const filters = CALENDAR_FILTERS.filter(field => typeof args[field] === 'string')
  const offset = Number(args.offset ?? 0), limit = 200
  type Row = Omit<CalendarEntry, 'at' | 'can_reschedule' | 'account_handle'> & {
    at: number; account_handle: string | null; owner_kind: string | null; owner_person_id: string | null; account_state: string | null
  }
  // The installation has one company's D1. Posters get only their own entries
  // and cannot learn the handle or ID of an account they don't own (STUMP-TEAM-001).
  const { results } = await ctx.db.prepare(`WITH entries AS (${ENTRIES}), visible AS (
    SELECT e.id,e.source,e.state,e.at,substr(e.text,1,280) AS text,
      CASE WHEN ?3 IS NULL THEN e.account_id ELSE a.id END AS account_id,a.handle AS account_handle,
      e.network,e.person_id,p.display_name AS person_name,e.venue_id,v.name AS venue_name,
      e.product_id,b.name AS product_name,e.campaign,e.revision,e.time_zone,COALESCE(e.target_url,v.url) AS target_url,e.next_step,a.owner_kind,a.owner_person_id,a.state AS account_state
    FROM entries e
    LEFT JOIN stump_accounts a ON a.id=e.account_id AND (?3 IS NULL OR a.owner_person_id=?3)
    LEFT JOIN stump_people p ON p.id=e.person_id LEFT JOIN stump_venues v ON v.id=e.venue_id
    LEFT JOIN stump_products b ON b.id=e.product_id
    WHERE (?3 IS NULL OR e.person_id=?3)
  )
  SELECT * FROM visible ${filters.length ? `WHERE ${filters.map(field => `${field}=?`).join(' AND ')}` : ''}
  ORDER BY at,source,id LIMIT ? OFFSET ?`)
    .bind(from, to, poster, ...filters.map(field => args[field]), limit + 1, offset).all<Row>()
  return {
    items: results.slice(0, limit).map(({ at, owner_kind, owner_person_id, account_state, ...row }) => ({
      ...row, at: new Date(at).toISOString(),
      account_handle: row.account_handle && row.network ? shownHandle({ network: row.network, handle: row.account_handle }) : row.account_handle,
      can_reschedule: (row.state === 'scheduled' || row.state === 'paused' && row.next_step === null) && account_state === 'connected' && EDITORS.includes(ctx.person.role)
        && (owner_kind === 'company' || owner_person_id === ctx.person.id),
    })),
    needs_you: await noticeSummary(ctx),
    next_offset: results.length > limit ? offset + limit : null,
    // A poster sees only the Pause over all publishing and over their own accounts (STUMP-TEAM-001).
    paused: (await ctx.db.prepare(`SELECT scope,account_id FROM stump_pause WHERE ?1 IS NULL OR scope='all'
      OR account_id IN (SELECT id FROM stump_accounts WHERE owner_kind='person' AND owner_person_id=?1) ORDER BY paused_at`).bind(poster).all<{ scope: string; account_id: string | null }>()).results,
  }
}
