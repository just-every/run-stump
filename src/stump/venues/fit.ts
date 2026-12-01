import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { compileTerms, isListedAuthor, matchTerms, normalizeForMatch, type Finding, type TermLogic } from '../lib/discovery/index.ts'
import { blockedAuthors, blockRefs } from '../watches/blocks.ts'
import { loadProducts, rankContext } from '../watches/context.ts'
import { loadVenues, venueFinder } from '../watches/routes.ts'
import type { VenueRow } from './model.ts'

export const FIT_FACTORS = ['audience_match', 'allowed_route', 'past_reception', 'recent_findings'] as const
type Factor = typeof FIT_FACTORS[number]
export type FitWeights = Record<Factor, number>
export interface FitSettings { weights: FitWeights; revision: number }
export interface FitOverride { score: number; reason: string; person_id: string; agent_id: string | null; at: string }
export interface FitRanking {
  score: number
  computed_score: number
  override: (FitOverride & { display_name: string | null }) | null
  factors: Array<{ factor: Factor; score: number; weight: number; contribution: number; detail: string }>
}

const defaults: FitWeights = { audience_match: 1, allowed_route: 1, past_reception: 1, recent_findings: 1 }
const sum = (weights: FitWeights) => FIT_FACTORS.reduce((total, factor) => total + weights[factor], 0)
const round = (value: number) => Math.round(value * 100) / 100

export async function fitSettings(db: D1Database): Promise<FitSettings> {
  const row = await db.prepare('SELECT weights,revision FROM stump_venue_fit_settings WHERE id=1').first<{ weights: string; revision: number }>()
  return row ? { weights: JSON.parse(row.weights) as FitWeights, revision: row.revision } : { weights: defaults, revision: 0 }
}

export async function setFitWeights(ctx: ActionContext, weights: FitWeights) {
  if (!sum(weights)) refuse('invalid_arguments', { field: 'weights', reason: 'Give at least one factor a positive weight.' })
  const current = await fitSettings(ctx.db)
  const row = await ctx.db.prepare(`INSERT INTO stump_venue_fit_settings(id,weights,revision) VALUES(1,?,1)
    ON CONFLICT(id) DO UPDATE SET weights=excluded.weights,revision=stump_venue_fit_settings.revision+1
    WHERE stump_venue_fit_settings.revision=? RETURNING revision`)
    .bind(JSON.stringify(weights), current.revision).first<{ revision: number }>()
  if (!row) refuse('revision_conflict', { current_revision: (await fitSettings(ctx.db)).revision })
  ctx.emit('venue.fit_weights_changed', 'stump://venues')
  return { weights, revision: row.revision }
}

interface LinkRow { venue_id: string; product_id: string; audience: string | null; fit_override: string | null; display_name: string | null }
interface Reception { venue_id: string; product_id: string; posted: number; total: number }
interface FindingRow {
  url: string; url_key: string; source: Finding['source']; source_key: string | null; raw: string | null; title: string | null; text: string | null
  author: string | null; watch_id: string; product_ids: string; terms: string
}
const pair = (venueId: string, productId: string) => `${venueId}|${productId}`
const DAYS_30 = 30 * 24 * 60 * 60 * 1000
const COMMON_WORDS = new Set(['a', 'an', 'and', 'at', 'for', 'from', 'in', 'of', 'on', 'or', 'our', 'the', 'to', 'with'])
const words = (value: string | null) => new Set((normalizeForMatch(value ?? '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter(word => !COMMON_WORDS.has(word)))

async function recentFindings(db: D1Database, links: LinkRow[], now: number) {
  const counts = new Map<string, Set<string>>()
  if (!links.length) return counts
  const productsAt = new Map<string, Set<string>>()
  for (const link of links) {
    const products = productsAt.get(link.venue_id) ?? new Set<string>()
    products.add(link.product_id)
    productsAt.set(link.venue_id, products)
  }
  const findings = (await db.prepare(`SELECT f.url,f.url_key,f.source,f.source_key,f.raw,f.title,f.text,f.author,
      w.id AS watch_id,w.product_ids,w.terms FROM stump_findings f JOIN stump_watches w ON w.id=f.watch_id
      WHERE f.state<>'dismissed' AND COALESCE(f.published_at,f.created_at) BETWEEN ? AND ?`)
    .bind(now - DAYS_30, now).all<FindingRow>()).results
  if (!findings.length) return counts
  const [venues, products, blocked] = await Promise.all([loadVenues(db), loadProducts(db), blockedAuthors(db).then(blockRefs)])
  const findVenue = venueFinder(venues)
  const productTerms = new Map(products.map(product => {
    const context = rankContext({ product_ids: [product.id], terms: {} }, [product], now)
    return [product.id, compileTerms({ any: [...context.product_terms ?? [], ...context.topic_terms ?? []] })] as const
  }))
  const watches = new Map<string, { products: Set<string>; terms: ReturnType<typeof compileTerms> }>()
  for (const row of findings) {
    const finding: Finding = row.raw ? JSON.parse(row.raw) as Finding : {
      source: row.source, source_ref: row.source_key?.replace(/^[^:]+:/, '') || row.url,
      url: row.url, title: row.title ?? '', text: row.text ?? '', links: [], author: row.author ?? '',
      source_id: row.url_key, kind: '', points: null, counts: {}, published_at: '',
    }
    const venue = findVenue(finding)
    const linked = venue && productsAt.get(venue.id)
    if (!venue || !linked || isListedAuthor(finding, blocked)) continue
    let watch = watches.get(row.watch_id)
    if (!watch) {
      watch = { products: new Set(JSON.parse(row.product_ids) as string[]), terms: compileTerms(JSON.parse(row.terms) as TermLogic) }
      watches.set(row.watch_id, watch)
    }
    const text = { title: finding.title, text: finding.text, links: finding.links.join('\n'), transcript: finding.transcript_match?.excerpts.join('\n') }
    if (!matchTerms(watch.terms, text).matches) continue
    for (const productId of linked) {
      const key = pair(venue.id, productId)
      const found = counts.get(key) ?? new Set<string>()
      if (found.size >= 5) continue
      const terms = productTerms.get(productId)
      if (watch.products.size ? !watch.products.has(productId) : !terms || !matchTerms(terms, text).matched_terms.length) continue
      found.add(row.url_key)
      counts.set(key, found)
    }
  }
  return counts
}

/** Always compute both scores so an override can be cleared against the latest evidence and weights. */
export async function rankVenueProducts(db: D1Database, venues: VenueRow[], routes: ReadonlyMap<string, readonly string[]>, now: number) {
  const result = new Map<string, Map<string, FitRanking>>()
  if (!venues.length) return result
  const ids = JSON.stringify(venues.map(venue => venue.id))
  const rows = (await db.prepare(`SELECT vp.venue_id,vp.product_id,p.audience,vp.fit_override,person.display_name
    FROM stump_venue_products vp JOIN stump_products p ON p.id=vp.product_id
    LEFT JOIN stump_people person ON person.id=json_extract(vp.fit_override,'$.person_id')
    WHERE vp.venue_id IN (SELECT value FROM json_each(?))`).bind(ids).all<LinkRow>()).results
  if (!rows.length) return result
  const [{ weights }, ledger, findings] = await Promise.all([
    fitSettings(db),
    db.prepare(`SELECT l.venue_id,l.product_id,SUM(l.state='posted') AS posted,COUNT(*) AS total
      FROM stump_ledger l JOIN stump_venue_products vp ON vp.venue_id=l.venue_id AND vp.product_id=l.product_id
      WHERE l.venue_id IN (SELECT value FROM json_each(?)) AND l.posted_at IS NOT NULL AND l.state IN ('posted','removed')
      GROUP BY l.venue_id,l.product_id`).bind(ids).all<Reception>(),
    recentFindings(db, rows, now),
  ])
  const receptions = new Map(ledger.results.map(row => [pair(row.venue_id, row.product_id), row]))
  const readers = new Map(venues.map(venue => [venue.id, words(venue.audience)]))
  const divisor = sum(weights)
  for (const row of rows) {
    const key = pair(row.venue_id, row.product_id)
    const audience = words(row.audience), matched = [...audience].filter(word => readers.get(row.venue_id)?.has(word))
    const route = routes.get(row.venue_id)?.[0]
    const reception = receptions.get(key)
    const found = findings.get(key)?.size ?? 0
    const inputs: Record<Factor, { score: number; detail: string }> = {
      audience_match: { score: audience.size ? 100 * matched.length / audience.size : 0,
        detail: audience.size ? `${matched.length} of ${audience.size} audience terms match${matched.length ? ` (${matched.join(', ')})` : ''}.` : 'The product has no audience terms yet.' },
      allowed_route: route === 'publish' ? { score: 100, detail: 'Publish from a connected account.' }
        : route === 'handoff_draft' ? { score: 70, detail: 'Hand off with a draft.' }
          : route === 'handoff_brief' ? { score: 40, detail: 'Hand off with a brief.' } : { score: 0, detail: 'No posting route is open.' },
      past_reception: reception ? { score: 100 * reception.posted / reception.total,
        detail: `${reception.posted} of ${reception.total} posted ledger entries remain posted.` } : { score: 50, detail: 'No posted or removed entries for this product here.' },
      recent_findings: { score: 20 * found, detail: `${found === 5 ? '5 or more' : found} matching findings in the past 30 days.` },
    }
    const computed_score = round(FIT_FACTORS.reduce((total, factor) => total + inputs[factor].score * weights[factor], 0) / divisor)
    const factors = FIT_FACTORS.map(factor => ({
      factor, ...inputs[factor], score: round(inputs[factor].score), weight: weights[factor],
      contribution: round(inputs[factor].score * weights[factor] / divisor),
    }))
    const override = row.fit_override ? { ...JSON.parse(row.fit_override) as FitOverride, display_name: row.display_name } : null
    const venue = result.get(row.venue_id) ?? new Map<string, FitRanking>()
    venue.set(row.product_id, { score: override?.score ?? computed_score, computed_score, factors, override })
    result.set(row.venue_id, venue)
  }
  return result
}
