import { parseCsv } from './csv.ts'
import { parseHttpUrl } from './url.ts'

const REQUIRED = ['Date', 'Post ID', 'Network', 'Profile', 'Link', 'Post']
const STATUS_COLUMNS = ['Published Status', 'Post Status', 'Status']
const NETWORKS = new Map([
  ['x', 'x'], ['twitter', 'x'], ['x (twitter)', 'x'], ['linkedin', 'linkedin'],
  ['facebook', 'facebook'], ['instagram', 'instagram'], ['pinterest', 'pinterest'],
  ['tiktok', 'tiktok'], ['bluesky', 'bluesky'], ['youtube', 'youtube'], ['threads', 'threads'],
])
const COUNTS = new Map([
  ['Impressions', 'impressions'], ['Organic Impressions', 'organic_impressions'], ['Paid Impressions', 'paid_impressions'],
  ['Reach', 'reach'], ['Organic Reach', 'organic_reach'], ['Paid Reach', 'paid_reach'], ['Potential Reach', 'potential_reach'],
  ['Engagements', 'engagements'], ['Reactions', 'reactions'], ['Likes', 'likes'], ['Comments', 'comments'],
  ['Dislikes', 'dislikes'], ['Love Reactions', 'love_reactions'], ['Haha Reactions', 'haha_reactions'],
  ['Wow Reactions', 'wow_reactions'], ['Sad Reactions', 'sad_reactions'], ['Angry Reactions', 'angry_reactions'],
  ['Shares', 'shares'], ['Saves', 'saves'], ['Post Link Clicks', 'link_clicks'], ['Other Post Clicks', 'other_post_clicks'],
  ['Post Clicks (All)', 'post_clicks'], ['Other Engagements', 'other_engagements'], ['Video Views', 'video_views'],
  ['Organic Video Views', 'organic_video_views'], ['Paid Video Views', 'paid_video_views'],
  ['Negative Feedback', 'negative_feedback'], ['Subscribers Gained from Video', 'subscribers_gained_from_video'],
  ['Card Clicks', 'card_clicks'], ['Partial Video Views', 'partial_video_views'],
  ['Organic Partial Video Views', 'organic_partial_video_views'], ['Paid Partial Video Views', 'paid_partial_video_views'],
  ['Full Video Views', 'full_video_views'], ['Organic Full Video Views', 'organic_full_video_views'],
  ['Paid Full Video Views', 'paid_full_video_views'], ['Story Taps Back', 'story_taps_back'],
  ['Story Taps Forward', 'story_taps_forward'], ['Story Exits', 'story_exits'],
  ['Video Added to Playlists', 'video_added_to_playlists'], ['Subscribers Lost from Video', 'subscribers_lost_from_video'],
  ['Video Removed from Playlists', 'video_removed_from_playlists'], ['SproutLink Clicks', 'sproutlink_clicks'],
  ['Advocacy Shares', 'advocacy_shares'], ['Advocacy Potential Reach', 'advocacy_potential_reach'],
  ['Advocacy Engagements', 'advocacy_engagements'], ['Advocacy Story Views', 'advocacy_story_views'], ['Advocacy Likes', 'advocacy_likes'],
])
const RATE = 'Engagement Rate (per impression)'
const RATE_KEY = 'engagement_rate_per_impression'
const SAVED_COLUMNS = new Set([...REQUIRED, 'Sent by', RATE, ...COUNTS.keys()].map(name => name.toLowerCase()))
const NON_PUBLIC = /\b(?:unpublished|dark|scheduled|queued|draft|failed|deleted|cancell?ed)\b/i
const NOT_A_POST = /\bstory\b|\bad\b/i

export interface SproutPost {
  network: string
  network_id: string
  profile: string
  author: string | null
  url: string | null
  text: string
  posted_at: number
  metrics: Record<string, number>
  /** Metrics kept from an earlier file, since the latest one leaves them out. */
  from_earlier_report?: string[]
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

function percentage(value: string): number | null {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\s*%?$/.test(value)) return null
  const number = Number(value.replace(/[,\s%]/g, ''))
  return Number.isFinite(number) ? number : null
}

const missing = (value: string) => !value || /^(?:N\/A|[-–—])$/i.test(value)

export function readSproutReport(text: string, maxRows: number) {
  const table = parseCsv(text, maxRows)
  // Sprout can include the report date range and active filters above the table.
  const records = [{ line: 1, cells: table.header }, ...table.rows]
  const headerIndex = records.findIndex(row => {
    const names = new Set(row.cells.map(cell => cell.trim().toLowerCase()))
    return REQUIRED.every(name => names.has(name.toLowerCase()))
  })
  if (headerIndex < 0) throw new Error('Choose the Post Performance CSV with Date, Post ID, Network, Profile, Link and Post columns.')
  const filter = records.slice(0, headerIndex).find(row => /^published status:?$/i.test(row.cells[0]?.trim() ?? ''))
  if (filter?.cells.slice(1).some(value => NON_PUBLIC.test(value))) {
    throw new Error('Export the report with Published Status set to Published. This file includes unpublished posts.')
  }
  const header = records[headerIndex]!.cells.map(cell => cell.trim())
  const columns = new Map(header.map((name, index) => [name.toLowerCase(), index]))
  if (columns.size !== header.length) throw new Error('The report repeats a column name.')
  const column = (name: string) => columns.get(name.toLowerCase()) ?? -1
  const metricColumns = Array.from(COUNTS).filter(([name]) => column(name) >= 0)
  const posts: SproutPost[] = []
  const rejected: Array<{ line: number; reason: string }> = []
  const seen = new Set<string>()
  for (const { line, cells } of records.slice(headerIndex + 1)) {
    if (cells.every(cell => !cell.trim())) continue
    const get = (name: string) => cells[column(name)]?.trim() ?? ''
    const reject = (reason: string) => rejected.push({ line, reason: `Line ${line}: ${reason}` })
    const network = NETWORKS.get(get('Network').toLowerCase())
    const network_id = get('Post ID'), profile = get('Profile')
    const posted_at = publishedAt(get('Date'))
    const link = get('Link'), url = missing(link) ? null : parseHttpUrl(link)
    if (cells.length !== header.length) { reject('Wrong number of CSV columns.'); continue }
    if (!network_id || !profile) { reject('Post ID and Profile are required.'); continue }
    if (!network) { reject('Unknown or unsupported Network.'); continue }
    const postType = get('Post Type')
    if (NON_PUBLIC.test(postType) || STATUS_COLUMNS.some(name => NON_PUBLIC.test(get(name)))) {
      reject('Only published posts can be brought into Ledger.'); continue
    }
    if (posted_at === null) { reject('Missing or invalid publication Date.'); continue }
    if (!missing(link) && (!url || url.username || url.password)) { reject('Link must be a web URL without a username or password.'); continue }
    if (NOT_A_POST.test(postType)) { reject('Stories and ad posts are outside this import.'); continue }
    const key = JSON.stringify([network, network_id])
    if (seen.has(key)) { reject('Duplicate Post ID on this network. The first valid row is used.'); continue }
    const metrics: Record<string, number> = {}
    const invalid: string[] = []
    for (const [label, field] of metricColumns) {
      const value = get(label)
      if (missing(value)) continue
      const number = count(value)
      if (number === null) invalid.push(label)
      else metrics[field] = number
    }
    if (invalid.length) { reject(`Invalid count in ${invalid.join(', ')}. Correct the row and export it again.`); continue }
    const rate = get(RATE)
    if (!missing(rate)) {
      const number = percentage(rate)
      if (number === null) { reject(`Invalid percentage in ${RATE}. Correct the row and export it again.`); continue }
      metrics[RATE_KEY] = number
    }
    seen.add(key)
    const author = get('Sent by')
    posts.push({ network, network_id, profile, author: missing(author) ? null : author, url: url?.href ?? null,
      text: cells[column('Post')]!, posted_at, metrics })
  }
  // Post type and status classify rows. Other metadata and unknown columns
  // have no Ledger field. Report their names without keeping a second copy.
  const omittedColumns = header.flatMap((name, index) => SAVED_COLUMNS.has(name.toLowerCase()) ? [] : [name || `Unnamed column ${index + 1}`])
  return { posts, rejected, omittedColumns }
}
