// What an earlier Buffer or posts file said of a past post stays where a later
// file leaves it out: its figures, its link and its ID on the network.
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { parseAtUri } from '../lib/bluesky/post.ts'
import { anyXLink } from '../lib/imports/buffer.ts'
import { xPostId } from '../lib/imports/hootsuite.ts'
import type { ImportRow } from '../lib/imports/index.ts'
import { laterFigures, type Figures } from './figures.ts'
import { postPlaces } from './post-places.ts'
import { BUFFER_IMPORT_TABLE, BUFFER_TARGETS } from './social-targets.ts'

interface Address { url: string | null; network_id: string | null }
interface Saved extends Address {
  network: string; account_id: string | null; account_target: string | null; history_account?: string; by?: string
  text: string; posted_at: number; results: (Figures & { read_at?: number }) | null
}

const MINUTE = 60_000, DAY = 86_400_000
/** On one account the words can be edited, or a planned time replaced by the real one. */
function closeInTime(saved: Saved, { text, posted_at }: ImportRow['payload']): boolean {
  const apart = Math.abs(saved.posted_at - Date.parse(String(posted_at)))
  return apart < MINUTE || apart < DAY && saved.text === text
}

/** Older history-only rows have only the author's label. Two missing account IDs prove nothing. */
function sameAuthor(saved: Saved, row: ImportRow['payload'], accountOf: (channel: string) => string | null) {
  if (row.channel_key !== null) return saved.account_id !== null && saved.account_id === accountOf(String(row.channel_key))
  if (saved.account_id !== null) return false
  return saved.history_account ? saved.history_account === row.history_account : !!saved.by && saved.by === row.by
}

/** Whether the two addresses are compatible. X and Bluesky links carry the post's ID. */
function compatible(network: string, a: Address, b: Address): boolean {
  const place = (id: string | null, url: string | null) => postPlaces('', network, id, url)[0]
  const ids = [place(a.network_id, null), place(b.network_id, null)], links = [place(null, a.url), place(null, b.url)]
  const pairs = [ids, links, ...(network === 'x' || network === 'bluesky' ? [[ids[0], links[1]], [links[0], ids[1]]] : [])]
  return pairs.every(([one, other]) => !one || !other || one === other)
}

/** Across accounts we need a positive match. A Bluesky record key alone can recur under another profile.
 * Compare whole IDs and links, allowing recognized X links to name the same status as an ID. */
function identityProblem(saved: Saved, row: ImportRow['payload'], given: Address, authorMatches: boolean): string | null {
  if (saved.network !== row.network) return 'The networks differ.'
  const status = (url: string | null) => saved.network === 'x' && url ? xPostId(url) : undefined
  const before = status(saved.url), after = status(given.url)
  const ids = new Set([saved.network_id, given.network_id, before, after].filter(Boolean))
  if (ids.size > 1 || saved.network === 'bluesky' && !compatible(saved.network, saved, given)) return 'The post IDs disagree.'
  if (saved.url && given.url) return saved.url === given.url || before && before === after ? null : 'The post links disagree.'
  if (saved.network === 'bluesky' && !authorMatches && saved.network_id && given.network_id) {
    return parseAtUri(saved.network_id)?.collection === 'app.bsky.feed.post' ? null : 'A Bluesky record key identifies a post only within one profile.'
  }
  if ((saved.network_id || before) && (given.network_id || after)) return null
  if (saved.network === 'x' && !compatible(saved.network, saved, given)) return 'The link and X status ID do not match.'
  if (!authorMatches) return 'The accounts differ and there is no matching post address.'
  if (!closeInTime(saved, row)) return 'Neither the time nor a post address identifies the saved post.'
  return null
}

// The prefix on a posts file's target is the record kind and the tool's name. The rest is the file's own ID.
const fileId = (target: string) => target.replace(/^[^:]+:[^:]+:/, '')
function accounts(saved: Saved, row: ImportRow['payload']) {
  const before = saved.account_target ? fileId(saved.account_target) : saved.account_id ?? saved.history_account ?? saved.by ?? 'unknown'
  const after = row.channel_key ? fileId(String(row.channel_key)) : String(row.history_account)
  return { before, after }
}

function reused(sourceId: string, saved: Saved, row: ImportRow['payload'], reason: string) {
  const { before, after } = accounts(saved, row)
  const correction = saved.network === 'bluesky'
    ? 'both files must give the same permanent post URL or the same complete at:// post URI in network_id'
    : 'include the same permanent post URL or network_id'
  return `Sent post ID "${fileId(sourceId)}" is already in the ledger for ${saved.network} account "${before}". This file uses it for ${row.network} account "${after}". ${reason} Give a different post its own lasting ID and use it in every later file. To correct the account, ${correction}. Preview the file again.`
}

/** An unchanged reading has no field difference. Keep the omitted figures for the review of an account correction. */
export interface AccountCorrection { id: string; before: string; after: string; kept: Record<string, number> }
interface Earlier { links: number; corrections: Map<string, AccountCorrection>; problem?: string }
/** Fills in what these sent posts leave out. `accountOf` names the account each row's channel has here. */
export async function keepEarlier(db: D1Database, sent: ImportRow[], accountOf: (channel: string) => string | null): Promise<Earlier> {
  const held = new Map<string, Saved>(), kept: Earlier = { links: 0, corrections: new Map() }
  for (const ids of jsonChunks(sent.map(row => row.sourceId))) {
    const { results } = await db.prepare(`SELECT target_id,value_json FROM ${BUFFER_IMPORT_TABLE}
      WHERE kind='ledger_entry' AND target_id IN (SELECT value FROM json_each(?))`).bind(ids).all<{ target_id: string; value_json: string }>()
    for (const row of results) held.set(row.target_id, JSON.parse(row.value_json) as Saved)
  }
  for (const { sourceId, payload } of sent) {
    const saved = held.get(sourceId)
    if (!saved) continue
    const given: Address = { url: payload.url as string | null, network_id: payload.network_id as string | null }
    const authorMatches = sameAuthor(saved, payload, accountOf)
    if (sourceId.startsWith(BUFFER_TARGETS)) {
      // Buffer's old format gives no link: the reader made this one from the post's ID.
      if (given.network_id && given.url === anyXLink(given.network_id)) given.url = null
      if (saved.network !== payload.network || !authorMatches || !closeInTime(saved, payload) || !compatible(saved.network, saved, given)) continue
    } else {
      // Merely withholding the figures would still replace the original entry and inherit its campaign.
      const reason = identityProblem(saved, payload, given, authorMatches)
      if (reason) return { ...kept, problem: reused(sourceId, saved, payload, reason) }
      if (!authorMatches) {
        const missing = Object.entries(saved.results?.values ?? {}).filter(([name]) => !Object.hasOwn(payload.results as object, name))
        kept.corrections.set(sourceId, { id: fileId(sourceId), ...accounts(saved, payload), kept: Object.fromEntries(missing) })
      } else if (payload.history_account && !saved.history_account) {
        // The older file established only the label. Keep its source shape so replaying it is a no-op.
        delete payload.history_account
      }
    }
    if (saved.results) keepFigures(saved.results, payload)
    if (!given.url && saved.url) {
      payload.url = saved.url; kept.links++
      // Buffer's link is the network's own word that the post is there.
      if (payload.confirmed === false) payload.confirmed = true
    }
    payload.network_id ??= saved.network_id
  }
  return kept
}

function keepFigures(earlier: NonNullable<Saved['results']>, payload: ImportRow['payload']) {
  const report = payload.results as Record<string, number>, { values, from_earlier_report } = laterFigures(earlier, report)!
  // A file with no figure for the post read nothing: the reading is still the earlier one, with its time.
  if (!Object.keys(report).length && (earlier.read_at || payload.results_read_at)) payload.results_read_at = earlier.read_at ? new Date(earlier.read_at).toISOString() : null
  payload.results = values
  if (from_earlier_report) payload.from_earlier_report = from_earlier_report
}
