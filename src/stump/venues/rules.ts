// Venue rules and the routes they allow (STUMP-VENUE-002, D-3). Routes follow
// each rule's value, sourced or not; a rule with no source reads as unsourced
// (STUMP-VENUE-002.5). Every act on a venue reads the rules at the moment it runs.
import { answerReview } from '../drafting/answer.ts'
import { draftPlan, type DraftPlan } from '../drafting/plan.ts'
import { extractUrls } from '../lib/text/index.ts'
import { refuse } from '../actions/refusals.ts'
import { normalizeVenueUrl } from '../lib/imports/index.ts'
import { heldForImport, moveItem, type ItemState, type Mover } from '../items/state.ts'
import { RULE_KEYS, rulesOf, type Rule, type RuleKey, type Rules, type VenueRow } from './model.ts'

export const ROUTES = ['publish', 'handoff_draft', 'handoff_brief'] as const
export type Route = typeof ROUTES[number]

export const HN_GUIDELINES = 'https://news.ycombinator.com/newsguidelines.html'
export const isHackerNews = (url: string | null) => !!url && new URL(url).hostname === 'news.ycombinator.com'

const VALUES: Partial<Record<RuleKey, readonly string[]>> = {
  // 'api' and 'company_account' both let software post from the company's own account.
  posting: ['api', 'company_account', 'members_only'],
  ai_text: ['allowed', 'allowed_with_disclosure', 'banned'],
  self_promotion: ['allowed', 'thread', 'day', 'ratio', 'banned'],
  links: ['allowed', 'banned'],
}

const source = { type: ['string', 'null'], maxLength: 2048 }
const readAt = { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const ruleSchema = (value: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: ['object', 'null'], additionalProperties: false, required: ['value'],
  properties: { value, source_url: source, read_at: readAt, sourced: { type: 'boolean' }, detail: { type: ['string', 'null'], maxLength: 300 }, ...extra },
})
/** The `rules` argument: any of the six rules, each {value, source_url, read_at}; null removes one. */
export const RULES_SCHEMA = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    posting: ruleSchema({ enum: VALUES.posting }),
    ai_text: ruleSchema({ enum: VALUES.ai_text }),
    // A rule that keeps self-promotion to one thread names that thread's address.
    self_promotion: ruleSchema({ enum: VALUES.self_promotion }, { thread_url: source }),
    links: ruleSchema({ enum: VALUES.links }),
    disclosure_line: ruleSchema({ type: 'string', minLength: 1, maxLength: 280 }),
    gates: ruleSchema({
      type: 'object', additionalProperties: false, minProperties: 1,
      properties: { karma: { type: 'integer', minimum: 0 }, account_age_days: { type: 'integer', minimum: 0 }, approval: { type: 'boolean' }, membership: { type: 'boolean' } },
    }),
  },
}

const httpUrl = (value: unknown) => { try { return typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol) } catch { return false } }
const realDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

/** One rule as stored: `sourced` is computed from its source URL and read date, never taken from the caller. */
export function normalizeRule(key: RuleKey, input: Record<string, unknown>): Rule {
  if (input.source_url != null && !httpUrl(input.source_url)) refuse('invalid_arguments', { field: `rules.${key}.source_url`, reason: 'Give the http(s) page the rule comes from.' })
  if (input.read_at != null && !realDate(input.read_at)) refuse('invalid_arguments', { field: `rules.${key}.read_at` })
  if (input.thread_url != null && !httpUrl(input.thread_url)) refuse('invalid_arguments', { field: `rules.${key}.thread_url`, reason: 'Give the http(s) address of the thread.' })
  const source_url = (input.source_url as string | null | undefined) ?? null, read_at = (input.read_at as string | null | undefined) ?? null
  const value = key === 'disclosure_line' ? String(input.value).trim() : input.value
  const thread_url = input.value === 'thread' && typeof input.thread_url === 'string' ? input.thread_url.trim() : null
  return { value, source_url, read_at, sourced: source_url !== null && read_at !== null, ...(input.detail ? { detail: String(input.detail).trim() } : {}), ...(thread_url ? { thread_url } : {}) }
}

const ruleWords = (rule: Rule | null) => rule === null ? 'none'
  : `${typeof rule.value === 'string' ? rule.value : JSON.stringify(rule.value)}${rule.thread_url ? ` in ${rule.thread_url}` : ''}${rule.sourced ? '' : ' (unsourced)'}`
const sameRule = (a: Rule | null, b: Rule | null) => JSON.stringify(a && { ...a, origin: undefined }) === JSON.stringify(b && { ...b, origin: undefined })

/** The rules that differ between two sets, each as "key: old -> new" (STUMP-VENUE-002.4). */
export function ruleChanges(before: Rules, after: Rules): string[] {
  return RULE_KEYS.filter(key => !sameRule(before[key], after[key])).map(key => `${key}: ${ruleWords(before[key])} -> ${ruleWords(after[key])}`)
}

/** The stored rules with the given ones replaced (null removes a rule). */
export function mergeRules(current: Rules, changes: Record<string, unknown>): Rules {
  const next = { ...current }
  for (const key of RULE_KEYS) {
    if (!Object.hasOwn(changes, key)) continue
    const change = changes[key]
    next[key] = change === null ? null : normalizeRule(key, change as Record<string, unknown>)
  }
  return next
}

export interface RouteReason { route: Route; open: boolean; rule: RuleKey | 'status' | 'archived' | null; because: string; source_url?: string | null; read_at?: string | null }
export interface RouteAnswer { venue_id: string; routes: Route[]; reasons: RouteReason[]; unsourced: RuleKey[] }

const said = (rule: Rule | null, ...values: string[]) => rule !== null && values.includes(String(rule.value))

/**
 * The routes an item to this venue may take, decided only from its rules
 * (STUMP-VENUE-002.1, .2): publishing needs a rule that lets software post from
 * the company's account; a hand-off with a draft is open unless a rule bans
 * AI-written text; a hand-off with a brief and facts is always the floor. Each
 * rule decides by its value whether or not it is sourced, and `unsourced` names
 * the rules that have no source yet (STUMP-VENUE-002.5).
 */
export function routesFor(venue: Pick<VenueRow, 'id' | 'status' | 'archived' | 'url' | 'rules'>): RouteAnswer {
  const rules = rulesOf(venue), reasons: RouteReason[] = []
  const unsourced = RULE_KEYS.filter(key => rules[key] !== null && !rules[key]!.sourced)
  const closeAll = (rule: RouteReason['rule'], because: string) => ROUTES.forEach(route => reasons.push({ route, open: false, rule, because }))
  if (venue.archived === 1) closeAll('archived', 'The venue is archived.')
  else if (venue.status === 'excluded') closeAll('status', 'The venue is excluded.')
  else if (said(rules.self_promotion, 'banned')) closeAll('self_promotion', 'The venue bans self-promotion.')
  else if (isHackerNews(venue.url)) {
    const evidence = { source_url: HN_GUIDELINES, read_at: '2026-12-13' }
    reasons.push(
      { route: 'publish', open: false, rule: 'posting', because: 'The named author submits and replies on Hacker News.', ...evidence },
      { route: 'handoff_draft', open: false, rule: 'ai_text', because: 'Hacker News asks the author to write their own words.', ...evidence },
      { route: 'handoff_brief', open: true, rule: 'ai_text', because: 'Give the author the sourced facts.', ...evidence },
    )
  } else {
    const posting = rules.posting, ai = rules.ai_text
    const unsourcedNote = (rule: Rule | null) => rule && !rule.sourced ? ' The rule has no source yet.' : ''
    reasons.push(said(posting, 'api', 'company_account')
      ? { route: 'publish', open: true, rule: 'posting', because: `Software may post from the company account.${unsourcedNote(posting)}` }
      : { route: 'publish', open: false, rule: 'posting', because: said(posting, 'members_only') ? 'Only members post here.' : 'No posting rule is recorded.' })
    // Only a rule that bans AI-written text closes the draft (STUMP-HANDOFF-001): with none recorded, the member still gets a draft to edit.
    reasons.push(said(ai, 'banned')
      ? { route: 'handoff_draft', open: false, rule: 'ai_text', because: `AI-written text is banned here.${unsourcedNote(ai)}` }
      : { route: 'handoff_draft', open: true, rule: 'ai_text', because: ai === null ? 'No AI text rule is recorded.'
        : `${ai.value === 'allowed_with_disclosure' ? 'AI-written text is allowed with disclosure.' : 'AI-written text is allowed.'}${unsourcedNote(ai)}` })
    reasons.push({ route: 'handoff_brief', open: true, rule: null, because: 'A member can always post in their own words from a brief and facts.' })
  }
  for (const reason of reasons) {
    if (reason.source_url !== undefined || !reason.rule || !Object.hasOwn(rules, reason.rule)) continue
    const rule = rules[reason.rule as RuleKey]
    reason.source_url = rule?.source_url ?? null
    reason.read_at = rule?.read_at ?? null
  }
  return { venue_id: venue.id, routes: reasons.filter(reason => reason.open).map(reason => reason.route), reasons, unsourced }
}

/** True when the venue's rules forbid generated text there (STUMP-VENUE-002.2): asking for it is refused and no AI call is made. */
export const generatedTextBanned = (venue: VenueRow) => !routesFor(venue).routes.includes('handoff_draft')

export interface ItemAtVenue { id: string; state: ItemState; format: string; account_id: string | null; text: string | null; parts: string | null; reply_to: string | null; options: string; routes: string; flags: string; hold: string | null }
/** A hold in words; `where` and `thread_url` name the promotion thread, so a screen links the words and never prints the address. */
export interface VenueHold { rule: NonNullable<RouteReason['rule']> | 'flair'; reason: string; source_url: string | null; where?: string; thread_url?: string; time_specific?: true; unrecorded?: true }

export const threadOf = (venue: VenueRow, item: Pick<ItemAtVenue, 'reply_to' | 'options'>) => {
  const reply = item.reply_to ? (JSON.parse(item.reply_to) as { url?: string }).url : undefined
  // A post's thread is its thread_url, or the post an imported entry is aimed at; the venue's own address is no thread.
  const options = JSON.parse(item.options) as { thread_url?: string | null; post_url?: string | null }
  const post = options.post_url && normalizeVenueUrl(options.post_url) !== venue.url_key ? options.post_url : null
  return reply ?? options.thread_url ?? post ?? null
}
/** The thread a URL sits in: a Reddit-style post id where there is one, else the canonical address itself. */
function threadKey(url: string): { host: string; post: string | null; path: string } | null {
  const canonical = normalizeVenueUrl(url)
  if (!canonical) return null
  const parsed = new URL(canonical.includes('://') ? canonical : `https://${canonical}`)
  return { host: parsed.hostname.replace(/^(www|old|new|np)\.reddit\.com$/, 'reddit.com'), post: /\/comments\/([a-z0-9]+)/i.exec(parsed.pathname)?.[1]?.toLowerCase() ?? null, path: parsed.pathname.replace(/\/+$/, '') }
}
/** Whether an item's thread is the venue's promotion thread, or a reply inside it. */
export function inThread(threadUrl: string, itemUrl: string): boolean {
  const thread = threadKey(threadUrl), item = threadKey(itemUrl)
  if (!thread || !item || thread.host !== item.host) return false
  if (thread.post) return thread.post === item.post
  if (thread.host === 'news.ycombinator.com') return normalizeVenueUrl(threadUrl) === normalizeVenueUrl(itemUrl)
  return item.path === thread.path || item.path.startsWith(`${thread.path}/`)
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

function oneWeekday(...fields: unknown[]): number | null {
  const written = fields.filter(value => typeof value === 'string').join(' ').toLowerCase()
  const days = WEEKDAYS.map((day, index) => new RegExp(String.raw`\b${day}s?\b|\b${day.slice(0, 3)}\b`).test(written) ? index : null)
    .filter(day => day !== null)
  return days.length === 1 ? days[0]! : null
}

export function threadDay(venue: VenueRow): number | null {
  const howTo = JSON.parse(venue.how_to_post) as Record<string, unknown>, rule = rulesOf(venue).self_promotion
  if (!rule || !['thread', 'day'].includes(String(rule.value))) return null
  return oneWeekday(howTo.day, howTo.thread, rule.detail)
}

/** A venue may name a day under How to post without a separate promotion rule. */
export function planWeekday(venue: VenueRow) {
  return said(rulesOf(venue).self_promotion, 'day', 'thread') ? threadDay(venue) : oneWeekday(JSON.parse(venue.how_to_post).day)
}

const textOf = (item: Pick<ItemAtVenue, 'text' | 'parts'>) => [item.text ?? '', ...(item.parts ? JSON.parse(item.parts) as string[] : [])].join('\n')

/**
 * The rule that holds this item at this venue now, if any (STUMP-VENUE-002.3,
 * D-3): a post outside the venue's self-promotion thread, a link where links
 * are banned, or an item for the company's account where only members post.
 */
export function holdFor(venue: VenueRow, item: ItemAtVenue | Pick<ItemAtVenue, 'account_id' | 'text' | 'parts' | 'reply_to' | 'options'>, at?: number | null, reviewedAnswer = false): VenueHold | null {
  const rules = rulesOf(venue), name = venue.name
  const hold = (rule: RuleKey, reason: string): VenueHold => ({ rule, reason, source_url: rules[rule]?.source_url ?? null })
  if (venue.archived === 1) return { rule: 'archived', reason: `${name} is archived.`, source_url: null }
  if (venue.status === 'excluded') return { rule: 'status', reason: `${name} is excluded.`, source_url: null }
  if (said(rules.self_promotion, 'banned')) return hold('self_promotion', `${name} bans self-promotion.`)
  if (at != null && said(rules.self_promotion, 'ratio')) {
    return hold('self_promotion', `${name} limits promotion by ratio. Stump cannot establish that this act meets the ratio.`)
  }
  if (at != null && said(rules.self_promotion, 'day')) {
    const weekday = threadDay(venue)
    if (weekday === null || new Date(at).getUTCDay() !== weekday) {
      return { ...hold('self_promotion', weekday === null ? `${name} limits promotion to a day. Record the permitted weekday.`
        : `${name} allows self-promotion on ${WEEKDAYS[weekday]} only.`), time_specific: true }
    }
  }
  if (!reviewedAnswer && said(rules.self_promotion, 'thread')) {
    const rule = rules.self_promotion!, aimed = threadOf(venue, item)
    // The thread in words, never its address: the rule's own description, else its cadence ("its weekly thread").
    const cadence = /(daily|weekly|monthly)/i.exec(rule.thread_url ?? '')?.[1]?.toLowerCase()
    const where = rule.detail ?? (cadence ? `its ${cadence} thread` : rule.thread_url ? 'its thread' : 'its promotion thread')
    // With the thread's address recorded, anything outside that thread is held; without it, anything not in a thread at all.
    if (rule.thread_url ? !aimed || !inThread(rule.thread_url, aimed) : !aimed) {
      return { ...hold('self_promotion', `${name} allows self-promotion only in ${where}.`), where, ...(rule.thread_url ? { thread_url: rule.thread_url } : {}) }
    }
  }
  if (said(rules.links, 'banned') && /https?:\/\//i.test(textOf(item))) return hold('links', `${name} does not allow links.`)
  if (item.account_id && isHackerNews(venue.url)) return { rule: 'posting', reason: 'The named author writes and posts on Hacker News.', source_url: HN_GUIDELINES }
  if (item.account_id && !routesFor(venue).routes.includes('publish')) {
    // Nobody has read who may post here yet: that reserves nothing for a member.
    if (rules.posting === null) return { ...hold('posting', `${name} has no posting rule on record. Read its rules and record who may post there.`), unrecorded: true }
    return hold('posting', `${name} keeps posting for its members; hand it to a member instead.`)
  }
  return null
}

/** A draft date and thread describe a proposed contribution. They confer no posting route. */
export function planHold(venue: VenueRow, item: Pick<ItemAtVenue, 'account_id' | 'text' | 'parts' | 'reply_to' | 'options'>, plan: DraftPlan): VenueHold | null {
  const at = Date.parse(plan.chosen_for ?? plan.time)
  const held = holdFor(venue, { ...item, options: JSON.stringify({ thread_url: plan.thread_url }) }, at)
  if (held) return held
  const rules = rulesOf(venue), promo = rules.self_promotion, instructions = JSON.parse(venue.how_to_post)
  if (venue.status === 'hold') return { rule: 'status', reason: `${venue.name} is on hold.`, source_url: null }
  if (said(rules.links, 'banned') && extractUrls(textOf(item)).length)
    return { rule: 'links', reason: `${venue.name} does not allow links.`, source_url: rules.links!.source_url }
  if (promo?.value === 'thread' && !promo.thread_url)
    return { rule: 'self_promotion', source_url: promo.source_url, reason: `Record the address of ${venue.name}’s promotion thread before checking the target.` }
  const weekday = planWeekday(venue)
  if (weekday === null ? instructions.day : new Date(at).getUTCDay() !== weekday)
    return { rule: 'self_promotion', source_url: promo?.value === 'thread' ? promo.source_url : null,
      reason: weekday === null ? `Check ${venue.name}’s How to post instructions and record a single weekday.`
        : `${venue.name} requires ${WEEKDAYS[weekday]!.replace(/^./, letter => letter.toUpperCase())} (UTC) under ${promo?.value === 'thread' ? 'its promotion thread rule' : 'How to post'}.` }
  if (typeof instructions.flair === 'string' && instructions.flair.trim() && plan.flair !== instructions.flair.trim())
    return { rule: 'flair', source_url: null, reason: `${venue.name} requires the “${instructions.flair.trim()}” flair under How to post.` }
  return null
}

/** Unsourced rules still apply by value. Free-form instructions need an editor's judgment. */
export function planWarnings(venue: VenueRow) {
  const rules = rulesOf(venue), instructions = JSON.parse(venue.how_to_post)
  const flag = (rule: string, reason: string) => ({ code: 'venue_rule', blocking: false, venue_id: venue.id, rule, reason })
  const warnings = []
  for (const key of ['self_promotion', 'links'] as const) {
    const rule = rules[key], name = key === 'links' ? 'link' : 'promotion'
    if (!rule) warnings.push(flag(key, `No ${name} rule recorded for ${venue.name}. Check the venue guidance.`))
    else if (!rule.sourced) warnings.push(flag(key, `${venue.name}’s ${name} rule is unsourced. Confirm its source and read date.`))
  }
  if (instructions.text || instructions.template)
    warnings.push(flag('how_to_post', 'Check the written instructions and any template by hand under How to post.'))
  return warnings
}

const OPEN: readonly ItemState[] = ['draft', 'ready', 'scheduled', 'held', 'paused', 'failed']

/**
 * After the venue's rules change, every item not yet posted there gets the new
 * routes on its next read, with the change in its history; an item a rule now
 * holds moves to held with the rule named, and one only a rule held goes back
 * to draft (STUMP-VENUE-002.4).
 */
export async function refreshItems(db: D1Database, venue: VenueRow, mover: Mover, changes: string[] = []): Promise<D1PreparedStatement[]> {
  const items = (await db.prepare(`SELECT i.*,EXISTS(SELECT 1 FROM stump_answer_reviews r WHERE r.item_id=i.id) AS reviewed FROM stump_items i
    WHERE venue_id=? AND state IN (SELECT value FROM json_each(?))`).bind(venue.id, JSON.stringify(OPEN)).all<ItemAtVenue & { reviewed: number; scheduled_at: number | null }>()).results
  const routes = routesFor(venue).routes, statements: D1PreparedStatement[] = []
  for (const item of items) {
    const review = item.reviewed && item.format === 'reply'
      ? await answerReview(db, venue, { ...item }, mover.now()) : null
    const plan = item.state === 'draft' && item.format === 'post' && !item.account_id && draftPlan(JSON.parse(item.options))
    const before = JSON.parse(item.routes) as string[], hold = plan ? planHold(venue, item, plan) : holdFor(venue, item, item.scheduled_at, review?.status === 'noncommercial')
    const flags = (JSON.parse(item.flags) as Array<{ code: string; venue_id?: string }>).filter(flag => !(flag.code === 'venue_rule' && flag.venue_id === venue.id))
    if (hold && (plan || !hold.time_specific)) flags.push({ code: 'venue_rule', venue_id: venue.id, blocking: true, ...hold } as never)
    if (plan) flags.push(...planWarnings(venue))
    const prior = item.hold === null ? null : JSON.parse(item.hold) as { venue_id?: string; rule?: string }
    const heldByRule = prior?.venue_id === venue.id && prior.rule !== 'shared_limit'
    const changed = before.join(',') !== routes.join(',')
    const set = { routes: JSON.stringify(routes), flags: JSON.stringify(flags) }
    if (hold && !plan && item.state !== 'held' && !heldForImport(item)) {
      statements.push(...moveItem(mover, item, 'held', `${venue.name}: ${hold.reason}`, { ...set, hold: JSON.stringify({ owner_id: mover.person?.id ?? null, reason: hold.reason, rule: hold.rule, source_url: hold.source_url, venue_id: venue.id, next_attempt_at: null }) }))
    } else if (!hold && heldByRule) {
      statements.push(...moveItem(mover, item, 'draft', `${venue.name}: the rule that held it no longer applies`, { ...set, hold: null }))
    } else if (changed || set.flags !== item.flags) {
      statements.push(db.prepare('UPDATE stump_items SET routes=?,flags=?,updated_at=? WHERE id=? AND state=?').bind(set.routes, set.flags, mover.now(), item.id, item.state))
    }
    // The change itself goes in each open item's history: which rule moved and how, then the routes before and after.
    if (changed || changes.length) statements.push(db.prepare('INSERT INTO stump_item_history(id,item_id,from_state,to_state,person_id,agent_id,reason,at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), item.id, item.state, item.state, mover.person?.id ?? null, mover.agent?.id ?? null,
        `${venue.name} rules changed: ${[...changes, `routes ${before.join(', ') || 'none'} -> ${routes.join(', ') || 'none'}`].join('; ')}`, mover.now()))
  }
  return statements
}
