import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import type { StumpEnv } from '../env.ts'
import { stripControls } from '../lib/discovery/text.ts'
import { parseAt } from '../publish/time.ts'

export const REVIEW_PATH = '/review/'

// Anyone who holds a link can write to its history. These are far past what reviewers do, and keep the draft readable when someone floods it.
const COMMENTS_PER_LINK = 200
const OPENINGS_PER_DAY = 1_000
const OPENINGS_SHOWN = 500

interface ReviewLinkRow {
  id: string
  item_id: string
  revision: number
  network: string | null
  allow_comments: number
  created_at: number
  expires_at: number
  revoked_at: number | null
}

interface ReviewEventRow {
  id: string
  link_id: string
  revision: number
  kind: 'preview_opened' | 'outside_comment'
  at: number
  reviewer_name: string | null
  comment: string | null
}

const iso = (at: number) => new Date(at).toISOString()
const linkView = (link: ReviewLinkRow, now: number) => ({
  id: link.id, revision: link.revision, allow_comments: link.allow_comments === 1,
  created_at: iso(link.created_at), expires_at: iso(link.expires_at),
  status: link.revoked_at !== null ? 'revoked' : link.expires_at <= now ? 'expired' : 'active',
})

const utf8 = new TextEncoder()
const signingKey = (env: StumpEnv) => crypto.subtle.importKey(
  'raw', utf8.encode(env.INSTALLATION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
)
// The ID names an immutable revision, expiry and permission. Only revocation can change the row.
const signedMessage = (env: StumpEnv, id: string) =>
  utf8.encode(`stump/draft-review/v1\n${new URL(env.AUTH_ORIGIN).origin}\n${id}`)
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')

export async function verifiedReviewId(env: StumpEnv, path: string): Promise<string | null> {
  const match = /^\/review\/([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(path)
  if (!match || !env.INSTALLATION_KEY) return null
  const id = match[1]!
  const signature = Uint8Array.from(match[2]!.match(/../g)!, pair => Number.parseInt(pair, 16))
  return await crypto.subtle.verify('HMAC', await signingKey(env), signature, signedMessage(env, id)) ? id : null
}

export async function createReviewLink(ctx: ActionContext, itemId: string, revision: number, expiry: string, comments: boolean) {
  const now = ctx.now()
  const expiresAt = /(?:Z|[+-]\d\d:\d\d)$/.test(expiry) ? parseAt(expiry, 'UTC') : null
  if (expiresAt === null || expiresAt <= now) refuse('invalid_arguments', { field: 'expires_at', reason: 'Choose a future expiry time.' })
  const id = crypto.randomUUID()
  const signature = hex(await crypto.subtle.sign('HMAC', await signingKey(ctx.env), signedMessage(ctx.env, id)))
  const link = await ctx.db.prepare(`INSERT INTO stump_draft_review_links(id,item_id,revision,network,allow_comments,created_at,expires_at)
    SELECT ?,i.id,i.revision,i.network,?,?,? FROM stump_items i
    JOIN stump_item_revisions r ON r.item_id=i.id AND r.revision=i.revision
    WHERE i.id=? AND i.revision=? RETURNING *`)
    .bind(id, comments ? 1 : 0, now, expiresAt, itemId, revision).first<ReviewLinkRow>()
  if (!link) {
    const current = await ctx.db.prepare('SELECT revision FROM stump_items WHERE id=?').bind(itemId).first<{ revision: number }>()
    refuse('revision_conflict', { current_revision: current?.revision ?? null })
  }
  return { ...linkView(link, now), url: new URL(`${REVIEW_PATH}${id}.${signature}`, ctx.env.AUTH_ORIGIN).href }
}

export async function revokeReviewLink(ctx: ActionContext, itemId: string, linkId: string) {
  const now = ctx.now()
  const link = await ctx.db.prepare(`UPDATE stump_draft_review_links SET revoked_at=COALESCE(revoked_at,?)
    WHERE item_id=? AND id=? RETURNING *`).bind(now, itemId, linkId).first<ReviewLinkRow>()
  if (!link) refuse('not_found')
  return linkView(link, now)
}

export function reviewEvents(db: D1Database, itemId: string) {
  return db.prepare(`SELECT e.*,l.revision FROM stump_draft_review_events e
    JOIN stump_draft_review_links l ON l.id=e.link_id WHERE l.item_id=?1 AND (e.kind='outside_comment' OR e.rowid IN (
      SELECT o.rowid FROM stump_draft_review_events o JOIN stump_draft_review_links ol ON ol.id=o.link_id
      WHERE ol.item_id=?1 AND o.kind='preview_opened' ORDER BY o.at DESC,o.rowid DESC LIMIT ${OPENINGS_SHOWN}))
    ORDER BY e.at,e.rowid`).bind(itemId)
}

export function reviewEventViews(rows: ReviewEventRow[]) {
  return rows.map(event => ({
    id: event.id, link_id: event.link_id, revision: event.revision, reason: event.kind, at: iso(event.at),
    outside: true, reviewer_name: event.reviewer_name, comment: event.comment,
  }))
}

export async function listReviewLinks(ctx: ActionContext, itemId: string) {
  const [links, events, opened] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM stump_draft_review_links WHERE item_id=? ORDER BY created_at DESC,id').bind(itemId),
    reviewEvents(ctx.db, itemId),
    ctx.db.prepare(`SELECT COUNT(*) AS openings FROM stump_draft_review_events e JOIN stump_draft_review_links l ON l.id=e.link_id WHERE l.item_id=? AND e.kind='preview_opened'`).bind(itemId),
  ])
  const now = ctx.now(), history = reviewEventViews(events!.results as ReviewEventRow[])
  return { links: (links!.results as ReviewLinkRow[]).map(link => linkView(link, now)), history,
    openings: (opened!.results[0] as { openings: number }).openings, openings_shown: history.filter(event => event.reason === 'preview_opened').length }
}

const activeLink = 'l.id=? AND l.revoked_at IS NULL AND l.expires_at>?'
const activeRevision = `FROM stump_draft_review_links l JOIN stump_item_revisions r ON r.item_id=l.item_id AND r.revision=l.revision WHERE ${activeLink}`

type SharedRevision = Pick<ReviewLinkRow, 'revision' | 'network' | 'allow_comments'> & { text: string | null; parts: string | null }

export async function openReview(db: D1Database, id: string, logOpen: boolean) {
  const now = Date.now()
  const read = db.prepare(`SELECT l.revision,l.network,l.allow_comments,r.text,r.parts ${activeRevision}`).bind(id, now)
  if (!logOpen) return read.first<SharedRevision>()
  const [revision] = await db.batch<SharedRevision>([
    read,
    db.prepare(`INSERT INTO stump_draft_review_events(id,link_id,kind,at)
      SELECT ?,l.id,'preview_opened',? ${activeRevision}
        AND (SELECT COUNT(*) FROM stump_draft_review_events e WHERE e.link_id=l.id AND e.kind='preview_opened' AND e.at>?)<${OPENINGS_PER_DAY}`)
      .bind(crypto.randomUUID(), now, id, now, now - 86_400_000),
  ])
  return revision!.results[0] ?? null
}

export async function reviewPermission(db: D1Database, id: string) {
  const row = await db.prepare(`SELECT l.allow_comments FROM stump_draft_review_links l WHERE ${activeLink}`).bind(id, Date.now()).first<{ allow_comments: number }>()
  return row ? row.allow_comments === 1 : null
}

export async function recordReviewComment(db: D1Database, id: string, name: string, comment: string) {
  const now = Date.now()
  const saved = await db.prepare(`INSERT INTO stump_draft_review_events(id,link_id,kind,at,reviewer_name,comment)
    SELECT ?,l.id,'outside_comment',?,?,? FROM stump_draft_review_links l WHERE ${activeLink} AND l.allow_comments=1
      AND (SELECT COUNT(*) FROM stump_draft_review_events e WHERE e.link_id=l.id AND e.kind='outside_comment')<${COMMENTS_PER_LINK}`)
    .bind(crypto.randomUUID(), now, stripControls(name), stripControls(comment), id, now).run()
  return saved.meta.changes === 1
}
