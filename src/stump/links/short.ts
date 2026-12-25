import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { isOwnHost } from '../lib/text/index.ts'
import { contentOf } from './content.ts'
import { readRules } from './rules.ts'

const SHORT_PATH = '/s/'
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
  return { ...row, short_url: new URL(`${SHORT_PATH}${row.code}`, origin).href }
}

/** Whether an address opens only on the computer Stump runs on. */
export function isLocalOrigin(origin: string): boolean {
  const host = new URL(origin).hostname
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host)
}

/** What to know before a short link goes in a post, where this Stump runs at an address only its own computer can open; null anywhere else. */
export function onlyHere(origin: string): string | null {
  return !isLocalOrigin(origin) ? null : `Short links here start with ${origin}, which opens only on the computer Stump runs on. In a post for the public one is a dead link. They work once Stump is deployed at a public address, or in a rehearsal on this computer.`
}

/** `now` is where the link leads already: with the tags switched off no domain is on record, and a page that moved can still be followed on its own site. */
async function checkedDestination(ctx: ActionContext, input: string, now?: string): Promise<string> {
  const url = URL.parse(input)
  if (!/^https?:\/\//i.test(input) || !url || url.username || url.password) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Enter a complete HTTP or HTTPS URL without a username or password.' })
  }
  const own = (await readRules(ctx.db))?.own_domains ?? []
  if (!isOwnHost(url.hostname, own.length || !now ? own : [new URL(now).hostname])) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Use a destination on a company domain listed in Link tags.' })
  }
  if (url.hostname === new URL(ctx.env.AUTH_ORIGIN).hostname && (url.pathname === '/s' || url.pathname.startsWith(SHORT_PATH))) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Enter the tagged destination URL itself.' })
  }
  const tags = new Set([...url.searchParams].filter(([, value]) => value.trim()).map(([name]) => name.toLowerCase()))
  if (['utm_source', 'utm_medium', 'utm_content'].some(tag => !tags.has(tag))) {
    refuse('invalid_arguments', { field: 'destination', reason: 'Use a URL with source, medium and content UTM tags. Try a link in this page can add them.' })
  }
  return url.href
}

/** The codes of short links named in a text, each once. */
export const shortCodesIn = (text: string) => [...new Set([...text.matchAll(new RegExp(`${SHORT_PATH}(${SHORT_CODE})(?![0-9a-z])`, 'g'))].map(match => match[1]))]

export const SHORT_LINK = `SELECT code,${latestDestination} AS destination FROM stump_short_links WHERE code=?`
/** The versions of one link, the one readers reach now first. */
export const LINK_VERSIONS = 'SELECT revision,destination FROM stump_short_link_versions WHERE code=? ORDER BY revision DESC'
/** This company's own short links in a text, with where each leads now. */
async function shortLinksIn(db: D1Database, text: string) {
  const codes = shortCodesIn(text)
  if (!codes.length) return []
  return (await Promise.all(codes.map(code => db.prepare(SHORT_LINK).bind(code).first<{ code: string; destination: string }>()))).filter(row => row !== null)
}

/** The paths of this company's own short links in a text. Their tags are on the destination. */
export const shortPaths = async (db: D1Database, text: string) => (await shortLinksIn(db, text)).map(row => SHORT_PATH + row.code)

/** Where the short links in a text lead now, so a check reads what a reader reaches. */
export const shortDestinations = async (db: D1Database, text: string) => (await shortLinksIn(db, text)).map(row => row.destination)

export async function createShortLink(ctx: ActionContext, input: string) {
  const destination = await checkedDestination(ctx, input)
  const code = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
  const at = ctx.now()
  await ctx.db.batch([
    ctx.db.prepare('INSERT INTO stump_short_links (code, created_at) VALUES (?, ?)').bind(code, at),
    ctx.db.prepare(`INSERT INTO stump_short_link_versions (code, revision, destination, utm_content, person_id, agent_id, changed_at)
      VALUES (?, 1, ?, ?, ?, ?, ?)`).bind(code, destination, contentOf(new URL(destination)), ctx.person.id, ctx.agent?.id ?? null, at),
  ])
  ctx.emit('links.shortened', `stump://links/${code}`)
  const warning = onlyHere(ctx.env.AUTH_ORIGIN)
  return { ...linkView({ code, destination, clicks: 0, preview_hits: 0 }, ctx.env.AUTH_ORIGIN), ...(warning ? { warning } : {}) }
}

export async function changeShortDestination(ctx: ActionContext, code: string, input: string) {
  const link = await ctx.db.prepare(SHORT_LINK).bind(code).first<{ destination: string }>()
  if (!link) refuse('not_found', { short_code: code })
  const destination = await checkedDestination(ctx, input, link.destination)
  const version = await ctx.db.prepare(`INSERT INTO stump_short_link_versions (code, revision, destination, utm_content, person_id, agent_id, changed_at)
    SELECT code, revision + 1, ?, ?, ?, ?, ? FROM stump_short_link_versions WHERE code = ? ORDER BY revision DESC LIMIT 1
    RETURNING revision`).bind(destination, contentOf(new URL(destination)), ctx.person.id, ctx.agent?.id ?? null, ctx.now(), code).first<{ revision: number }>()
  if (!version) refuse('not_found', { short_code: code })
  ctx.emit('links.destination_changed', `stump://links/${code}`, { revision: version.revision })
  return { code, destination, revision: version.revision }
}

export async function listShortLinks(ctx: ActionContext, offset: number) {
  const { results } = await ctx.db.prepare(`${linkSelect} ORDER BY created_at DESC, code DESC LIMIT ? OFFSET ?`)
    .bind(PAGE_SIZE + 1, offset).all<LinkRow>()
  return { items: results.slice(0, PAGE_SIZE).map(row => linkView(row, ctx.env.AUTH_ORIGIN)),
    previous_offset: offset > 0 ? Math.max(0, offset - PAGE_SIZE) : null,
    next_offset: results.length > PAGE_SIZE ? offset + PAGE_SIZE : null }
}

export async function shortLinkHistory(db: D1Database, code: string, before: number | null) {
  const { results } = await db.prepare(`SELECT revision, destination, person_id, agent_id, changed_at FROM stump_short_link_versions
    WHERE code = ? ${before === null ? '' : 'AND revision < ?'} ORDER BY revision DESC LIMIT ?`)
    .bind(code, ...(before === null ? [] : [before]), PAGE_SIZE + 1).all<VersionRow>()
  if (before === null && !results.length) refuse('not_found', { short_code: code })
  const items = results.slice(0, PAGE_SIZE).map(row => ({ ...row, changed_at: new Date(row.changed_at).toISOString() }))
  return { items, next_before_revision: results.length > PAGE_SIZE ? items.at(-1)!.revision : null }
}

// The counter and destination come from one statement. No request metadata is stored.
export async function shortDestination(db: D1Database, code: string, kind: 'preview' | 'click' | 'head') {
  const sql = kind === 'head' ? `SELECT ${latestDestination} AS destination FROM stump_short_links WHERE code = ?`
    : `UPDATE stump_short_links SET ${kind === 'preview' ? 'preview_hits = preview_hits + 1' : 'clicks = clicks + 1'}
      WHERE code = ? RETURNING ${latestDestination} AS destination`
  return (await db.prepare(sql).bind(code).first<{ destination: string }>())?.destination ?? null
}
