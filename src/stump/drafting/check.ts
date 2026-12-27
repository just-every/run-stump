// The draft check every create and save runs (STUMP-BRAND-004, STUMP-DRAFT-001,
// STUMP-TRUTH-002, -003.5, -004). It reads only the item's text and the records
// it names, so a person and an agent submitting the same item get the same
// result, and stores its outcome in the item's flags as {code, blocking, ...facts}.
import { importedPictures, pictureFlag } from './imported-pictures.ts'
import { bannedAct, checkClaims, checkDisclosure, claimsUsed, extractMentions, screenDraftForVenue, type ClaimFinding, type MentionSet } from '../lib/claims/index.ts'
import { countText, nearDuplicates, type Network, type TextCount } from '../lib/text/index.ts'
import type { StumpPerson } from '../people/store.ts'
import { readVenue, rulesOf, type VenueRow } from '../venues/model.ts'
import { venueNetwork } from '../venues/network.ts'
import { holdFor, planHold, planWarnings, type VenueHold } from '../venues/rules.ts'
import { draftPlan } from './plan.ts'
import { isLocalNetwork, localFlags } from './local-networks.ts'
import type { AnswerReview } from './answer.ts'
import { CHANGE_WINDOW, type DuplicateMatch } from './duplicates.ts'
import type { ImageSummary } from './media.ts'
import { ruleWarnings } from '../venues/review.ts'
import { tagOwnLinks } from '../links/index.ts'
import { shortDestinations } from '../links/short.ts'
import { campaignLinkTags } from '../links/tag.ts'
import { claimRecord, itemText, libClaim, parse, productProfile, productRecord, today, type ClaimRecord, type Flag, type ProductRecord, type Row } from './records.ts'

/** The networks whose counting rule Stump knows (lib/text). */
export const COUNTED: readonly Network[] = ['x', 'bluesky', 'mastodon', 'linkedin', 'facebook', 'instagram']
export const counted = (network: unknown): network is Network => COUNTED.includes(network as Network)

/**
 * LinkedIn shows a member post's opening lines and hides the rest behind "see
 * more". LinkedIn publishes no figure; Stump uses the shorter mobile cut, so a
 * disclosure above it is above the cut everywhere (STUMP-TRUTH-002.6).
 */
export const SEE_MORE_CUT: Partial<Record<string, number>> = { linkedin: 140 }

export interface Brand { products: ProductRecord[]; claims: ClaimRecord[]; company_names: string[]; window_days: number }

/** The company's brand memory as it is now: products, claims, its own names and the duplicate window. */
export async function loadBrand(db: D1Database): Promise<Brand> {
  const [products, claims, settings] = await db.batch([
    db.prepare('SELECT * FROM stump_products ORDER BY name,id'),
    // A retired claim backs nothing, so a sentence that leaned on it is flagged again (STUMP-BRAND-003.6).
    db.prepare('SELECT * FROM stump_claims WHERE retired_at IS NULL ORDER BY created_at,id'),
    db.prepare('SELECT company_names,duplicate_window_days FROM stump_drafting_settings WHERE id=1'),
  ])
  const row = (settings!.results as Row[])[0]
  return {
    products: (products!.results as Row[]).map(productRecord), claims: (claims!.results as Row[]).map(claimRecord),
    company_names: parse<string[]>(row?.company_names, []), window_days: Number(row?.duplicate_window_days ?? 30),
  }
}

export interface Draft {
  id?: string; utm_content?: string | null; format: string; network: string | null; account_id: string | null; venue_id: string | null
  person_id: string; product_id: string | null; master_id: string | null; text: string | null; parts: string[] | null
  /** Where the item is aimed inside its venue: the post it answers, or options.thread_url / options.post_url. */
  reply_to?: unknown; options?: Record<string, unknown> | null
  media?: ImageSummary[]
  /** Who wrote the text: the AI provider's record and the agent that prepared it, when either did. */
  ai?: unknown; agent?: unknown
  /** The campaign its links are tagged with. */
  campaign?: string | null
  /** When it goes out, once it has a time: the duplicate window is counted from then. */
  scheduled_at?: number | null
}
export interface Account { id: string; network: string; handle: string; display_name: string | null; owner_kind: 'person' | 'company'; owner_person_id: string | null }

export interface CheckResult {
  passed: boolean
  claims: ClaimFinding[]
  mentions: MentionSet
  flags: Flag[]
  counts: Array<TextCount & { part?: number }>
  disclosure: { required: boolean; status: string; because: string[] }
  duplicates: DuplicateMatch[]
  claims_used: string[]
  /** The venue rule that holds the item where it is aimed, if any (D-3, STUMP-VENUE-002.3). */
  venue_hold: (VenueHold & { venue_id: string; venue_name: string }) | null
}

export const readAccount = (db: D1Database, id: string) =>
  db.prepare('SELECT id,network,handle,display_name,owner_kind,owner_person_id FROM stump_accounts WHERE id=?').bind(id).first<Account>()
export const venueDisclosureLine = (venue: Pick<VenueRow, 'rules'> | null) => {
  const value = venue ? rulesOf(venue).disclosure_line?.value : undefined
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** The venue rule holding this draft where it is aimed, read the way the venue register reads its items. */
function venueHold(venue: VenueRow, draft: Draft, reviewedAnswer: boolean): CheckResult['venue_hold'] {
  const item = { account_id: draft.account_id, text: draft.text, parts: draft.parts?.length ? JSON.stringify(draft.parts) : null,
    reply_to: draft.reply_to ? JSON.stringify(draft.reply_to) : null, options: JSON.stringify(draft.options ?? {}) }
  const plan = !draft.account_id && draft.format === 'post' && draftPlan(draft.options)
  const hold = plan ? planHold(venue, item, plan) : holdFor(venue, item, null, reviewedAnswer)
  return hold ? { ...hold, venue_id: venue.id, venue_name: venue.name } : null
}

/** Attached media without alt text: each one stops the item until its alt text is set (STUMP-PUBLISH-002.5). */
async function mediaWithoutAlt(db: D1Database, itemId: string | undefined) {
  if (!itemId) return []
  const rows = await db.prepare("SELECT id,name,type FROM stump_media WHERE item_id=? AND (alt IS NULL OR trim(alt)='') ORDER BY created_at,id").bind(itemId).all<{ id: string; name: string; type: string }>()
  return rows.results
}

/** Every company and product name the brand profile knows: what makes "we" and "our" a disclosure. */
export const brandTerms = (brand: Brand) => [...new Set([...brand.company_names, ...brand.products.flatMap(product => [product.name, ...product.other_names])].filter(Boolean))]

/** The text names the company or one of its products, by name, other name or URL. */
export function namesCompany(brand: Brand, text: string) {
  if (!text.trim()) return false
  const found = extractMentions(text, { products: brand.products.map(productProfile), company_names: brand.company_names })
  return found.products.length > 0 || found.company.length > 0
}

const QUEUED = "('ready','scheduled','posting','posted','partly_posted','paused','uncertain')"

/** An item that went out and came down again: its ledger entry is removed or deleted, and none for it is still up or may be. A send nobody has settled still counts. The set is read once, not once per item. */
const TAKEN_DOWN = `i.state IN ('ready','posted','partly_posted')
  AND i.id IN (SELECT item_id FROM stump_ledger WHERE item_id IS NOT NULL GROUP BY item_id
    HAVING SUM(state IN ('removed','deleted'))>0 AND SUM(state IN ('posted','uncertain'))=0)`

/** Items queued or posted, and ledger entries, inside the company's window: what a new item must not nearly repeat. A post that was taken down is no longer there to repeat. */
async function earlierTexts(db: D1Database, draft: Draft, now: number, windowDays: number) {
  const since = now - windowDays * 86_400_000
  const [items, ledger] = await db.batch([
    db.prepare(`SELECT i.id,i.state,i.url,i.text,i.parts,i.network,i.account_id,i.venue_id,i.master_id,i.posted_at,i.scheduled_at,COALESCE(i.posted_at,i.scheduled_at,i.updated_at) AS at,a.owner_kind
      FROM stump_items i LEFT JOIN stump_accounts a ON a.id=i.account_id
      WHERE i.state IN ${QUEUED} AND NOT (${TAKEN_DOWN}) AND COALESCE(i.posted_at,i.scheduled_at,i.updated_at)>=?`).bind(since),
    db.prepare(`SELECT l.id,l.item_id,l.state,l.handoff_id,l.text,l.network,l.account_id,l.venue_id,l.url,l.posted_at AS at,a.owner_kind FROM stump_ledger l LEFT JOIN stump_accounts a ON a.id=l.account_id
      WHERE l.state IN ('posted','uncertain') AND l.text IS NOT NULL AND COALESCE(l.posted_at,l.created_at)>=?`).bind(since),
  ])
  // The item itself is left out here and not in the query: a look at many posts reads this once for all of them.
  const others = (rows: unknown[], own: string) => (rows as Row[]).filter(row => (row[own] ?? '') !== (draft.id ?? ''))
  const scope = (row: Row) => ({ network: (row.network as string | null) ?? undefined, account_id: (row.account_id as string | null) ?? undefined,
    venue_id: (row.venue_id as string | null) ?? undefined, own_account: row.owner_kind === 'company', group_id: (row.master_id as string | null) ?? undefined })
  const iso = (at: unknown) => new Date(Number(at)).toISOString()
  // A handed-off post's ledger entry also names its hand-off, so a hold names the earlier hand-off as well as the post.
  const earlier = new Map<string, Omit<DuplicateMatch, 'score'>>()
  const texts = [
    ...others(items!.results, 'id').map(row => {
      const out = row.posted_at ?? (row.state === 'partly_posted' ? row.at : null)
      earlier.set(`item:${row.id}`, { id: String(row.id), kind: 'item', url: (row.url as string | null) ?? null, ...(row.state === 'uncertain' ? { uncertain: true } : out ? { posted_at: iso(out) } : row.scheduled_at ? { scheduled_at: iso(row.scheduled_at) } : {}) })
      return { id: `item:${row.id}`, text: itemText(row), at: iso(row.at), scope: scope(row) }
    }),
    ...others(ledger!.results, 'item_id').map(row => {
      earlier.set(`ledger:${row.id}`, { id: String(row.id), kind: 'ledger', url: (row.url as string | null) ?? null, ...(row.handoff_id ? { handoff_id: String(row.handoff_id) } : {}), ...(row.state === 'uncertain' ? { uncertain: true } : row.at ? { posted_at: iso(row.at) } : {}) })
      return { id: `ledger:${row.id}`, text: String(row.text), at: iso(row.at), scope: scope(row) }
    }),
  ]
  return { texts, earlier }
}

/** The network counts of a post or of each part of a thread, and an over_limit flag per part that does not fit. */
export function countDraft(draft: Pick<Draft, 'network' | 'text' | 'parts'>): { counts: CheckResult['counts']; flags: Flag[] } {
  if (!counted(draft.network)) return { counts: [], flags: [] }
  const network = draft.network
  const texts = draft.parts?.length ? draft.parts : [draft.text ?? '']
  const counts = texts.map((text, index) => ({ ...countText({ network }, text), ...(draft.parts?.length ? { part: index + 1 } : {}) }))
  const flags = counts.filter(count => !count.fits).map(count => ({ code: 'over_limit', blocking: true, network, count: count.count, limit: count.limit, unit: count.unit,
    failed: count.failed, ...(count.part ? { part: count.part } : {}) }))
  return { counts, flags }
}

/** The text as it leaves for its network: own links tagged as the send tags them, so a limit is counted on what goes out (STUMP-LINK-001). */
async function asSent(db: D1Database, draft: Draft, network: string): Promise<Pick<Draft, 'text' | 'parts'>> {
  if (!draft.id) return { text: draft.text, parts: draft.parts }
  const tags = await campaignLinkTags(db, 'item', draft.id, draft.campaign ?? null)
  const tag = (text: string) => tagOwnLinks(db, { text, route: 'published', source: network, ...tags, content: draft.utm_content ?? draft.id! })
  return { text: draft.text === null ? null : await tag(draft.text), parts: draft.parts ? await Promise.all(draft.parts.map(tag)) : null }
}

/** Near-duplicates of what is queued or posted in the company's window (STUMP-TRUTH-004). */
export async function repeatsOf(db: D1Database, brand: Brand, draft: Draft, account: Account | null, now: number): Promise<{ duplicates: DuplicateMatch[]; flags: Flag[] }> {
  const { texts, earlier } = await earlierTexts(db, draft, now, brand.window_days)
  const repeat = nearDuplicates(itemText(draft), texts, { window_days: brand.window_days, now: new Date(now).toISOString(), limit: texts.length,
    scope: { network: draft.network ?? account?.network ?? undefined, account_id: draft.account_id ?? undefined, venue_id: draft.venue_id ?? undefined, own_account: account?.owner_kind === 'company', group_id: draft.master_id ?? undefined } })
  // Two posts that both have a time are as far apart as their times, so a weekly post passes a shorter window however far ahead it is planned.
  const due = draft.scheduled_at ? Math.max(draft.scheduled_at, now) : null
  const found = repeat.matches.map(match => {
    const other = earlier.get(match.id)!, at = other.uncertain ? undefined : other.posted_at ?? other.scheduled_at
    return { ...other, score: Math.round(match.score * 1000) / 1000, ...(due !== null && at ? { days_apart: Math.round(Math.abs(due - Date.parse(at)) / 8_640_000) / 10 } : {}) }
  })
  const apart = (match: DuplicateMatch) => match.days_apart !== undefined && match.days_apart > brand.window_days
  const duplicates = found.filter(match => !apart(match)).slice(0, 5), elsewhen = found.filter(apart).slice(0, 5)
  if (duplicates.length) return { duplicates, flags: [{ code: 'near_duplicate', blocking: true, rule: 'STUMP-TRUTH-004', window_days: brand.window_days, change_window: CHANGE_WINDOW, matches: duplicates }] }
  // It passes at this time only, so the check runs again when its time moves (publish/schedule.ts).
  return { duplicates, flags: elsewhen.length ? [{ code: 'repeats_outside_window', blocking: false, rule: 'STUMP-TRUTH-004', window_days: brand.window_days, matches: elsewhen }] : [] }
}

/**
 * The full check of one item against the company's records now. A person and
 * an agent submitting the same item get the same result (STUMP-BRAND-004.5,
 * STUMP-TRUTH-004.5): nothing here reads who is asking.
 */
export async function checkDraft(db: D1Database, brand: Brand, draft: Draft, person: StumpPerson | null, now: number, answer?: AnswerReview['context']): Promise<CheckResult> {
  const text = itemText(draft)
  const [account, venue, unlabelled] = await Promise.all([draft.account_id ? readAccount(db, draft.account_id) : null, draft.venue_id ? readVenue(db, draft.venue_id) : null,
    draft.media?.filter(media => !media.alt?.trim()) ?? mediaWithoutAlt(db, draft.id)])
  const network = draft.network ?? account?.network ?? null
  const flags: Flag[] = []

  // Claims, avoided words and mentions (STUMP-BRAND-001.2-.3, STUMP-BRAND-004).
  const claimCheck = checkClaims({ text, claims: brand.claims.map(libClaim), products: brand.products.map(productProfile), company_names: brand.company_names,
    ...(draft.product_id ? { product_id: draft.product_id } : {}), today: today(now) })
  // One flag per place in the text: two products avoiding the same word flag it once.
  const avoided = new Set<string>()
  const unmatched = new Map(claimCheck.claims.filter(finding => finding.status === 'unmatched').map(finding => [`${finding.start}:${finding.end}`, finding.because ?? []]))
  // A figure the check did not always read (a price in pounds or euros, a crowd by an unlisted name) is flagged for a person to back
  // and fails nothing, so a post already accepted or queued with one still goes out.
  const onlyFigure = (finding: { because?: string[] }) => !!finding.because?.length && finding.because.every(reason => reason === 'figure')
  const figures = new Set(claimCheck.claims.filter(finding => finding.status === 'number_mismatch' && onlyFigure(finding)).map(finding => `${finding.start}:${finding.end}`))
  // A flag about a recorded claim names it, so a number that differs from its proof reads against the claim it is about.
  const claimText = new Map(brand.claims.map(claim => [claim.id, claim.text]))
  for (const raw of claimCheck.flags) {
    const flag = raw.claim_id && claimText.has(raw.claim_id) ? { ...raw, claim_text: claimText.get(raw.claim_id) } : raw
    if (flag.code === 'avoid_word') {
      if (avoided.has(`${flag.start}:${flag.end}`)) continue
      avoided.add(`${flag.start}:${flag.end}`)
      // The avoided word as the product records it (STUMP-BRAND-001.3).
      flags.push({ ...flag, word: flag.reason, blocking: true })
      continue
    }
    if (flag.code !== 'claim_unmatched') { flags.push({ ...flag, blocking: !figures.has(`${flag.start}:${flag.end}`) }); continue }
    // An unmatched sentence stays flagged until it is backed or removed. Only one that states a number, a comparison, a superlative,
    // compliance or a guarantee stops the item; one that only describes what the product does is flagged for a person to back.
    const because = unmatched.get(`${flag.start}:${flag.end}`)
    flags.push({ ...flag, because: because ?? null, blocking: !because || because.some(reason => reason !== 'capability' && reason !== 'figure') })
  }

  // Network limits, counted the network's way (STUMP-DRAFT-001.1-.2).
  const counts = countDraft({ network, ...(counted(network) ? await asSent(db, draft, network) : draft) })
  flags.push(...counts.flags)
  // Pictures, captions and what else Facebook, Instagram or Google would turn down, on the account or at the venue it is for.
  const local = network ?? (venue ? venueNetwork(venue, []) : null)
  if (isLocalNetwork(local)) flags.push(...await localFlags(db, local, draft, counted(network)))

  // Disclosure (D-2, STUMP-TRUTH-002): a connected person, anywhere but the company's own accounts.
  const lines = [venueDisclosureLine(venue), ...(person?.disclosure_lines ?? [])].filter((line): line is string => !!line)
  const cut = network ? SEE_MORE_CUT[network] : undefined
  // A short link to the product is still a link to the product.
  const linked = extractMentions((await shortDestinations(db, text)).join('\n'), { products: brand.products.map(productProfile), company_names: brand.company_names })
  const mentions = { ...claimCheck.mentions, products: [...claimCheck.mentions.products, ...linked.products], company: [...claimCheck.mentions.company, ...linked.company],
    competitors: [...claimCheck.mentions.competitors, ...linked.competitors] }
  const disclosure = checkDisclosure({ text, mentions, connection: person?.connection ?? null, company_account: account?.owner_kind === 'company',
    lines, terms: brandTerms(brand), ...(cut ? { cut } : {}) })
  if (disclosure.status === 'missing') flags.push({ code: 'disclosure_missing', blocking: true, rule: 'D-2', because: disclosure.because, connection: person?.connection ?? null, ...(venueDisclosureLine(venue) ? { venue_line: venueDisclosureLine(venue) } : {}) })
  if (disclosure.status === 'below_cut') flags.push({ code: 'disclosure_below_cut', blocking: true, rule: 'D-2', cut, network })

  // AI text where the venue allows it only with disclosure (STUMP-VENUE-002.7): text the AI provider or an agent wrote carries the venue's line.
  const aiRule = venue ? rulesOf(venue).ai_text : null
  if ((draft.ai || draft.agent || answer?.agent_written) && aiRule?.value === 'allowed_with_disclosure') {
    const line = venueDisclosureLine(venue)
    if (!line || !text.toLowerCase().includes(line.toLowerCase())) flags.push({ code: 'ai_disclosure_missing', blocking: true, rule: 'ai_text', venue_id: venue!.id,
      source_url: aiRule.source_url ?? null, ...(line ? { venue_line: line } : {}) })
  }

  // An image without alt text (STUMP-PUBLISH-002.5).
  for (const media of unlabelled) flags.push({ code: 'alt_text_missing', blocking: true, media_id: media.id, name: media.name, type: media.type })

  // A picture the post had in the tool it was imported from and does not hold here: it never goes out without it unnoticed.
  if (draft.id && importedPictures(draft.options).length) {
    const attached = draft.media?.length ?? (await db.prepare('SELECT COUNT(*) AS n FROM stump_media WHERE item_id=?').bind(draft.id).first<{ n: number }>())?.n ?? 0
    const missing = pictureFlag(draft.options, attached)
    if (missing) flags.push(missing)
  }

  // The venue's rules where the item is aimed: outside its promotion thread, a link where links are banned,
  // or the company's account where only members post (D-3). The flag has the venue register's shape.
  const reviewedAnswer = !!answer && answer.item_id === draft.id && answer.text === draft.text && answer.venue_id === venue?.id
    && answer.venue_revision === venue.revision && !draft.account_id && draft.format === 'reply'
  const held = venue ? venueHold(venue, draft, reviewedAnswer) : null
  // `where` and `thread_url` let a screen link the words that name the venue's thread, never printing its address.
  if (held) flags.push({ code: 'venue_rule', blocking: true, venue_id: held.venue_id, rule: held.rule, reason: held.reason, source_url: held.source_url,
    ...(held.where ? { where: held.where } : {}), ...(held.thread_url ? { thread_url: held.thread_url } : {}), ...(held.unrecorded ? { unrecorded: true } : {}) })

  if (venue && !draft.account_id && draft.format === 'post' && draftPlan(draft.options)) flags.push(...planWarnings(venue))
  if (venue) flags.push(...await ruleWarnings(db, venue, now))

  // Vote requests where the venue's platform bans them (STUMP-TRUTH-003.5).
  for (const finding of venue?.platform ? screenDraftForVenue(text, venue.platform) : []) {
    const act = bannedAct(finding.act)
    flags.push({ code: 'vote_request', blocking: true, rule: 'D-4', act: act.id, source: act.source_url, text: finding.text, start: finding.start, end: finding.end })
  }

  const { duplicates, flags: repeats } = await repeatsOf(db, brand, draft, account, now)
  flags.push(...repeats)

  // A draft passes when nothing stops it and every claim it makes is matched (STUMP-BRAND-004.1, .4): a statement only flagged for a
  // person to back leaves it free to be marked ready, but it has not passed until someone backs or removes it. A figure alone fails nothing.
  return {
    passed: !flags.some(flag => flag.blocking) && claimCheck.claims.every(finding => finding.status === 'matched' || onlyFigure(finding)), claims: claimCheck.claims, mentions: claimCheck.mentions, flags, counts: counts.counts,
    disclosure: { required: disclosure.required, status: disclosure.status, because: disclosure.because }, duplicates, claims_used: claimsUsed(claimCheck.claims), venue_hold: held,
  }
}

/** The check as both doors return it from stump.drafts.check run (V1: passed, claims, mentions, flags). */
export const checkView = (result: CheckResult) => JSON.parse(JSON.stringify({
  passed: result.passed, claims: result.claims, mentions: result.mentions, flags: result.flags, counts: result.counts, disclosure: result.disclosure, duplicates: result.duplicates,
})) as Pick<CheckResult, 'passed' | 'claims' | 'mentions' | 'flags' | 'counts' | 'disclosure' | 'duplicates'>
