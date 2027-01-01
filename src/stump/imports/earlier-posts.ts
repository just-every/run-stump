// What an earlier Buffer or posts file said of a past post stays where a later
// file leaves it out: its figures, its link and its ID on the network.
import { jsonChunks } from '../../modules/import-kit/src/d1/sets.ts'
import { anyXLink } from '../lib/imports/buffer.ts'
import type { ImportRow } from '../lib/imports/index.ts'
import { laterFigures, type Figures } from './figures.ts'
import { postPlaces } from './post-places.ts'
import { BUFFER_IMPORT_TABLE, BUFFER_TARGETS } from './social-targets.ts'

interface Address { url: string | null; network_id: string | null }
interface Saved extends Address { network: string; account_id: string | null; text: string; posted_at: number; results: (Figures & { read_at?: number }) | null }

const MINUTE = 60_000, DAY = 86_400_000
/** Whether a row is still the post saved under its ID. Whoever writes a posts file gives the IDs, and one used again names another post.
 * The words of a post can be edited, and a file can give its planned time first and the real one later. */
function samePost(saved: Saved, { network, text, posted_at }: ImportRow['payload']): boolean {
  const apart = Math.abs(saved.posted_at - Date.parse(String(posted_at)))
  return saved.network === network && (apart < MINUTE || apart < DAY && saved.text === text)
}

/** Whether two addresses can be one post's: nothing that both give may differ. X and Bluesky links carry the post's ID. */
function sameAddress(network: string, a: Address, b: Address): boolean {
  const place = (id: string | null, url: string | null) => postPlaces('', network, id, url)[0]
  const ids = [place(a.network_id, null), place(b.network_id, null)], links = [place(null, a.url), place(null, b.url)]
  const pairs = [ids, links, ...(network === 'x' || network === 'bluesky' ? [[ids[0], links[1]], [links[0], ids[1]]] : [])]
  return pairs.every(([one, other]) => !one || !other || one === other)
}

/** Fills in what these sent posts leave out. `accountOf` names the account each row's channel has here. */
export async function keepEarlier(db: D1Database, sent: ImportRow[], accountOf: (channel: string) => string | null): Promise<{ links: number }> {
  const held = new Map<string, Saved>(), kept = { links: 0 }
  for (const ids of jsonChunks(sent.map(row => row.sourceId))) {
    const { results } = await db.prepare(`SELECT target_id,value_json FROM ${BUFFER_IMPORT_TABLE}
      WHERE kind='ledger_entry' AND target_id IN (SELECT value FROM json_each(?))`).bind(ids).all<{ target_id: string; value_json: string }>()
    for (const row of results) held.set(row.target_id, JSON.parse(row.value_json) as Saved)
  }
  for (const { sourceId, payload } of sent) {
    const saved = held.get(sourceId)
    if (!saved || !samePost(saved, payload)) continue
    if (saved.results) keepFigures(saved.results, payload)
    if (saved.account_id !== (payload.channel_key === null ? null : accountOf(String(payload.channel_key)))) continue
    const given: Address = { url: payload.url as string | null, network_id: payload.network_id as string | null }
    // Buffer's old format gives no link: the reader made this one from the post's ID.
    if (sourceId.startsWith(BUFFER_TARGETS) && given.network_id && given.url === anyXLink(given.network_id)) given.url = null
    if (!sameAddress(saved.network, saved, given)) continue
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
