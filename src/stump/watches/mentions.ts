import { refuse } from '../actions/refusals.ts'
import { parse } from '../drafting/records.ts'
import { compileTerms, hasPositiveTerms, isListedAuthor, matchTerms, normalizeForMatch, type Finding, type SourceKind } from '../lib/discovery/index.ts'
import { blockedAuthors, blockRefs, findingSourceRef } from './blocks.ts'
import { loadCompanyNames, loadProducts, namesOf } from './context.ts'
import { loadVenues, venueFinder } from './routes.ts'
import type { MentionFinding, MentionFilters, MentionReport, MentionWeek } from './ui-types.ts'

const DAY = 86_400_000
const WEEK = 7 * DAY
const WEEKS = 8
const BATCH = 200
const PAGE = 25

interface MentionRow {
  id: string; watch_id: string; source: SourceKind | 'brand24'; source_key: string | null; url: string; url_key: string
  title: string | null; text: string | null; author: string | null; raw: string | null; product_ids: string; at: number
}

function monday(at: number): number {
  const day = Math.floor(at / DAY) * DAY
  return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY
}
const date = (at: number) => new Date(at).toISOString().slice(0, 10)

async function readMentions(db: D1Database, now: number, filters: MentionFilters, through = now) {
  const [company, products, venues, blocks] = await Promise.all([loadCompanyNames(db), loadProducts(db), loadVenues(db), blockedAuthors(db)])
  const product = products.find(item => item.id === filters.product_id)
  if (filters.product_id && !product) refuse('not_found', { product_id: filters.product_id })
  if (filters.venue_id && !venues.some(venue => venue.id === filters.venue_id)) refuse('not_found', { venue_id: filters.venue_id })
  const companyTerms = compileTerms({ any: company })
  const allProductTerms = products.map(item => compileTerms({ any: namesOf(item) }))
  const productTerms = product ? [allProductTerms[products.indexOf(product)]!] : allProductTerms
  // Compare the same cleaned names that the discovery matcher uses, including whitespace and quotes.
  const ownNames = new Set([companyTerms, ...allProductTerms].flatMap(terms => terms.any.map(term => normalizeForMatch(term.text))))
  const competitors = new Map<string, { label: string; terms: ReturnType<typeof compileTerms> }>()
  for (const name of product ? product.competitors : products.flatMap(item => item.competitors)) {
    const terms = compileTerms({ any: [name] })
    const label = terms.any[0]?.text
    if (!label) continue
    const key = normalizeForMatch(label)
    if (!ownNames.has(key) && !competitors.has(key)) competitors.set(key, { label, terms })
  }
  const rivals = [...competitors.values()].sort((a, b) => a.label.localeCompare(b.label))
  const names = [companyTerms.any[0]?.text || product?.name || 'Company', ...rivals.map(rival => rival.label)]
  const configured = hasPositiveTerms(companyTerms) || productTerms.some(hasPositiveTerms)
  const current = monday(now), start = current - (WEEKS - 1) * WEEK
  const mentions: Array<{ at: number; ref: MentionFinding; names: number[] }> = []
  const options = { products: products.map(({ id, name }) => ({ id, name })), venues: venues.map(({ id, name }) => ({ id, name })) }
  if (!configured && !rivals.length) return { start, names, mentions, options, configured }

  const blocked = blockRefs(blocks)
  const findVenue = venueFinder(venues)
  const seen = new Map<string, Set<number>>()
  const page = db.prepare(`
    SELECT f.id,f.watch_id,f.source,f.source_key,f.url,f.url_key,f.title,f.text,f.author,f.raw,w.product_ids,
           coalesce(f.published_at,f.created_at) AS at
    FROM stump_findings f JOIN stump_watches w ON w.id=f.watch_id
    WHERE f.state<>'dismissed' AND (?1 IS NULL OR f.source=?1)
      AND coalesce(f.published_at,f.created_at) BETWEEN ?2 AND ?4
      AND (coalesce(f.published_at,f.created_at),f.id)>(?2,?3)
    ORDER BY at,f.id LIMIT ?5
  `)
  let after = start, afterId = ''
  while (true) {
    const { results } = await page.bind(filters.source ?? null, after, afterId, through, BATCH).all<MentionRow>()
    for (const row of results) {
      const raw = parse<Partial<Finding> | null>(row.raw, null) ?? {}
      const source_ref = findingSourceRef(row.source, row.source_key, raw.source_ref)
      if (filters.venue_id && findVenue({ source: row.source, source_ref, url: row.url })?.id !== filters.venue_id) continue
      if (row.source !== 'brand24' && isListedAuthor({ source: row.source, source_ref, author: row.author ?? '', author_id: raw.author_id }, blocked)) continue
      const hay = {
        title: row.title ?? '', text: row.text ?? '', links: raw.links?.join('\n'),
        transcript: raw.transcript_match?.excerpts.join('\n'),
      }
      const matchedNames = rivals.flatMap(({ terms }, index) => matchTerms(terms, hay).matched_terms.length ? [index + 1] : [])
      const ownProduct = productTerms.some(terms => matchTerms(terms, hay).matched_terms.length)
      if (product && !ownProduct && !matchedNames.length && !parse<string[]>(row.product_ids, []).includes(product.id)) continue
      if (ownProduct || matchTerms(companyTerms, hay).matched_terms.length) matchedNames.push(0)
      if (!matchedNames.length) continue

      // Count a canonical finding on its first matching date for each name and retain the evidence for that date.
      const previouslyMatched = seen.get(row.url_key) ?? new Set<number>()
      const added = matchedNames.filter(name => !previouslyMatched.has(name))
      if (!added.length) continue
      for (const name of added) previouslyMatched.add(name)
      seen.set(row.url_key, previouslyMatched)
      mentions.push({
        at: row.at, names: added,
        ref: { id: row.id, watch_id: row.watch_id, title: row.title || row.url, source: row.source },
      })
    }
    if (results.length < BATCH) break
    const last = results[results.length - 1]!
    after = last.at
    afterId = last.id
  }
  return { start, names, mentions, options, configured }
}

function shares(counts: number[], total: number): number[] {
  if (!total) return counts.map(() => 0)
  // Give remaining whole percentage points to the largest fractional shares, with a stable tie order.
  const result = counts.map(count => Math.floor(count * 100 / total))
  const ranked = counts.map((count, index) => ({ index, remainder: (count * 100) % total }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  const left = 100 - result.reduce((sum, part) => sum + part, 0)
  for (const { index } of ranked.slice(0, left)) result[index]! += 1
  return result
}

export async function weeklyMentions(db: D1Database, now: number, filters: MentionFilters): Promise<MentionReport> {
  const { start, names, mentions, options, configured } = await readMentions(db, now, filters)
  const buckets = Array.from({ length: WEEKS }, () => names.map(() => 0))
  for (const entry of mentions) {
    const bucket = buckets[Math.floor((entry.at - start) / WEEK)]!
    for (const name of entry.names) bucket[name]! += 1
  }
  const weeks: MentionWeek[] = buckets.map((counts, index) => {
    const total = counts.reduce((sum, count) => sum + count, 0), parts = shares(counts, total)
    return {
      week_start: date(start + index * WEEK), total,
      names: names.map((name, index) => ({ name, count: counts[index]!, share: parts[index]! })),
    }
  }).reverse()
  const peak = weeks.reduce<MentionWeek | null>((best, week) => week.total > (best?.total ?? 0) ? week : best, null)
  return { weeks, peak_week: peak?.week_start ?? null, options, configured }
}

export async function findingsBehindWeek(db: D1Database, now: number, filters: MentionFilters, week: string, offset: number) {
  const at = Date.parse(week)
  if (!Number.isFinite(at) || date(at) !== week || at !== monday(at) || at > monday(now) || at < monday(now) - (WEEKS - 1) * WEEK) {
    refuse('invalid_arguments', { field: 'week_start', reason: 'Choose a Monday in the current report.' })
  }
  const { mentions } = await readMentions(db, now, filters, Math.min(now, at + WEEK - 1))
  const items = mentions.filter(entry => entry.at >= at).reverse()
  return { items: items.slice(offset, offset + PAGE).map(entry => entry.ref), total: items.length, offset, limit: PAGE }
}
