import { parseCsv } from './csv.ts'
import { parseHttpUrl } from './url.ts'

const REQUIRED = ['Date', 'Post ID', 'Network', 'Profile', 'Link', 'Post']
const NETWORKS = new Map([
  ['x', 'x'], ['twitter', 'x'], ['x (twitter)', 'x'], ['linkedin', 'linkedin'],
  ['facebook', 'facebook'], ['instagram', 'instagram'], ['pinterest', 'pinterest'],
  ['tiktok', 'tiktok'], ['bluesky', 'bluesky'], ['youtube', 'youtube'], ['threads', 'threads'],
])
const COUNTS = new Map([
  ['Impressions', 'impressions'], ['Organic Impressions', 'organic_impressions'], ['Paid Impressions', 'paid_impressions'],
  ['Reach', 'reach'], ['Organic Reach', 'organic_reach'], ['Paid Reach', 'paid_reach'], ['Potential Reach', 'potential_reach'],
  ['Engagements', 'engagements'], ['Reactions', 'reactions'], ['Likes', 'likes'], ['Comments', 'comments'],
  ['Shares', 'shares'], ['Saves', 'saves'], ['Post Link Clicks', 'link_clicks'], ['Other Post Clicks', 'other_post_clicks'],
  ['Post Clicks (All)', 'post_clicks'], ['Other Engagements', 'other_engagements'], ['Video Views', 'video_views'],
  ['Organic Video Views', 'organic_video_views'], ['Paid Video Views', 'paid_video_views'],
])

export interface SproutPost {
  network: string
  network_id: string
  profile: string
  author: string | null
  url: string | null
  text: string
  posted_at: number
  metrics: Record<string, number>
}

/** Sprout uses the reporting user's time zone. The upload instructions specify UTC for offsetless dates. */
function publishedAt(value: string): number | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value)
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*(UTC|GMT|Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value)
  if (!iso && !us) return null
  const [year, month, day] = iso ? iso.slice(1, 4).map(Number) : [Number(us![3]) + (us![3]!.length === 2 ? 2000 : 0), Number(us![1]), Number(us![2])]
  const fields = (iso ?? us)!
  const meridiem = us?.[7]?.toUpperCase()
  let hour = Number(fields[4] ?? 0)
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    hour = hour % 12 + (meridiem === 'PM' ? 12 : 0)
  }
  const minute = Number(fields[5] ?? 0), second = Number(fields[6] ?? 0)
  if (hour > 23 || minute > 59 || second > 59 || !year || !month || !day || year < 100) return null
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  const zone = (iso?.[8] ?? us?.[8] ?? 'Z').toUpperCase().replace(/^(UTC|GMT)$/, 'Z').replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')
  const fraction = iso?.[7] ?? ''
  const time = Date.parse(date.toISOString().slice(0, 19) + fraction + zone)
  return Number.isFinite(time) ? time : null
}

function count(value: string): number | null {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return null
  const number = Number(value.replace(/,/g, ''))
  return Number.isSafeInteger(number) ? number : null
}

export function readSproutReport(text: string, maxRows: number) {
  const table = parseCsv(text, maxRows)
  // Sprout can include the report date range and active filters above the table.
  const records = [{ line: 1, cells: table.header }, ...table.rows]
  const headerIndex = records.findIndex(row => REQUIRED.every(name => row.cells.some(cell => cell.trim() === name)))
  if (headerIndex < 0) throw new Error('Choose the Post Performance CSV with Date, Post ID, Network, Profile, Link and Post columns.')
  const header = records[headerIndex]!.cells.map(cell => cell.trim())
  const columns = new Map(header.map((name, index) => [name, index]))
  if (columns.size !== header.length) throw new Error('The report repeats a column name.')
  const metricColumns = Array.from(COUNTS).filter(([name]) => columns.has(name))
  const posts: SproutPost[] = []
  const rejected: Array<{ line: number; reason: string }> = []
  const seen = new Set<string>()
  for (const { line, cells } of records.slice(headerIndex + 1)) {
    if (cells.every(cell => !cell.trim())) continue
    const get = (name: string) => cells[columns.get(name) ?? -1]?.trim() ?? ''
    const reject = (reason: string) => rejected.push({ line, reason: `Line ${line}: ${reason}` })
    const network = NETWORKS.get(get('Network').toLowerCase())
    const network_id = get('Post ID'), profile = get('Profile')
    const posted_at = publishedAt(get('Date'))
    const link = get('Link'), url = link ? parseHttpUrl(link) : null
    if (cells.length !== header.length) { reject('Wrong number of CSV columns.'); continue }
    if (!network_id || !profile) { reject('Post ID and Profile are required.'); continue }
    if (!network) { reject('Unknown or unsupported Network.'); continue }
    if (posted_at === null) { reject('Missing or invalid publication Date.'); continue }
    if (link && (!url || url.username || url.password)) { reject('Link must be a web URL without a username or password.'); continue }
    if (/story|(?:^|\s)ad(?:\s|$)|unpublished/i.test(get('Post Type'))) { reject('Stories, ad posts and unpublished posts are outside published post history.'); continue }
    const key = JSON.stringify([network, network_id])
    if (seen.has(key)) { reject('Duplicate Post ID on this network. The first valid row is used.'); continue }
    const metrics: Record<string, number> = {}
    const invalid: string[] = []
    for (const [label, field] of metricColumns) {
      const value = get(label)
      if (!value || /^(?:N\/A|[-–—])$/i.test(value)) continue
      const number = count(value)
      if (number === null) invalid.push(label)
      else metrics[field] = number
    }
    if (invalid.length) { reject(`Invalid count in ${invalid.join(', ')}. Correct the row and export it again.`); continue }
    seen.add(key)
    posts.push({ network, network_id, profile, author: get('Sent by') || null, url: url?.href ?? null,
      text: cells[columns.get('Post')!]!, posted_at, metrics })
  }
  return { posts, rejected }
}
