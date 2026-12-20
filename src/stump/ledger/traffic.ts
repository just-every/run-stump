import type { ActionContext } from '../actions/types.ts'
import { extractUrls, isOwnHost } from '../lib/text/index.ts'
import { readRules } from '../links/rules.ts'
import { SHORT_CODE } from '../links/short.ts'
import { vaneVisitReader } from '../stack/vane-stats.ts'
import type { LedgerEntry } from './entry.ts'

const shortPath = new RegExp(`^/s/(${SHORT_CODE})$`)
const tagOf = (url: URL) => {
  const tags = url.searchParams.getAll('utm_content')
  return tags.length === 1 ? tags[0] : null
}

interface Redirect {
  code: string
  destination: string
  clicks: number
  preview_hits: number
  incomplete: number
}

interface PublishedLinkSource { id: string; text: string | null; content: string | null }

/** Match only the network-confirmed text. Keep each matching redirect revision
 * once per content tag, even if several accounts published the same code. */
export async function linkEvidence(ctx: ActionContext, posts: PublishedLinkSource[]) {
  const codes = new Map<string, PublishedLinkSource[]>()
  const verified = new Set<string>()
  let rules: Awaited<ReturnType<typeof readRules>> | undefined
  for (const post of posts) {
    if (!post.content) continue
    for (const link of extractUrls(post.text ?? '')) {
      const url = URL.parse(link.protocol ? link.url : 'https://' + link.url)
      if (!url || url.username || url.password) continue
      const code = url.origin === ctx.env.AUTH_ORIGIN && shortPath.exec(url.pathname)?.[1]
      if (code) {
        const sources = codes.get(code) ?? []
        sources.push(post)
        codes.set(code, sources)
      } else if (tagOf(url) === post.content) {
        if (rules === undefined) rules = await readRules(ctx.db)
        if (rules && isOwnHost(url.hostname, rules.own_domains)) verified.add(post.id)
      }
    }
  }
  const versions = codes.size ? (await ctx.db.prepare(`SELECT v.code, v.destination, v.clicks, v.preview_hits,
    (l.clicks != SUM(v.clicks) OVER (PARTITION BY v.code)
      OR l.preview_hits != SUM(v.preview_hits) OVER (PARTITION BY v.code)) AS incomplete
    FROM stump_short_link_versions v JOIN stump_short_links l USING(code)
    WHERE v.code IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...codes.keys()])).all<Redirect>()).results : []
  const redirects = new Map<string, Redirect[]>()
  for (const row of versions) {
    const content = tagOf(new URL(row.destination))
    if (!content) continue
    const sources = codes.get(row.code)!.filter(post => post.content === content)
    if (!sources.length) continue
    for (const post of sources) verified.add(post.id)
    const matching = redirects.get(content) ?? []
    matching.push(row)
    redirects.set(content, matching)
  }
  function counts(content: string) {
    const matching = redirects.get(content) ?? []
    const sum = (field: 'clicks' | 'preview_hits') => matching.length ? matching.reduce((n, row) => n + row[field], 0) : null
    return { clicks: sum('clicks'), preview_hits: sum('preview_hits'), partial_clicks: matching.some(row => row.incomplete) }
  }
  return { verified, counts }
}

export async function postTraffic(ctx: ActionContext, entry: LedgerEntry) {
  const content = entry.utm_content
  if (entry.route !== 'published' || entry.confirmation !== 'network' || !content || !entry.posted_at) return null
  const published = entry.versions.find(version => version.fields.state === 'posted')
  const links = await linkEvidence(ctx, [{ id: entry.id, content, text: published ? published.text : entry.text }])
  if (!links.verified.has(entry.id)) return null
  const vaneVisits = await vaneVisitReader(ctx.env)
  return { ...links.counts(content), ...await vaneVisits(content) }
}
