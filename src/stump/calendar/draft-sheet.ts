// STUMP-PLAN-006, draft rows only. Read the sheet locally and check the proposed
// text, including any link, through the same draft checks that will run on save.
import { draftPlan, planTime, sheetRow, webUrl, type DraftPlan, type PlanInput, type PlanItem } from '../drafting/plan.ts'
import type { Flag } from '../drafting/records.ts'
import { parseCsv } from '../lib/imports/csv.ts'
import { NETWORK_LIMITS, type Network } from '../lib/text/index.ts'
import type { PublicVenue } from '../venues/model.ts'
import type { Team } from '../ui/types.ts'
import type { PlanProduct } from './turns.ts'

export type PlanVenue = Pick<PublicVenue, 'id' | 'name' | 'revision' | 'platform' | 'status' | 'archived' | 'rules' | 'shared_limit' | 'how_to_post' | 'products' | 'routes'>
export interface PlanData { drafts: PlanItem[]; venues: PlanVenue[]; products: PlanProduct[]; person: { id: string; role: string }; team: Team }
export interface SheetDraft {
  product_id: string; venue_id: string; text: string; network: Network; campaign?: string; draft_plan: PlanInput
}
export interface SheetRow {
  line: number; label: string; status: 'new' | 'saved' | 'existing' | 'repeat' | 'conflict' | 'invalid'
  reason?: string; item?: PlanItem; draft?: SheetDraft; flags?: Flag[]; plan?: DraftPlan; count?: { count: number; limit: number }
}
export type CheckRow = (row: SheetDraft) => Promise<{ plan: DraftPlan; check: { flags: Flag[]; counts: Array<{ count: number; limit: number }> } }>
const required = ['product', 'venue', 'network', 'time', 'text']
const known = [...required, 'ref', 'note', 'link', 'campaign', 'thread_url', 'flair', 'account', 'media_url']
export const sheetHeader = 'ref,product,venue,network,time,text,link,campaign,thread_url,flair,note'
const fold = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
function byName<T extends { name: string }>(all: T[], name: string, kind: string) {
  const found = all.filter(entry => fold(entry.name) === fold(name))
  if (found.length !== 1) throw new Error(found.length ? `More than one ${kind} is named “${name}”.` : `Unknown ${kind} “${name}”.`)
  return found[0]!
}

function readRow(cells: Record<string, string>, line: number, data: PlanData): SheetDraft {
  for (const key of required) if (!cells[key]) throw new Error(`Missing ${key}.`)
  if (cells.account || cells.media_url) throw new Error('Remove account and media URL values. This sheet takes text drafts only.')
  const product = byName(data.products, cells.product, 'product'), venue = byName(data.venues, cells.venue, 'venue')
  const network = fold(cells.network) as Network
  if (!Object.hasOwn(NETWORK_LIMITS, network)) throw new Error(`Unknown draft network “${cells.network}”.`)
  const platform = fold(venue.platform ?? '')
  if (platform && Object.hasOwn(NETWORK_LIMITS, platform) && platform !== network) throw new Error(`${venue.name} is on ${venue.platform}.`)
  const time = planTime(cells.time)
  if (!time) throw new Error('Use a real date as YYYY-MM-DD, optionally with HH:mm (UTC).')
  if (cells.link && !webUrl(cells.link)) throw new Error('Give the full web address in link.')
  if (cells.thread_url && !webUrl(cells.thread_url)) throw new Error('Give the full web address in thread_url.')
  const text = cells.link && !cells.text.split(/\s+/).includes(cells.link) ? `${cells.text} ${cells.link}` : cells.text
  for (const [field, limit] of Object.entries({ ref: 100, note: 1000, campaign: 120, flair: 120, thread_url: 2048, link: 2048, text: 25000 }))
    if ((field === 'text' ? text : cells[field] ?? '').length > limit) throw new Error(`Shorten ${field} to ${limit} characters.`)
  const { ref, note, thread_url, flair, campaign } = cells
  return {
    product_id: product.id, venue_id: venue.id, network, text, ...(campaign ? { campaign } : {}),
    draft_plan: { time, line, product_revision: product.revision, venue_revision: venue.revision,
      ...(ref ? { ref } : {}), ...(note ? { note } : {}), ...(flair ? { flair } : {}), ...(thread_url ? { thread_url } : {}) },
  }
}

function repeat(entry: SheetRow, line: number) {
  entry.status = 'repeat'
  entry.reason = `Same as line ${line}.`
}

export async function previewSheet(csv: string, data: PlanData, check: CheckRow): Promise<SheetRow[]> {
  // Textareas normalise newlines. A multiline field pasted back from a file is the same row.
  const table = parseCsv(csv.replace(/\r\n?/g, '\n'), 100), header = table.header.map(key => fold(key).replaceAll(' ', '_'))
  if (!table.rows.length) throw new Error('Add a draft below the column names.')
  if (new Set(header).size !== header.length || header.includes('')) throw new Error('Give each column a distinct name.')
  for (const name of required) if (!header.includes(name)) throw new Error(`Add the ${name} column.`)
  for (const name of header) if (!known.includes(name)) throw new Error(`Unrecognised column “${name}”. Check the column names.`)
  const existing = new Map<string, PlanItem>(), references = new Map<string, PlanItem>()
  for (const draft of data.drafts) {
    const source = draftPlan(draft.options)?.source
    if (source) existing.set(source.row, draft)
    if (source?.ref) references.set(source.ref, draft)
  }
  const rows: SheetRow[] = [], seen = new Map<string, number>(), refs = new Map<string, Set<string>>()
  const contents = new Map<number, string>()
  for (const { line, cells } of table.rows) {
    const values = Object.fromEntries(header.map((key, col) => [key, cells[col]?.trim() ?? '']))
    const label = [values.ref, values.product, values.venue].filter(Boolean).join(' · ')
    try {
      if (cells.length !== header.length) throw new Error(`Expected ${header.length} cells, found ${cells.length}. Quote text containing commas.`)
      const draft = readRow(values, line, data)
      const row = await sheetRow(draft, draft.draft_plan), ref = draft.draft_plan.ref
      contents.set(line, row)
      if (ref) {
        const versions = refs.get(ref) ?? new Set()
        versions.add(row)
        refs.set(ref, versions)
      }
      rows.push({ line, label, draft, status: 'new' })
    } catch (error) {
      // A renamed product or venue can make the old sheet unreadable. The
      // reference still leads to the saved draft if the columns line up.
      const item = cells.length === header.length && values.ref ? references.get(values.ref) : undefined
      rows.push({ line, label, status: 'invalid', reason: (error as Error).message, item })
    }
  }

  for (const entry of rows) {
    if (!entry.draft) continue
    const ref = entry.draft.draft_plan.ref, row = contents.get(entry.line)!
    const other = ref ? references.get(ref) : undefined
    const saved = existing.get(row)
    // Check each distinct reference before treating equal content as a repeat.
    // An old reference can be unavailable while the next line is safe to save.
    const identity = saved?.id ?? JSON.stringify([row, ref])
    if (other && other !== saved) {
      entry.status = 'conflict'
      entry.reason = 'This reference has different wording or details. Review the saved draft.'
      entry.item = other
    } else if (saved && ref && !other) {
      entry.status = 'conflict'
      entry.reason = 'These details already belong to a saved draft. A different ref alone cannot create another draft or rename the original.'
      entry.item = saved
    } else if (!saved && ref && refs.get(ref)!.size > 1) {
      entry.status = 'conflict'
      entry.reason = `Different rows use “${ref}”. Resolve them before saving either.`
    } else if (seen.has(identity)) {
      repeat(entry, seen.get(identity)!)
    } else {
      seen.set(identity, entry.line)
      if (saved) {
        entry.status = 'existing'
        entry.item = saved
        entry.reason = `Already saved. Keeping revision ${saved.revision}.`
      }
    }
  }

  // Bound in-flight reads and retain the sheet order even when checks finish out of order.
  const waiting = rows.filter(row => row.status === 'new')
  for (let i = 0; i < waiting.length; i += 4) await Promise.all(waiting.slice(i, i + 4).map(async entry => {
    const { plan, check: result } = await check(entry.draft!)
    entry.flags = result.flags
    entry.count = result.counts[0]
    entry.plan = plan
    const conflict = result.flags.find(flag => flag.code === 'sheet_conflict')
    if (conflict) {
      entry.status = 'conflict'
      entry.reason = String(conflict.reason)
      entry.flags = result.flags.filter(flag => flag !== conflict)
    } else if (result.flags.some(flag => flag.blocking)) entry.status = 'invalid'
  }))
  // Two new refs for the same contribution cannot both be stored. Never let
  // the order of the file decide which reference survives the next import.
  const candidates = new Map<string, SheetRow[]>()
  for (const entry of waiting) if (entry.status === 'new') {
    const row = contents.get(entry.line)!
    const group = candidates.get(row) ?? []
    group.push(entry)
    candidates.set(row, group)
  }
  for (const group of candidates.values()) if (group.length > 1) {
    // If only one copy names the contribution, keep its reference.
    const named = group.filter(entry => entry.draft?.draft_plan.ref)
    if (named.length === 1) {
      for (const entry of group) if (entry !== named[0]) repeat(entry, named[0]!.line)
      continue
    }
    const lines = group.map(entry => entry.line).join(', ')
    for (const entry of group) {
      entry.status = 'conflict'
      entry.reason = `Lines ${lines} have the same details under different references. Keep one line or change the note, date or text for a separate draft.`
    }
  }
  return rows
}

/** New results are tied to the precise drafts, product records and rules the editor saw. */
export function planVersion(data: PlanData) {
  return JSON.stringify([data.products, data.venues, data.drafts].map(records =>
    records.map(record => [record.id, record.revision, 'flags' in record ? record.flags.filter(f => f.blocking) : null])
      .sort(([a], [b]) => String(a).localeCompare(String(b)))))
}

export async function saveSheet(rows: SheetRow[], save: (row: SheetDraft) => Promise<PlanItem>, explain: (error: unknown) => string) {
  const result: SheetRow[] = []
  for (const row of rows) {
    if (row.status !== 'new' || !row.draft) { result.push(row); continue }
    try { result.push({ ...row, status: 'saved', item: await save(row.draft) }) }
    catch (error) { result.push({ ...row, status: 'conflict', reason: `${explain(error)} Preview again to reconcile this line.` }) }
  }
  return result
}

/** Don't pair a previous revision or choice with a newer rotation. A concurrent
 * edit or a write whose reply was lost needs a fresh, read-only preview. */
export async function reconcileSheet(csv: string, before: PlanData, rows: SheetRow[], current: PlanData, check: CheckRow) {
  const saved = rows.flatMap(row => row.status === 'saved' && row.item ? [row.item] : [])
  const expected = { ...before, drafts: before.drafts.concat(saved) }
  const changed = planVersion(expected) !== planVersion(current)
  return { changed, data: current, rows: changed ? await previewSheet(csv, current, check) : rows }
}
