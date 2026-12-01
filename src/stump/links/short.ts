import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { isOwnHost } from '../lib/text/index.ts'
import { readRules } from './rules.ts'

export const SHORT_PATH = '/s/'
export const shortPath = (code: string) => SHORT_PATH + code
export const SHORT_CODE = '[0-9a-f]{12}'
export const DESTINATION_MAX_LENGTH = 4096
const PAGE_SIZE = 30

interface LinkRow {
  code: string
  destination: string
  clicks: number
  preview_hits: number
}

interface VersionRow {
  revision: number
  destination: string
  person_id: string
  agent_id: string | null
  changed_at: number
}

const latestDestination = `(SELECT destination FROM stump_short_link_versions
  WHERE code = stump_short_links.code ORDER BY revision DESC LIMIT 1)`
const linkSelect = `SELECT code, clicks, preview_hits, ${latestDestination} AS destination FROM stump_short_links`

function linkView(row: LinkRow, origin: string) {
  return { ...row, short_url: new URL(shortPath(row.code), origin).href }
}

export function webDestination(input: string, origin: string, field = 'destination'): URL {
  const url = URL.parse(input)
  if (!/^https?:\/\//i.test(input) || !url || url.username || url.password) {
    refuse('invalid_arguments', { field, reason: 'Enter a complete HTTP or HTTPS URL without a username or password.' })
  }
  if (url.hostname === new URL(origin).hostname && (url.pathname === '/s' || url.pathname.startsWith(SHORT_PATH))) {
    refuse('invalid_arguments', { field, reason: 'Enter the destination URL itself.' })
  }
  return url
}

async function checkedDestination(ctx: ActionContext, input: string): Promise<string> {
  const url = webDestination(input, ctx.env.AUTH_ORIGIN)
  const rules = await readRules(ctx.db)
  if (!rules || !isOwnHost(url.hostname, rules.own_domains)) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Use a destination on a company domain listed in Link tags.' })
  }
  const tags = new Set([...url.searchParams].filter(([, value]) => value.trim()).map(([name]) => name.toLowerCase()))
  if (['utm_source', 'utm_medium', 'utm_content'].some(tag => !tags.has(tag))) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Use a URL with source, medium and content UTM tags. Try a link in this page can add them.' })
  }
  return url.href
}

export const newShortCode = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12)

export function shortLinkStatements(ctx: ActionContext, code: string, destination: string, at: number, bioVersion?: string) {
  const { db } = ctx
  const link = bioVersion
    ? db.prepare(`INSERT INTO stump_short_links (code, created_at, bio_version_id)
        SELECT ?, ?, id FROM stump_bio_versions WHERE id = ?`).bind(code, at, bioVersion)
    : db.prepare('INSERT INTO stump_short_links (code, created_at) VALUES (?, ?)').bind(code, at)
  const version = db.prepare(`INSERT INTO stump_short_link_versions (code, revision, destination, person_id, agent_id, changed_at)
    SELECT code, 1, ?, ?, ?, ? FROM stump_short_links WHERE code = ? AND bio_version_id IS ?`)
    .bind(destination, ctx.person.id, ctx.agent?.id ?? null, at, code, bioVersion ?? null)
  return [link, version]
}

export async function createShortLink(ctx: ActionContext, input: string) {
  const destination = await checkedDestination(ctx, input)
  const code = newShortCode()
  await ctx.db.batch(shortLinkStatements(ctx, code, destination, ctx.now()))
  ctx.emit('links.shortened', `stump://links/${code}`)
  return linkView({ code, destination, clicks: 0, preview_hits: 0 }, ctx.env.AUTH_ORIGIN)
}

export async function changeShortDestination(ctx: ActionContext, code: string, input: string) {
  const destination = await checkedDestination(ctx, input)
  const version = await ctx.db.prepare(`INSERT INTO stump_short_link_versions (code, revision, destination, person_id, agent_id, changed_at)
    SELECT code, revision + 1, ?, ?, ?, ? FROM stump_short_link_versions WHERE code = ?
      AND EXISTS (SELECT 1 FROM stump_short_links WHERE code = ? AND bio_version_id IS NULL)
    ORDER BY revision DESC LIMIT 1 RETURNING revision`).bind(destination, ctx.person.id, ctx.agent?.id ?? null, ctx.now(), code, code).first<{ revision: number }>()
  if (!version) refuse('not_found', { short_code: code })
  ctx.emit('links.destination_changed', `stump://links/${code}`, { revision: version.revision })
  return { code, destination, revision: version.revision }
}

export async function listShortLinks(ctx: ActionContext, offset: number) {
  const { results } = await ctx.db.prepare(`${linkSelect} WHERE bio_version_id IS NULL ORDER BY created_at DESC, code DESC LIMIT ? OFFSET ?`)
    .bind(PAGE_SIZE + 1, offset).all<LinkRow>()
  return { items: results.slice(0, PAGE_SIZE).map(row => linkView(row, ctx.env.AUTH_ORIGIN)),
    previous_offset: offset > 0 ? Math.max(0, offset - PAGE_SIZE) : null,
    next_offset: results.length > PAGE_SIZE ? offset + PAGE_SIZE : null }
}

export async function shortLinkHistory(db: D1Database, code: string, before: number | null) {
  const { results } = await db.prepare(`SELECT revision, destination, person_id, agent_id, changed_at FROM stump_short_link_versions
    WHERE code = ? AND EXISTS (SELECT 1 FROM stump_short_links WHERE code = ? AND bio_version_id IS NULL)
      ${before === null ? '' : 'AND revision < ?'} ORDER BY revision DESC LIMIT ?`)
    .bind(code, code, ...(before === null ? [] : [before]), PAGE_SIZE + 1).all<VersionRow>()
  if (before === null && !results.length) refuse('not_found', { short_code: code })
  const items = results.slice(0, PAGE_SIZE).map(row => ({ ...row, changed_at: new Date(row.changed_at).toISOString() }))
  return { items, next_before_revision: results.length > PAGE_SIZE ? items.at(-1)!.revision : null }
}

// Keep the counter and destination in one statement. No request metadata is stored.
export async function shortDestination(db: D1Database, code: string, kind: 'preview' | 'click' | 'head', now: number) {
  const visible = `code = ? AND (bio_version_id IS NULL OR EXISTS (
    SELECT 1 FROM stump_bio_versions v JOIN stump_accounts a ON a.id = v.account_id
    WHERE v.id = stump_short_links.bio_version_id AND v.superseded = 0 AND v.publish_at <= ? AND a.owner_kind = 'company'
  ))`
  const sql = kind === 'head' ? `SELECT ${latestDestination} AS destination FROM stump_short_links WHERE ${visible}`
    : `UPDATE stump_short_links SET ${kind === 'preview' ? 'preview_hits = preview_hits + 1' : 'clicks = clicks + 1'}
      WHERE ${visible} RETURNING ${latestDestination} AS destination`
  return (await db.prepare(sql).bind(code, now).first<{ destination: string }>())?.destination ?? null
}
