import type { ActionContext } from '../actions/types.ts'
import { extractUrls, isOwnHost } from '../lib/text/index.ts'
import { readRules } from '../links/rules.ts'
import { SHORT_CODE } from '../links/short.ts'
import { vaneVisits } from '../stack/vane-stats.ts'
import type { LedgerEntry } from './entry.ts'

const shortPath = new RegExp(`^/s/(${SHORT_CODE})$`)
const tagged = (url: URL, content: string) => {
  const tags = url.searchParams.getAll('utm_content')
  return tags.length === 1 && tags[0] === content
}

interface Redirect {
  destination: string
  clicks: number
  preview_hits: number
  incomplete: number
}

/** Only the original network-confirmed text can associate a short code with
 * this post. A ledger correction or a reused link cannot move another post's clicks. */
export async function postTraffic(ctx: ActionContext, entry: LedgerEntry) {
  const content = entry.utm_content
  if (entry.route !== 'published' || entry.confirmation !== 'network' || !content || !entry.posted_at) return null
  const published = entry.versions.find(version => version.fields.state === 'posted')
  const codes = new Set<string>(), direct: URL[] = []
  for (const link of extractUrls(published ? published.text ?? '' : entry.text ?? '')) {
    const url = URL.parse(link.protocol ? link.url : 'https://' + link.url)
    if (!url || url.username || url.password) continue
    const code = url.origin === ctx.env.AUTH_ORIGIN && shortPath.exec(url.pathname)?.[1]
    if (code) codes.add(code)
    else if (tagged(url, content)) direct.push(url)
  }
  if (!codes.size && !direct.length) return null
  const rules = direct.length ? await readRules(ctx.db) : null
  const own = direct.some(url => rules && isOwnHost(url.hostname, rules.own_domains))
  const versions = codes.size ? (await ctx.db.prepare(`SELECT v.destination, v.clicks, v.preview_hits,
    (l.clicks != SUM(v.clicks) OVER (PARTITION BY v.code)
      OR l.preview_hits != SUM(v.preview_hits) OVER (PARTITION BY v.code)) AS incomplete
    FROM stump_short_link_versions v JOIN stump_short_links l USING(code)
    WHERE v.code IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...codes])).all<Redirect>()).results : []
  const matching = versions.filter(row => tagged(new URL(row.destination), content))
  if (!own && !matching.length) return null
  const sum = (field: 'clicks' | 'preview_hits') => matching.length ? matching.reduce((n, row) => n + row[field], 0) : null
  return { clicks: sum('clicks'), preview_hits: sum('preview_hits'), partial_clicks: matching.some(row => row.incomplete),
    ...await vaneVisits(ctx.env, content) }
}
