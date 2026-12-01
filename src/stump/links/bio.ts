import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { isOwnHost, tagValue } from '../lib/text/index.ts'
import { readRules } from './rules.ts'
import { newShortCode, shortLinkStatements, webDestination } from './short.ts'

export const BIO_PATH = '/bio/'
export const BIO_MAX_ENTRIES = 20
export const BIO_HEADER_LENGTH = 120
export const BIO_LABEL_LENGTH = 100

export interface BioEntryInput {
  kind: 'link' | 'post'
  label: string
  url: string
  short_code?: string
}
export interface BioEntry extends Omit<BioEntryInput, 'short_code'> {
  code: string
}
interface BioVersion {
  revision: number
  header: string
  entries: string
  medium: string
  publish_at: number
}
export interface BioAccount {
  id: string
  network: string
  handle: string
  display_name: string | null
}

const companyAccounts = "FROM stump_accounts WHERE owner_kind = 'company'"
const accountFields = 'id, network, handle, display_name'
export async function companyBioAccounts(db: D1Database) {
  const { results } = await db.prepare(`SELECT ${accountFields} ${companyAccounts} ORDER BY network, handle, id`).all<BioAccount>()
  return results
}
export async function companyBioAccount(db: D1Database, id: string) {
  const account = await db.prepare(`SELECT ${accountFields} ${companyAccounts} AND id = ?`).bind(id).first<BioAccount>()
  if (!account) refuse('not_found', { account_id: id })
  return account
}

const parseEntries = (version: BioVersion) => JSON.parse(version.entries) as BioEntry[]
async function bioState(db: D1Database, id: string, now: number) {
  const { results: [latest, previous] } = await db.prepare(`SELECT revision, header, entries, medium, publish_at
    FROM stump_bio_versions WHERE account_id = ? AND superseded = 0 ORDER BY revision DESC LIMIT 2`).bind(id).all<BioVersion>()
  const scheduled = latest && latest.publish_at > now ? latest : null
  return { revision: latest?.revision ?? 0, live: (scheduled ? previous : latest) ?? null, scheduled }
}

export async function bioView(ctx: ActionContext, account: BioAccount) {
  const { revision, live, scheduled } = await bioState(ctx.db, account.id, ctx.now())
  const codes = [...new Set([live, scheduled].flatMap(version => version ? parseEntries(version).map(entry => entry.code) : []))]
  const totals = codes.length ? (await ctx.db.prepare(`SELECT code, clicks, preview_hits FROM stump_short_links
    WHERE code IN (${codes.map(() => '?').join(',')})`).bind(...codes).all<{ code: string; clicks: number; preview_hits: number }>()).results : []
  const counts = new Map(totals.map(({ code, ...count }) => [code, count]))
  const view = (version: BioVersion | null) => version && {
    header: version.header,
    publish_at: new Date(version.publish_at).toISOString(),
    entries: parseEntries(version).map(entry => ({ ...entry, ...(counts.get(entry.code) ?? { clicks: 0, preview_hits: 0 }) })),
  }
  return {
    account, revision, live: view(live), scheduled: view(scheduled),
    public_url: new URL(BIO_PATH + encodeURIComponent(account.id), ctx.env.AUTH_ORIGIN).href,
  }
}
export type BioView = Awaited<ReturnType<typeof bioView>>

export async function hasLiveBio(db: D1Database, id: string, now: number): Promise<boolean> {
  return !!(await liveVersion(db, id, now))
}
async function liveVersion(db: D1Database, id: string, now: number) {
  return db.prepare(`SELECT v.header, v.entries FROM stump_bio_versions v JOIN stump_accounts a ON a.id = v.account_id
    WHERE v.account_id = ? AND a.owner_kind = 'company' AND v.superseded = 0 AND v.publish_at <= ?
    ORDER BY v.revision DESC LIMIT 1`).bind(id, now).first<Pick<BioVersion, 'header' | 'entries'>>()
}
export async function publicBio(db: D1Database, id: string, now: number) {
  const version = await liveVersion(db, id, now)
  return version && { header: version.header, entries: JSON.parse(version.entries) as BioEntry[] }
}

export async function publishBio(ctx: ActionContext, account: BioAccount, input: {
  header: string; entries: BioEntryInput[]; page_revision: number; publish_at?: string
}) {
  const now = ctx.now()
  const at = input.publish_at === undefined ? now : Date.parse(input.publish_at)
  if (input.publish_at !== undefined) {
    const minute = input.publish_at.slice(0, 16)
    const wallTime = new Date(`${minute}Z`)
    if (!Number.isFinite(at) || !Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 16) !== minute) {
      refuse('invalid_arguments', { field: 'publish_at', reason: 'Enter a valid publication date and time.' })
    }
    if (at <= now) refuse('invalid_arguments', { field: 'publish_at', reason: 'Choose a future publication time.' })
  }
  const header = input.header.trim()
  if (!header) refuse('invalid_arguments', { field: 'header', reason: 'Enter a page header.' })

  const current = await bioState(ctx.db, account.id, now)
  if (current.revision !== input.page_revision) refuse('revision_conflict', { current_revision: current.revision })
  const rules = await readRules(ctx.db)
  const medium = rules?.mediums.published ?? 'social'
  const reusable = current.live?.medium === medium ? parseEntries(current.live) : []
  const used = new Set<string>()
  const newLinks: Array<{ code: string; destination: string }> = []
  const entries = input.entries.map(entry => {
    const label = entry.label.trim()
    if (!label) refuse('invalid_arguments', { field: 'entries', reason: 'Enter a label for each link and featured post.' })
    const url = webDestination(entry.url.trim(), ctx.env.AUTH_ORIGIN, 'entries')
    if (entry.kind === 'link' && !isOwnHost(url.hostname, rules?.own_domains ?? [])) {
      refuse('invalid_arguments', { field: 'entries', reason: 'Use a company domain listed in Link tags for regular links.' })
    }
    if (url.hostname === new URL(ctx.env.AUTH_ORIGIN).hostname && (url.pathname === '/bio' || url.pathname.startsWith(BIO_PATH))) {
      refuse('invalid_arguments', { field: 'entries', reason: 'Use a destination outside the link-in-bio pages.' })
    }
    for (const name of [...url.searchParams.keys()]) {
      if (['utm_source', 'utm_medium', 'utm_content'].includes(name.toLowerCase())) url.searchParams.delete(name)
    }
    const original = url.href
    const matching = reusable.filter(old => old.url === original && old.kind === entry.kind && !used.has(old.code))
    const old = entry.short_code ? matching.find(candidate => candidate.code === entry.short_code)
      : matching.find(candidate => candidate.label === label) ?? matching[0]
    const code = old?.code ?? newShortCode()
    used.add(code)
    if (!old) {
      url.searchParams.set('utm_source', tagValue(account.network))
      url.searchParams.set('utm_medium', medium)
      url.searchParams.set('utm_content', `bio-${code}`)
      newLinks.push({ code, destination: url.href })
    }
    return { kind: entry.kind, label, url: original, code }
  })

  const id = crypto.randomUUID(), revision = current.revision + 1
  // The version is inserted only at the expected revision. All other writes
  // depend on that insert and run in the same D1 transaction.
  const [saved] = await ctx.db.batch([
    ctx.db.prepare(`INSERT INTO stump_bio_versions (id, account_id, revision, header, entries, medium, publish_at)
      SELECT ?, id, ?, ?, ?, ?, ? ${companyAccounts} AND id = ?
      AND COALESCE((SELECT MAX(revision) FROM stump_bio_versions WHERE account_id = ?), 0) = ?`)
      .bind(id, revision, header, JSON.stringify(entries), medium, at, account.id, account.id, current.revision),
    ctx.db.prepare(`UPDATE stump_bio_versions SET superseded = 1
      WHERE account_id = ? AND id <> ? AND superseded = 0 AND publish_at > ?
        AND EXISTS (SELECT 1 FROM stump_bio_versions WHERE id = ?)`).bind(account.id, id, now, id),
    ...newLinks.flatMap(({ code, destination }) => shortLinkStatements(ctx, code, destination, now, id)),
  ])
  if (!saved?.meta.changes) {
    await companyBioAccount(ctx.db, account.id)
    refuse('revision_conflict', { current_revision: (await bioState(ctx.db, account.id, now)).revision })
  }
  ctx.emit('links.bio_published', `stump://links/bio/${account.id}`, { revision, publish_at: new Date(at).toISOString() })
  return bioView(ctx, account)
}
