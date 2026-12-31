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
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import type { Json, MappingResult, ParsedRecord, SourceRecord } from '../../modules/import-kit/src/types.ts'
import { recheckItems } from '../data/recheck.ts'
import { draftTargetId, ImportInputError, mapRecord, parseBufferBundle, parsePostsFile, queuedTargetId, REJECTED_KIND, sentTargetId, toRecords, type BufferSummary, type ImportRow, type ImportWarning, type ParsedBuffer, type ParsedPosts, type RejectedRow } from '../lib/imports/index.ts'
import { NAMED, PUBLISHED } from '../lib/imports/buffer-graphql.ts'
import { postKey, postsDraftId, postsQueuedId, postsSentId, toolKey } from '../lib/imports/posts.ts'
import { onSlot, parseAt, validZone, type Slot, type Weekday } from '../publish/time.ts'
import { laterFigures, type Figures } from './figures.ts'
import { OPENING, pastWaiting, plannedAgain } from './past-waiting.ts'
import { postPlaces } from './post-places.ts'
import { BUFFER_IMPORT_TABLE, BUFFER_TARGETS, bufferId, POSTS_TARGETS, postsId, type BufferKind, type Value } from './social-targets.ts'
import { socialRowChanges, type PlanRow } from './social-changes.ts'

export const BUFFER_DESTINATION = 'stump-buffer', POSTS_DESTINATION = 'stump-posts'
/** What differs between Buffer's own file and a posts file (any other tool, under the name the file gives). */
interface Format {
  version: string; scope: string; idPrefix: string; nativeId(targetId: string): string
  read(text: string): ParsedBuffer | ParsedPosts
  /** The records one post there may already be here: queued, or a draft. */
  pending(update: string): string[]
  /** The record of that post once it is sent. */
  sent(update: string): string
}
const FORMATS: Record<'buffer' | 'posts', Format> = {
  buffer: { version: 'stump-buffer-1', scope: BUFFER_TARGETS, idPrefix: 'buf_', nativeId: bufferId, read: text => parseBufferBundle(text), pending: update => [queuedTargetId(update), draftTargetId(update)], sent: sentTargetId },
  posts: { version: 'stump-posts-1', scope: POSTS_TARGETS, idPrefix: 'pst_', nativeId: postsId, pending: update => [postsQueuedId(update), postsDraftId(update)], sent: postsSentId,
    read: text => parsePostsFile(text, (at, zone) => zone && !validZone(zone) ? null : zone || /(Z|[+-]\d{2}:\d{2})$/.test(at) ? parseAt(at, zone ?? 'UTC') : null) },
}
/** The states of a post that has not gone out and still can. */
const WAITS = ['draft', 'ready', 'held', 'paused', 'scheduled', 'failed']
const DAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const scheduleTarget = (profileId: string) => `buffer-schedule:${profileId}`

/** A row of the file that is already Stump's own record. */
export interface Existing { kind: 'account' | 'slots' | 'ledger_entry' | 'item'; source_id: string; id: string; name: string | null; reason: string }

/** What Stump holds now that the import could meet, read once per request. */
async function known(db: D1Database, { scope, idPrefix }: Format) {
  const ours = new Map((await db.prepare('SELECT target_id,kind,native_id FROM stump_buffer_imports WHERE substr(target_id,1,?)=?').bind(scope.length, scope).all<{ target_id: string; kind: BufferKind; native_id: string }>()).results.map(row => [row.target_id, row]))
  const oursAccounts = new Set([...ours.values()].filter(row => row.kind === 'account').map(row => row.native_id))
  const accounts = new Map<string, { id: string; handle: string }>()
  const held = (await db.prepare('SELECT id,network,handle,display_name FROM stump_accounts').all<{ id: string; network: string; handle: string; display_name: string | null }>()).results.filter(row => !oursAccounts.has(row.id))
  // Buffer knows a Facebook Page by its name, and a connected one goes by its username. A name two Pages share names neither.
  const named = held.filter(row => row.network === 'facebook').flatMap(row => [...new Set([row.display_name ?? '', row.handle].map(name => name.trim().toLowerCase()).filter(Boolean))].map(name => ({ key: `facebook|${name}`, row })))
  for (const { key, row } of named) if (named.filter(other => other.key === key).length === 1) accounts.set(key, { id: row.id, handle: row.handle })
  for (const row of held) {
    if (row.network !== 'facebook') accounts.set(`${row.network}|${row.handle.toLowerCase()}`, { id: row.id, handle: row.handle })
    // One an Undo kept is found by its id too: its owner may have connected it under a newer name.
    accounts.set(row.id, { id: row.id, handle: row.handle })
  }
  // Posts and entries this import wrote, with those an Undo kept because they were edited or sent since.
  const items = new Map((await db.prepare('SELECT i.id,i.state,i.network,i.account_id,i.scheduled_at,substr(COALESCE(i.text,i.parts->>0),1,?) AS words,a.handle FROM stump_items i LEFT JOIN stump_accounts a ON a.id=i.account_id WHERE substr(i.id,1,4)=?').bind(OPENING, idPrefix)
    .all<{ id: string; state: string; network: string; account_id: string | null; scheduled_at: number | null; words: string | null; handle: string | null }>()).results.map(row => [row.id, row]))
  const entries = new Set((await db.prepare('SELECT id FROM stump_ledger WHERE substr(id,1,4)=?').bind(idPrefix).all<{ id: string }>()).results.map(row => row.id))
  // Every published post by its place on the network: the ones Stump sent itself are in the old tool's list or the network's archive too.
  const placed = (await db.prepare("SELECT id,account_id,network,network_id,url FROM stump_ledger WHERE account_id IS NOT NULL AND route='published'").all<{ id: string; account_id: string; network: string; network_id: string | null; url: string | null }>()).results
  const places = new Map(placed.flatMap(row => postPlaces(row.account_id, row.network, row.network_id, row.url).map(place => [place, row.id] as const)))
  const slotted = new Set((await db.prepare('SELECT account_id FROM stump_queue_slots').all<{ account_id: string }>()).results.map(row => row.account_id))
  return { ours, accounts, slotted, items, entries, places }
}

/** The figures an earlier file gave a sent post stay where this one leaves them out. */
async function keepFigures(db: D1Database, sent: ImportRow[]) {
  const saved = new Map<string, Figures & { read_at?: number }>()
  for (const ids of jsonChunks(sent.map(row => row.sourceId))) {
    const { results } = await db.prepare(`SELECT target_id,value_json->>'$.results' AS results FROM ${BUFFER_IMPORT_TABLE}
      WHERE kind='ledger_entry' AND value_json->>'$.results' IS NOT NULL AND target_id IN (SELECT value FROM json_each(?))`).bind(ids).all<{ target_id: string; results: string }>()
    for (const row of results) saved.set(row.target_id, JSON.parse(row.results))
  }
  for (const { sourceId, payload } of sent) {
    const earlier = saved.get(sourceId), report = payload.results as Record<string, number>
    if (!earlier) continue
    const { values, from_earlier_report } = laterFigures(earlier, report)!
    // A file with no figure for the post read nothing: the reading is still the earlier one, with its time.
    if (!Object.keys(report).length && (earlier.read_at || payload.results_read_at)) payload.results_read_at = earlier.read_at ? new Date(earlier.read_at).toISOString() : null
    payload.results = values
    if (from_earlier_report) payload.from_earlier_report = from_earlier_report
  }
}

/** The handle as each network names it: an atproto handle or X username has no '@' (LinkedIn and Facebook give names). */
const handleOf = (network: string, handle: string) => NAMED.includes(network) ? handle.trim() : handle.trim().replace(/^@/, '')
const nameKey = (network: string, handle: string) => `${network}|${handleOf(network, handle).toLowerCase()}`

/**
 * Buffer's day-and-time slots for one channel, one queue slot each, in week
 * order: the account's slot list carries every posting slot Buffer had.
 */
function slotsOf(rows: ImportRow[]): Slot[] {
  const byDay = new Map<string, Set<string>>()
  for (const row of rows) { const day = String(row.payload.day), times = byDay.get(day) ?? new Set<string>(); times.add(String(row.payload.time)); byDay.set(day, times) }
  return DAYS.flatMap(day => [...byDay.get(day) ?? []].sort().map(time => ({ days: [day], times: [time] })))
}

/** The reader's result with every channel on a network the import does not take refused, with its posts and slots. */
function supportedOnly(parsed: ParsedBuffer): { rows: ImportRow[]; rejected: RejectedRow[]; summary: BufferSummary } {
  const refused = new Map<string, string>()
  for (const row of parsed.rows) {
    if (row.kind !== 'channel') continue
    const network = String(row.payload.network), group = network === 'facebook' && String(row.payload.channel_type ?? '').toLowerCase() === 'group'
    if (group || !PUBLISHED.includes(network)) refused.set(row.sourceId, group ? 'Facebook group' : network)
  }
  const rejected: RejectedRow[] = [...parsed.rejected], rows: ImportRow[] = []
  const refuse = (id: string, kind: string, reason: string) => rejected.push({ id, kind, line: null, reason, reasons: [reason] })
  for (const row of parsed.rows) {
    const channel = row.kind === 'channel' ? row.sourceId : String(row.payload.channel_key ?? '')
    const network = refused.get(channel)
    if (!network) { rows.push(row); continue }
    if (row.kind === 'channel') refuse(row.sourceId.slice('buffer-channel:'.length), 'channel', `The Buffer import does not take ${network} channels; this channel and its posts are not imported`)
    else if (row.kind !== 'slot') refuse(row.sourceId.slice(row.sourceId.indexOf(':') + 1), row.kind, `it is for a ${network} channel, which the Buffer import does not take`)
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
export async function bufferSource(db: D1Database, ownerId: string, name: 'buffer' | 'posts' = 'buffer') {
  const format = FORMATS[name], nativeId = format.nativeId, state = await known(db, format)
  let tool = 'Buffer'
  let summary: BufferSummary & { warnings?: string[] } | null = null, failure: string | null = null, rejected: Array<{ kind: string; sourceId: string; reason: string }> | null = null
  const mapped = new Map<string, Value>()
  const existing = new Map<string, Existing>()
  // Each channel's account in this request: the file's own (with its target) or one Stump already has.
  const accountFor = new Map<string, { id: string; target: string | null; slotted: boolean }>()
  // Each channel's slots and time zone as the reader read them, for the queued posts that sit in them.
  const scheduleFor = new Map<string, { zone: string | null; slots: Slot[] }>()
  // The names two of the file's own channels share, on a network that names accounts: neither says which one Stump already has.
  const shared = new Set<string>()

  const keep = (kind: Existing['kind'], sourceId: string, id: string, name: string | null, reason: string): MappingResult => {
    existing.set(`${kind}|${sourceId}`, { kind, source_id: sourceId, id, name, reason })
    return { effects: [], unmapped: [{ reason }] }
  }
  const effect = (kind: BufferKind, record: SourceRecord, value: Value): MappingResult => {
    mapped.set(`${kind}|${record.sourceId}`, value)
    return { effects: [{ targetKind: kind, targetId: record.sourceId, value }] }
  }

  /** The account Stump already has for one of the file's channels, by its name or by an earlier file. */
  const accountHeld = (sourceId: string, network: string, handle: string) => state.ours.has(sourceId) ? null
    : (shared.has(nameKey(network, handle)) ? undefined : state.accounts.get(nameKey(network, handle))) ?? state.accounts.get(nativeId(sourceId))

  function mapChannel(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, network = String(p.network), handle = handleOf(network, String(p.handle))
    const found = accountHeld(record.sourceId, network, handle)
    if (found) {
      accountFor.set(record.sourceId, { id: found.id, target: null, slotted: state.slotted.has(found.id) })
      return keep('account', record.sourceId, found.id, handle, `Stump already has ${network} ${found.handle} (${found.id}); it is kept as it is and ${tool}'s posts attach to it.`)
    }
    const id = nativeId(record.sourceId)
    accountFor.set(record.sourceId, { id, target: record.sourceId, slotted: false })
    return effect('account', record, { id, network, handle, display_name: (p.display_name as string | null) ?? handle, ...(p.instance ? { instance: p.instance } : {}) })
  }

  function mapSchedule(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, account = accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `schedule ${record.sourceId}: its channel is not imported` }
    if (account.slotted) return keep('slots', record.sourceId, account.id, null, `The account ${account.id} already has queue slots in Stump; they are kept as they are.`)
    return effect('slots', record, { account_id: account.id, account_target: account.target, time_zone: p.time_zone!, slots: p.slots!, created_by: ownerId })
  }

  /** Whether a post the tool has sent still waits here as well. */
  const copyWaits = (sourceId: string) => format.pending(sourceId.slice(sourceId.indexOf(':') + 1)).some(id => WAITS.includes(state.items.get(nativeId(id))?.state ?? ''))

  function mapSent(record: SourceRecord): MappingResult {
    // A post of a channel Stump cannot publish to has no account here: it is history, found by its network.
    const p = record.payload as Record<string, Json>, account = p.channel_key === null ? { id: null, target: null } : accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `sent ${record.sourceId}: its channel is not imported` }
    if (!state.ours.has(record.sourceId) && state.entries.has(nativeId(record.sourceId))) return keep('ledger_entry', record.sourceId, nativeId(record.sourceId), String(p.text).slice(0, 80), 'This post is already on the ledger; the entry is kept as it is.')
    if (account.id && !state.ours.has(record.sourceId)) {
      const own = nativeId(record.sourceId), at = postPlaces(account.id, String(p.network), p.network_id, p.url), there = at.map(place => state.places.get(place)).find(id => id && id !== own)
      // While a copy of this post still waits here, an entry of its own is what keeps that copy from going out again (publish/dispatch.ts sentElsewhere).
      if (there && !copyWaits(record.sourceId)) return keep('ledger_entry', record.sourceId, there, String(p.text).slice(0, 80), `This post is already on the ledger (${there}), with the same address. The entry is kept as it is, and this file's text and results for it are left out.`)
      for (const place of at) state.places.set(place, own)
    }
    const values = (p.results ?? {}) as Record<string, number>
    return effect('ledger_entry', record, {
      id: nativeId(record.sourceId), account_id: account.id, account_target: account.target, network: p.network!, url: p.url ?? null, network_id: p.network_id ?? null,
      text: p.text!, posted_at: Date.parse(String(p.posted_at)), results: Object.keys(values).length ? { values, ...(p.results_read_at ? { read_at: Date.parse(String(p.results_read_at)) } : {}), ...(p.from_earlier_report ? { from_earlier_report: p.from_earlier_report } : {}) } : null,
      ...(p.confirmed === false ? { confirmation: null } : {}), ...(p.by && p.by !== 'Buffer' ? { by: p.by } : {}), ...(p.campaign ? { campaign: p.campaign } : {}), ...(p.from ? { from: p.from } : {}),
    })
  }

  function mapPending(record: SourceRecord): MappingResult {
    const p = record.payload as Record<string, Json>, account = accountFor.get(String(p.channel_key))
    if (!account) return { effects: [], rejection: `${record.kind} ${record.sourceId}: its channel is not imported` }
    const draft = record.kind === 'buffer_draft', at = !draft && typeof p.scheduled_at === 'string' ? Date.parse(p.scheduled_at) : null
    // One Buffer post is one post here, also once Buffer moved it between its drafts and its queue, or an Undo kept it: two copies could both go out.
    const update = (p.import_ref as { update_id: string }).update_id, held = state.ours.has(record.sourceId) ? undefined
      : format.pending(update).map(nativeId).find(id => state.items.has(id))
    if (held) {
      const there = (p.source_post ?? p.buffer) as { status?: string; due_at?: string | null } | undefined, due = p.scheduled_at ?? there?.due_at
      return keep('item', record.sourceId, held, String(p.text).slice(0, 80), `Stump already has this post (${held}, ${state.items.get(held)!.state}); it is kept as it is. ${tool} now has it as ${String(there?.status ?? (draft ? 'draft' : 'scheduled')).replace(/_/g, ' ')}${due ? ` for ${String(due)}` : ''}. If its words or time changed there, change them here.`)
    }
    const schedule = scheduleFor.get(String(p.channel_key))
    return effect('item', record, {
      id: nativeId(record.sourceId), state: draft ? 'draft' : 'paused', network: p.network!, account_id: account.id, account_target: account.target, person_id: ownerId,
      text: p.text!, scheduled_at: at, time_zone: schedule?.zone ?? null, media: p.media ?? null, update_id: update,
      // A queued post that falls on one of the channel's slots sits in that slot, as it did in Buffer.
      queued: at !== null && !!schedule?.zone && onSlot(at, schedule.slots, schedule.zone),
      ...Object.fromEntries(['parts', 'pictures', 'link', 'content_warning', 'campaign', 'buffer', 'source_post'].filter(key => p[key]).map(key => [key, p[key]!])),
    })
  }

  /** The unsent posts of this tool Stump holds that this file no longer has as unsent, by name: those the tool has sent since, and those the file leaves out. Neither changes the copy here. */
  function unlisted({ rows, rejected }: Pick<ParsedPosts, 'rows' | 'rejected'>, from: string | null): string[] {
    // A row that cannot be read is in the file all the same, and its own reasons say what to mend.
    const key = (id: string) => from === null ? id : postKey(from, id), own = format.pending(from === null ? '' : `${toolKey(from)}:`)
    const update = (sourceId: string) => sourceId.slice(sourceId.indexOf(':') + 1)
    const listed = new Set([...rejected.map(row => key(row.id)), ...rows.filter(row => row.kind === 'queued' || row.kind === 'buffer_draft').map(row => update(row.sourceId))])
    const sent = new Set(rows.filter(row => row.kind === 'sent' && !state.ours.has(row.sourceId)).map(row => update(row.sourceId)))
    const waiting = [...state.ours.values()].filter(row => row.kind === 'item' && own.some(start => row.target_id.startsWith(start)) && !listed.has(update(row.target_id))
      && WAITS.includes(state.items.get(row.native_id)?.state ?? ''))
    const name = (posts: typeof waiting) => `${posts.slice(0, 30).map(row => {
      const { id, words, network, scheduled_at } = state.items.get(row.native_id)!
      return `"${words ?? ''}" (${network}, ${scheduled_at === null ? 'draft' : new Date(scheduled_at).toISOString()}, ${id})`
    }).join('; ')}${posts.length > 30 ? ' and more' : ''}`
    const recorded = (row: typeof waiting[number]) => state.ours.has(format.sent(update(row.target_id)))
    const out = waiting.filter(row => sent.has(update(row.target_id))), left = waiting.filter(row => !sent.has(update(row.target_id)) && !recorded(row))
    return [
      ...(out.length ? [`${tool} has sent ${out.length} ${out.length === 1 ? 'post' : 'posts'} Stump still holds: ${name(out)}. Apply this file: it records that, and the copy here does not go out again. Then discard the copy.`] : []),
      ...(left.length ? [`${left.length} unsent ${left.length === 1 ? 'post' : 'posts'} Stump holds from an earlier file ${left.length === 1 ? 'is' : 'are'} not in this one: ${name(left)}. Right after you emptied ${tool}'s queue that is what you should see. Otherwise somebody took them out of ${tool}: ask whether they should still go out here, and drop what should not with stump.drafts.revise discard. This import leaves them as they are.`] : []),
    ]
  }

  const source: ImportDoorRawSource = {
    format: 'raw',
    mapping: {
      version: format.version,
      map(record) {
        if (record.kind === REJECTED_KIND) return mapRecord(record as never)
        if (record.kind === 'channel') return mapChannel(record)
        if (record.kind === 'schedule') return mapSchedule(record)
        if (record.kind === 'sent') return mapSent(record)
        if (record.kind === 'queued' || record.kind === 'buffer_draft') return mapPending(record)
        return { effects: [], rejection: `unknown record kind "${record.kind}"` }
      },
    },
    async readRaw(upload) {
      let parsed: ParsedBuffer | ParsedPosts
      try { parsed = format.read(new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes)) }
      catch (error) { failure = error instanceof ImportInputError ? error.message : 'The file is not UTF-8 text.'; throw error }
      if ('from' in parsed) tool = parsed.from
      const read = 'from' in parsed ? parsed : supportedOnly(parsed), idsOf = (row: ImportRow) => format.pending(row.sourceId.slice(row.sourceId.indexOf(':') + 1)).map(nativeId)
      await keepFigures(db, read.rows.filter(row => row.kind === 'sent'))
      const planned = new Set(read.rows.filter(row => row.kind === 'queued' || row.kind === 'buffer_draft').flatMap(idsOf))
      const names = read.rows.filter(row => row.kind === 'channel' && NAMED.includes(String(row.payload.network))).map(row => nameKey(String(row.payload.network), String(row.payload.handle)))
      for (const [index, name] of names.entries()) if (names.indexOf(name) !== index) shared.add(name)
      const accounts = new Map(read.rows.filter(row => row.kind === 'channel').map(row => {
        const network = String(row.payload.network)
        const handle = handleOf(network, String(row.payload.handle))
        const held = accountHeld(row.sourceId, network, handle)
        // A name says which account it is only where its id does not: two shops can carry one name.
        return [row.sourceId, { account_id: held?.id ?? nativeId(row.sourceId), handle: held || state.ours.has(row.sourceId) || shared.has(nameKey(network, handle)) ? null : handle }]
      }))
      const fresh = read.rows.filter(row => row.kind === 'queued' && !idsOf(row).some(id => state.items.has(id)))
        .map(({ payload }) => ({ words: String((payload.parts as string[] | undefined)?.[0] ?? payload.text), network: String(payload.network), account_id: null, handle: null, ...accounts.get(String(payload.channel_key)), at: typeof payload.scheduled_at === 'string' ? payload.scheduled_at : null }))
      const notes = [...unlisted(read, 'from' in parsed ? parsed.from : null), ...plannedAgain(fresh, planned, state.items, tool), ...pastWaiting([...planned], state.items, tool), ...notesOf(parsed.warnings)]
      for (const name of shared) if (state.accounts.has(name)) notes.unshift(`Two of ${tool}'s channels are called "${name.slice(name.indexOf('|') + 1)}", as an account Stump already has is, and the file does not say which one that is. Each arrives as an account of its own that waits for its owner to connect it.`)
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
      // Channels first, then their schedules, then each post sent since that waits here too: until that is on record the copy
      // would go out again. Then what waits: a yes writes the first part of a large file, and whoever gave it looks for the
      // queue, not for last year's posts. Then what was sent, and each refused row with its reasons.
      const place = ({ kind, sourceId }: ParsedRecord) => kind === 'channel' ? 0 : kind === 'schedule' ? 1 : kind === 'sent' && copyWaits(sourceId) ? 2 : kind === 'queued' ? 3 : kind === 'buffer_draft' ? 4 : 5
      const ordered = records.map((record, index) => ({ record, index })).sort((a, b) => place(a.record) - place(b.record) || a.index - b.index).map(entry => entry.record)
      const refusedRows = toRecords({ rows: [], rejected: read.rejected })
      rejected = refusedRows.map(record => ({ kind: record.kind, sourceId: record.sourceId, reason: mapRecord(record).rejection! }))
      return [...ordered, ...refusedRows as ParsedRecord[]]
    },
  }
  return { source, summary: () => summary as Record<string, number | string[]> | null, rejected: () => rejected, failure: () => failure, existing: () => [...existing.values()], changes: (rows: PlanRow[]) => socialRowChanges(db, BUFFER_IMPORT_TABLE, rows, mapped) }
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
