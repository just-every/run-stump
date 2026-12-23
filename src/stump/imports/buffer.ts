// Switching from Buffer (STUMP-IMPORT-001): the import door's buffer source.
// The file holds the answers of Buffer's GraphQL API, asked with the owner's own
// key ({ format: 'buffer-graphql', answers: [...] }), or the older v1 API bundle
//   { format, profiles[], updates{<profile_id>: {pending, sent}} },
// read whole by lib/imports. Pictures arrive as links and are fetched after the
// records exist (pictures.ts). Each channel becomes an account that waits for its
// owner to connect (Buffer's export carries no tokens), its posting schedule
// becomes the account's queue slots, its sent posts become published ledger
// entries with Buffer's statistics as imported results, and its queued posts
// become items in those slots, paused until the person confirms Buffer's queue
// is cleared (stump.calendar.plan release_import). An account Stump already
// has on the same network and handle is kept as it is, and the file's posts
// attach to it.
import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import type { Json, MappingResult, ParsedRecord, SourceRecord } from '../../modules/import-kit/src/types.ts'
import { recheckItems } from '../data/recheck.ts'
import { draftTargetId, ImportInputError, mapRecord, parseBufferBundle, queuedTargetId, REJECTED_KIND, sentTargetId, toRecords, type BufferSummary, type ImportRow, type ImportWarning, type ParsedBuffer, type RejectedRow } from '../lib/imports/index.ts'
import { onSlot, type Slot, type Weekday } from '../publish/time.ts'
import { BUFFER_IMPORT_TABLE, bufferId, type BufferKind, type Value } from './social-targets.ts'
import { socialRowChanges, type PlanRow } from './social-changes.ts'

export const BUFFER_DESTINATION = 'stump-buffer'
const MAPPING_VERSION = 'stump-buffer-1'
/** The networks Stump publishes to; a Buffer channel on any other network is refused by name, with its posts. */
const NETWORKS = ['x', 'bluesky', 'mastodon', 'linkedin']
const DAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const scheduleTarget = (profileId: string) => `buffer-schedule:${profileId}`

/** A row of the file that is already Stump's own record. */
export interface Existing { kind: 'account' | 'slots' | 'ledger_entry' | 'item'; source_id: string; id: string; name: string | null; reason: string }

/** What Stump holds now that the import could meet, read once per request. */
async function known(db: D1Database) {
  const ours = new Map((await db.prepare('SELECT target_id,kind,native_id FROM stump_buffer_imports').all<{ target_id: string; kind: BufferKind; native_id: string }>()).results.map(row => [row.target_id, row]))
  const oursAccounts = new Set([...ours.values()].filter(row => row.kind === 'account').map(row => row.native_id))
  const accounts = new Map<string, { id: string; handle: string }>()
  for (const row of (await db.prepare('SELECT id,network,handle FROM stump_accounts').all<{ id: string; network: string; handle: string }>()).results) {
    if (oursAccounts.has(row.id)) continue
    accounts.set(`${row.network}|${row.handle.toLowerCase()}`, { id: row.id, handle: row.handle })
    // One an Undo kept is found by its id too: its owner may have connected it under a newer name.
    accounts.set(row.id, { id: row.id, handle: row.handle })
  }
  // Posts and entries a Buffer import wrote, with those an Undo kept because they were edited or sent since.
  const items = new Map((await db.prepare("SELECT id,state FROM stump_items WHERE substr(id,1,4)='buf_'").all<{ id: string; state: string }>()).results.map(row => [row.id, row.state]))
  const entries = new Set((await db.prepare("SELECT id FROM stump_ledger WHERE substr(id,1,4)='buf_'").all<{ id: string }>()).results.map(row => row.id))
  const slotted = new Set((await db.prepare('SELECT account_id FROM stump_queue_slots').all<{ account_id: string }>()).results.map(row => row.account_id))
  return { ours, accounts, slotted, items, entries }
}

/** The handle as each network names it: an atproto handle or X username has no '@' (LinkedIn keeps its own form). */
const handleOf = (network: string, handle: string) => network === 'linkedin' ? handle.trim() : handle.trim().replace(/^@/, '')

/**
 * Buffer's day-and-time slots for one channel, one queue slot each, in week
 * order: the account's slot list carries every posting slot Buffer had.
 */
function slotsOf(rows: ImportRow[]): Slot[] {
  const byDay = new Map<string, Set<string>>()
  for (const row of rows) { const day = String(row.payload.day), times = byDay.get(day) ?? new Set<string>(); times.add(String(row.payload.time)); byDay.set(day, times) }
  return DAYS.flatMap(day => [...byDay.get(day) ?? []].sort().map(time => ({ days: [day], times: [time] })))
}

/** The reader's result with every channel on a network Stump does not publish to refused, with its posts and slots. */
function supportedOnly(parsed: ParsedBuffer): { rows: ImportRow[]; rejected: RejectedRow[]; summary: BufferSummary } {
  const refused = new Map<string, string>()
  for (const row of parsed.rows) if (row.kind === 'channel' && !NETWORKS.includes(String(row.payload.network))) refused.set(row.sourceId, String(row.payload.network))
  const rejected: RejectedRow[] = [...parsed.rejected], rows: ImportRow[] = []
  const refuse = (id: string, kind: string, reason: string) => rejected.push({ id, kind, line: null, reason, reasons: [reason] })
  for (const row of parsed.rows) {
    const channel = row.kind === 'channel' ? row.sourceId : String(row.payload.channel_key ?? '')
    const network = refused.get(channel)
    if (!network) { rows.push(row); continue }
    if (row.kind === 'channel') refuse(row.sourceId.slice('buffer-channel:'.length), 'channel', `Stump does not publish to ${network}; this channel and its posts are not imported`)
    else if (row.kind !== 'slot') refuse(row.sourceId.slice(row.sourceId.indexOf(':') + 1), row.kind, `its channel is on ${network}, which Stump does not publish to`)
  }
  const count = (kind: string) => rows.filter(row => row.kind === kind).length
  return { rows, rejected, summary: { ...parsed.summary, channels: count('channel'), sent: count('sent'), queued: count('queued'), drafts: count('buffer_draft'),
    posting_schedules: new Set(rows.filter(row => row.kind === 'slot').map(row => row.payload.channel_key)).size } }
}

/** The reader's notes as the review shows them: the first few of each kind, and how many more there are. */
function notesOf(warnings: ImportWarning[]): string[] {
  const byCode = new Map<string, string[]>()
  for (const warning of warnings) byCode.set(warning.code, [...byCode.get(warning.code) ?? [], warning.message])
  return [...byCode].flatMap(([code, messages]) => [...messages.slice(0, 10), ...(messages.length > 10 ? [`${messages.length - 10} more like these (${code.replace(/_/g, ' ')}).`] : [])])
}

/**
 * One request's source: its reader, its mapping (bound to what Stump holds now
 * and to the owner who imports) and the summary the reader counted.
 */
export async function bufferSource(db: D1Database, ownerId: string) {
  const state = await known(db)
  let summary: BufferSummary & { warnings?: string[] } | null = null, failure: string | null = null, rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  const mapped = new Map<string, Value>()
  const existing = new Map<string, Existing>()
  // Each channel's account in this request: the file's own (with its target) or one Stump already has.
  const accountFor = new Map<string, { id: string; target: string | null; slotted: boolean }>()
  // Each channel's slots and time zone as the reader read them, for the queued posts that sit in them.
  const scheduleFor = new Map<string, { zone: string | null; slots: Slot[] }>()

  const keep = (kind: Existing['kind'], sourceId: string, id: string, name: string | null, reason: string): MappingResult => {
    existing.set(`${kind}|${sourceId}`, { kind, source_id: sourceId, id, name, reason })
    return { effects: [], unmapped: [{ reason }] }
  }
  const effect = (kind: BufferKind, record: SourceRecord, value: Value): MappingResult => {
    mapped.set(`${kind}|${record.sourceId}`, value)
    return { effects: [{ targetKind: kind, targetId: record.sourceId, value }] }
  }

  function mapChannel(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, network = String(p.network), handle = handleOf(network, String(p.handle))
    const found = state.ours.has(record.sourceId) ? null : state.accounts.get(`${network}|${handle.toLowerCase()}`) ?? state.accounts.get(bufferId(record.sourceId))
    if (found) {
      accountFor.set(record.sourceId, { id: found.id, target: null, slotted: state.slotted.has(found.id) })
      return keep('account', record.sourceId, found.id, handle, `Stump already has ${network} ${found.handle} (${found.id}); it is kept as it is and Buffer's posts attach to it.`)
    }
    const id = bufferId(record.sourceId)
    accountFor.set(record.sourceId, { id, target: record.sourceId, slotted: false })
    return effect('account', record, { id, network, handle, display_name: (p.display_name as string | null) ?? handle, ...(p.instance ? { instance: p.instance } : {}) })
  }

  function mapSchedule(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, account = accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `schedule ${record.sourceId}: its channel is not imported` }
    if (account.slotted) return keep('slots', record.sourceId, account.id, null, `The account ${account.id} already has queue slots in Stump; they are kept as they are.`)
    return effect('slots', record, { account_id: account.id, account_target: account.target, time_zone: p.time_zone!, slots: p.slots!, created_by: ownerId })
  }

  function mapSent(record: SourceRecord): MappingResult {
    // A post of a channel Stump cannot publish to has no account here: it is history, found by its network.
    const p = record.payload as Record<string, Json>, account = p.channel_key === null ? { id: null, target: null } : accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `sent ${record.sourceId}: its channel is not imported` }
    if (!state.ours.has(record.sourceId) && state.entries.has(bufferId(record.sourceId))) return keep('ledger_entry', record.sourceId, bufferId(record.sourceId), String(p.text).slice(0, 80), 'This post is already on the ledger; the entry is kept as it is.')
    const values = (p.results ?? {}) as Record<string, number>
    return effect('ledger_entry', record, {
      id: bufferId(record.sourceId), account_id: account.id, account_target: account.target, network: p.network!, url: p.url ?? null, network_id: p.network_id ?? null,
      text: p.text!, posted_at: Date.parse(String(p.posted_at)), results: Object.keys(values).length ? { values, ...(p.results_read_at ? { read_at: Date.parse(String(p.results_read_at)) } : {}) } : null,
      ...(p.confirmed === false ? { confirmation: null } : {}), ...(p.by && p.by !== 'Buffer' ? { by: p.by } : {}), ...(p.campaign ? { campaign: p.campaign } : {}),
    })
  }

  function mapPending(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, account = accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `${record.kind} ${record.sourceId}: its channel is not imported` }
    const draft = record.kind === 'buffer_draft', at = !draft && typeof p.scheduled_at === 'string' ? Date.parse(p.scheduled_at) : null
    // One Buffer post is one post here, also once Buffer moved it between its drafts and its queue, or an Undo kept it: two copies could both go out.
    const update = (p.import_ref as { update_id: string }).update_id, held = state.ours.has(record.sourceId) ? undefined
      : [queuedTargetId(update), draftTargetId(update)].map(bufferId).find(id => state.items.has(id))
    if (held) {
      const buffer = p.buffer as { status?: string; due_at?: string | null } | undefined, due = p.scheduled_at ?? buffer?.due_at
      return keep('item', record.sourceId, held, String(p.text).slice(0, 80), `Stump already has this post (${held}, ${state.items.get(held)}); it is kept as it is. Buffer now has it as ${String(buffer?.status ?? (draft ? 'draft' : 'scheduled')).replace(/_/g, ' ')}${due ? ` for ${String(due)}` : ''}. If its words or time changed there, change them here.`)
    }
    const schedule = scheduleFor.get(String(p.channel_key))
    return effect('item', record, {
      id: bufferId(record.sourceId), state: draft ? 'draft' : 'paused', network: p.network!, account_id: account.id, account_target: account.target, person_id: ownerId,
      text: p.text!, scheduled_at: at, time_zone: schedule?.zone ?? null, media: p.media ?? null, update_id: update,
      // A queued post that falls on one of the channel's slots sits in that slot, as it did in Buffer.
      queued: at !== null && !!schedule?.zone && onSlot(at, schedule.slots, schedule.zone),
      ...Object.fromEntries(['parts', 'pictures', 'link', 'content_warning', 'campaign', 'buffer'].filter(key => p[key]).map(key => [key, p[key]!])),
    })
  }

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: MAPPING_VERSION,
      map(record) {
        if (record.kind === REJECTED_KIND) return mapRecord(record as never)
        if (record.kind === 'channel') return mapChannel(record)
        if (record.kind === 'schedule') return mapSchedule(record)
        if (record.kind === 'sent') return mapSent(record)
        if (record.kind === 'queued' || record.kind === 'buffer_draft') return mapPending(record)
        return { effects: [], rejection: `unknown record kind "${record.kind}"` }
      },
    },
    readRaw(upload) {
      let parsed: ParsedBuffer
      try { parsed = parseBufferBundle(new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes)) }
      catch (error) { failure = error instanceof ImportInputError ? error.message : 'The file is not UTF-8 text.'; throw error }
      const read = supportedOnly(parsed), notes = notesOf(parsed.warnings)
      summary = { ...read.summary, ...(notes.length ? { warnings: notes } : {}) }
      // Slots travel as one schedule per channel; the channel's other rows follow it.
      const slotRows = new Map<string, ImportRow[]>()
      for (const row of read.rows) if (row.kind === 'slot') slotRows.set(String(row.payload.channel_key), [...slotRows.get(String(row.payload.channel_key)) ?? [], row])
      const records: ParsedRecord[] = []
      for (const row of read.rows) {
        if (row.kind === 'slot') continue
        records.push({ kind: row.kind, sourceId: row.sourceId, payload: row.payload })
        if (row.kind !== 'channel') continue
        const zone = (row.payload.time_zone as string | null) ?? null, rows = slotRows.get(row.sourceId) ?? []
        scheduleFor.set(row.sourceId, { zone, slots: slotsOf(rows) })
        if (zone && rows.length) records.push({ kind: 'schedule', sourceId: scheduleTarget(row.sourceId.slice('buffer-channel:'.length)), payload: { channel_key: row.sourceId, time_zone: zone, slots: slotsOf(rows) as unknown as Json } })
      }
      // Channels first, then their schedules and posts, then each refused row with its reasons.
      const ordered = [...records.filter(record => record.kind === 'channel'), ...records.filter(record => record.kind !== 'channel')]
      const refusedRows = toRecords({ rows: [], rejected: read.rejected })
      rejected = refusedRows.map(record => ({ kind: record.kind, sourceId: record.sourceId, reason: mapRecord(record).rejection! }))
      return [...ordered, ...refusedRows as ParsedRecord[]]
    },
  }
  /** The unsent posts Stump holds that a newer file no longer has as unsent, by name: those Buffer has sent since, and those it leaves out. One under Buffer's other state is neither. */
  async function missing(gone: Array<{ kind: string; sourceId: string }>): Promise<string[]> {
    const names: string[] = [], out: string[] = []
    for (const { kind, sourceId } of gone) {
      if (kind !== 'queued' && kind !== 'buffer_draft') continue
      const update = sourceId.slice(sourceId.indexOf(':') + 1)
      if (existing.has(`item|${queuedTargetId(update)}`) || existing.has(`item|${draftTargetId(update)}`)) continue
      const row = await db.prepare(`SELECT COALESCE(n.text,n.parts->>0) AS text,n.network,n.scheduled_at FROM ${BUFFER_IMPORT_TABLE} i JOIN stump_items n ON n.id=i.native_id WHERE i.target_id=? AND n.state IN ('draft','held','ready','paused','scheduled','failed')`)
        .bind(sourceId).first<{ text: string | null; network: string; scheduled_at: number | null }>()
      if (row) (mapped.has(`ledger_entry|${sentTargetId(update)}`) ? out : names).push(`"${String(row.text ?? '').slice(0, 60)}" (${row.network}${row.scheduled_at === null ? ', draft' : `, ${new Date(row.scheduled_at).toISOString()}`})`)
    }
    const list = (posts: string[]) => `${posts.slice(0, 30).join('; ')}${posts.length > 30 ? ' and more' : ''}`
    return [
      ...(out.length ? [`Buffer has sent ${out.length} ${out.length === 1 ? 'post' : 'posts'} Stump still holds: ${list(out)}. Apply this file: it records that, and the copy here does not go out again. Then discard the copy.`] : []),
      ...(names.length ? [`${names.length} unsent ${names.length === 1 ? 'post' : 'posts'} Stump holds from an earlier file ${names.length === 1 ? 'is' : 'are'} not in this one: ${list(names)}. Right after you emptied Buffer's queue that is what you should see. Otherwise somebody took them out of Buffer: ask whether they should still go out here. Stump keeps them as they are.`] : []),
    ]
  }
  return { source, missing, summary: () => summary as Record<string, number | string[]> | null, rejected: () => rejected, failure: () => failure, existing: () => [...existing.values()], changes: (rows: PlanRow[]) => socialRowChanges(db, BUFFER_IMPORT_TABLE, rows, mapped) }
}

/** How many waiting posts one call checks: each check reads the calendar around it. */
const CHECKS = 60

/**
 * Runs the draft check on imported items still waiting for it, now that their
 * accounts exist, and stores the result in the item's flags (the check every
 * created item gets). The import's own marker is untouched: a check is not an
 * edit. Answers how many still wait for the next call.
 */
export async function checkImportedItems(db: D1Database, now: number): Promise<number> {
  const ids = await uncheckedItems(db)
  await recheckItems(db, ids.slice(0, CHECKS), now)
  return Math.max(0, ids.length - CHECKS)
}

/** Imported items still waiting for their draft check, in the order they are due. */
export const uncheckedItems = async (db: D1Database): Promise<string[]> =>
  (await db.prepare(`SELECT n.id FROM stump_items n JOIN stump_buffer_imports i ON i.kind='item' AND i.native_id=n.id
    WHERE EXISTS(SELECT 1 FROM json_each(n.flags) f WHERE json_extract(f.value,'$.code')='not_checked') ORDER BY n.scheduled_at,n.id`).all<{ id: string }>()).results.map(row => row.id)
