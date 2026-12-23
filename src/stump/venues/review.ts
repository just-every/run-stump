import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { stripControls } from '../lib/discovery/text.ts'
import { AnswerTooLargeError, NotPublicError, publicFetch } from '../net/fetch.ts'
import { pageText } from '../net/page-text.ts'
import { jsonRuleText } from './rule-json.ts'
import { RULE_KEYS, rulesOf, type VenueRow } from './model.ts'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const PAGE_BYTES = 512 * 1024
const TEXT_LIMIT = 32_000
const PER_TICK = 4

export interface RuleSchedule { check_every_hours: number; max_rule_age_days: number }
interface Source { venue_id: string; source_url: string; owner_id: string }
interface Page extends Source {
  version: string | null; page_text: string | null; checked_at: number | null;
  succeeded_at: number | null; error: string | null; review_id: string | null
}
interface Review extends Source {
  id: string; before_text: string; after_text: string; opened_at: number;
  latest_id: string; first_pending_id: string
}

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
const pages = `FROM stump_venue_rule_sources s LEFT JOIN stump_venue_rule_pages p USING (venue_id,source_url)`

export async function ruleSchedule(db: D1Database): Promise<RuleSchedule> {
  return await db.prepare('SELECT check_every_hours,max_rule_age_days FROM stump_venue_rule_settings WHERE id=1').first<RuleSchedule>()
    ?? { check_every_hours: 24, max_rule_age_days: 30 }
}

export async function saveRuleSchedule(db: D1Database, schedule: RuleSchedule) {
  await db.prepare('INSERT INTO stump_venue_rule_settings VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET check_every_hours=excluded.check_every_hours,max_rule_age_days=excluded.max_rule_age_days')
    .bind(schedule.check_every_hours, schedule.max_rule_age_days).run()
  return schedule
}

function staleRules(venue: VenueRow, schedule: RuleSchedule, now: number) {
  const rules = rulesOf(venue)
  // Read dates have day precision. Compare calendar dates in UTC.
  const cutoff = new Date(now - schedule.max_rule_age_days * DAY).toISOString().slice(0, 10)
  return RULE_KEYS.filter(key => {
    const date = rules[key]?.read_at
    return date && date < cutoff
  })
}

const pending = `SELECT r.*,p.review_id AS latest_id,
    (SELECT first.id FROM stump_venue_rule_reviews first
      WHERE first.venue_id=r.venue_id AND first.source_url=r.source_url AND first.reviewed_at IS NULL
      ORDER BY first.sequence LIMIT 1) AS first_pending_id
  FROM stump_venue_rule_reviews r
  JOIN stump_venue_rule_pages p ON p.venue_id=r.venue_id AND p.source_url=r.source_url
  JOIN stump_venue_rule_sources s ON s.venue_id=r.venue_id AND s.source_url=r.source_url
  WHERE r.reviewed_at IS NULL AND r.venue_id=?1`

export async function ruleReview(db: D1Database, venue: VenueRow, now: number) {
  const schedule = await ruleSchedule(db)
  const [status, changes] = await db.batch([
    db.prepare(`SELECT s.source_url,p.checked_at,p.succeeded_at,p.error ${pages} WHERE s.venue_id=? ORDER BY s.source_url`).bind(venue.id),
    db.prepare(`${pending} ORDER BY r.source_url,r.sequence`).bind(venue.id),
  ])
  return {
    venue_id: venue.id, schedule, stale_rules: staleRules(venue, schedule, now),
    pages: (status!.results as Page[]).map(p => ({ source_url: p.source_url, checked_at: iso(p.checked_at), succeeded_at: iso(p.succeeded_at), error: p.error })),
    changes: (changes!.results as unknown as Review[]).map(r => ({
      id: r.id, source_url: r.source_url, owner_id: r.owner_id, before_text: r.before_text, after_text: r.after_text,
      opened_at: iso(r.opened_at), can_accept: r.id === r.first_pending_id,
    })),
  }
}

export async function currentRuleChange(db: D1Database, venue: VenueRow, id: string) {
  const change = await db.prepare(`${pending} AND r.id=?2`).bind(venue.id, id).first<Review>()
  if (!change) refuse('conflict', { review_id: id, reason: 'This rule change is no longer awaiting review.' })
  if (change.id !== change.first_pending_id) {
    refuse('conflict', { review_id: id, first_pending_id: change.first_pending_id, reason: 'Review the earlier change to this page first.' })
  }
  return change
}

/** Just the facts needed to warn a draft author, without loading the page snapshots. */
export async function ruleWarnings(db: D1Database, venue: VenueRow, now: number) {
  const [schedule, checks] = await Promise.all([
    ruleSchedule(db),
    db.prepare(`SELECT COUNT(p.error) AS failures, MAX(EXISTS (
      SELECT 1 FROM stump_venue_rule_reviews r WHERE r.venue_id=s.venue_id AND r.source_url=s.source_url AND r.reviewed_at IS NULL
    )) AS pending ${pages} WHERE s.venue_id=?`).bind(venue.id).first<{ failures: number; pending: number }>(),
  ])
  const stale = staleRules(venue, schedule, now)
  const flag = (code: string, reason: string) => ({ code, reason, venue_id: venue.id, blocking: false })
  return [
    ...(stale.length ? [{ ...flag('venue_rules_stale', `${venue.name} has rules older than ${schedule.max_rule_age_days} days.`), rules: stale }] : []),
    ...(checks?.failures ? [flag('venue_rule_check_failed', `A rule page for ${venue.name} could not be checked.`)] : []),
    ...(checks?.pending ? [flag('venue_rule_change_pending', `${venue.name} has a rule change awaiting review.`)] : []),
  ]
}

/** `excerpt` is the opening of a page too long to compare: readable, never a baseline. */
type Observation = { text: string; error: null } | { text: null; error: string; excerpt?: string }
async function readRulePage(env: StumpEnv, url: string): Promise<Observation> {
  try {
    const response = await publicFetch(env, fetch, { maxBytes: PAGE_BYTES })(url, {
      headers: { accept: 'text/html, application/xhtml+xml, text/plain, application/json;q=0.9' }, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return { text: null, error: `The page answered HTTP ${response.status}.` }
    }
    const type = response.headers.get('content-type') ?? ''
    if (type && !/^(text\/(html|plain|markdown)|application\/(xhtml\+xml|json))(;|$)/i.test(type)) {
      await response.body?.cancel()
      return { text: null, error: 'The page did not return readable text.' }
    }
    const raw = await response.text()
    const json = /^application\/json(;|$)/i.test(type)
    if (json && jsonRuleText(raw) === null) return { text: null, error: 'The page did not return a list of rules.' }
    // An agent reads this page and a person checks it: both get the characters a person can see.
    const text = stripControls((json ? jsonRuleText(raw)! : /html/i.test(type) || (!type && /^\s*</.test(raw)) ? pageText(raw, true).text : raw)
      .replace(/[\t \r\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n+/g, '\n').trim())
    if (!text.trim()) return { text: null, error: 'The page had no readable text.' }
    if (text.length > TEXT_LIMIT) return { text: null, error: 'The page text is too long to compare.', excerpt: text.slice(0, TEXT_LIMIT) }
    return { text, error: null }
  } catch (error) {
    return { text: null, error: error instanceof NotPublicError ? 'The source is not a public web page.'
      : error instanceof AnswerTooLargeError ? 'The page is too large to check.' : 'The page could not be reached.' }
  }
}

async function pollPage(env: StumpEnv, page: Page, now: number) {
  const observation = await readRulePage(env, page.source_url)
  const version = crypto.randomUUID()
  // A snapshot from before unseen characters were dropped is not a changed page.
  const changed = observation.text !== null && page.page_text !== null && observation.text !== stripControls(page.page_text)
  // The source must still belong to the venue and no other poll may have committed since our read.
  // Store the observation and its task together. A repeat of the same text keeps the current task.
  const statements = [env.DB.prepare(`INSERT INTO stump_venue_rule_pages
      (venue_id,source_url,version,page_text,checked_at,succeeded_at,error,review_id)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8
    WHERE EXISTS (SELECT 1 FROM stump_venue_rule_sources WHERE venue_id=?1 AND source_url=?2)
    ON CONFLICT(venue_id,source_url) DO UPDATE SET version=excluded.version,page_text=excluded.page_text,
      checked_at=excluded.checked_at,succeeded_at=excluded.succeeded_at,error=excluded.error,review_id=excluded.review_id
    WHERE stump_venue_rule_pages.version IS ?9 AND stump_venue_rule_pages.checked_at<=?5`)
    .bind(page.venue_id, page.source_url, version, observation.text ?? page.page_text, now,
      observation.text === null ? page.succeeded_at : now, observation.error, changed ? version : page.review_id, page.version)]
  if (changed) statements.push(env.DB.prepare(`INSERT INTO stump_venue_rule_reviews
    (id,venue_id,source_url,owner_id,before_text,after_text,opened_at,sequence)
    SELECT ?1,?2,?3,?4,?5,?6,?7,COALESCE((
      SELECT sequence+1 FROM stump_venue_rule_reviews WHERE venue_id=?2 AND source_url=?3 ORDER BY sequence DESC LIMIT 1
    ),1) WHERE changes()=1`)
    .bind(version, page.venue_id, page.source_url, page.owner_id, page.page_text, observation.text, now))
  await env.DB.batch(statements)
  return observation
}

const selectPage = `SELECT s.*,p.version,p.page_text,p.checked_at,p.succeeded_at,p.error,p.review_id ${pages}`

/** The page as a source one of the venue's rules cites, or null before any does. */
export const rulePage = (db: D1Database, venueId: string, url: string) =>
  db.prepare(`${selectPage} WHERE s.venue_id=? AND s.source_url=?`).bind(venueId, url).first<Page>()

/**
 * Reads one rules page now and answers its words. A page a rule cites is also compared with its last
 * snapshot; one nobody has cited yet is only read, so its rules can be recorded from what it says.
 */
export async function checkRulePage(env: StumpEnv, venue: VenueRow, url: string, now: number) {
  const recorded = await rulePage(env.DB, venue.id, url)
  const seen = recorded ? await pollPage(env, recorded, now) : await readRulePage(env, url)
  const excerpt = seen.text === null ? seen.excerpt ?? null : null, text = seen.text ?? excerpt
  return { ...await ruleReview(env.DB, venue, now),
    page: { source_url: url, recorded: !!recorded, read_at: text === null ? null : new Date(now).toISOString().slice(0, 10), text, truncated: excerpt !== null, error: seen.error } }
}

export async function pollDueRulePages(env: StumpEnv, now: number) {
  const schedule = await ruleSchedule(env.DB)
  const due = (await env.DB.prepare(`${selectPage}
    WHERE p.checked_at IS NULL OR p.checked_at<=?
    ORDER BY p.checked_at,s.venue_id,s.source_url LIMIT ?`)
    .bind(now - schedule.check_every_hours * HOUR, PER_TICK).all<Page>()).results
  const results = await Promise.allSettled(due.map(page => pollPage(env, page, now)))
  for (const result of results) if (result.status === 'rejected') console.error('Venue rule check could not be saved', result.reason)
}
