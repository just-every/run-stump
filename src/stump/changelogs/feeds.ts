import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { SourceError } from '../lib/discovery/errors.ts'
import { DEFAULT_MIN_INTERVAL_MS, assertFeedUrlAllowed, fetchFeed } from '../lib/discovery/feed-poll.ts'
import { sha256Hex } from '../lib/discovery/http.ts'
import { publicByName } from '../net/address.ts'
import { publicFetch } from '../net/fetch.ts'

interface Feed {
  id: string
  url: string
  etag: string | null
  last_modified: string | null
  content_hash: string | null
}

export interface FeedSummary { id: string; url: string; title: string | null; last_error: string | null }
/** A release as Compose lists it: its date, and the start of its notes to write from. */
export interface ReleaseSummary { id: string; title: string; url: string; version: number; feed_title: string; published_at: string | null; notes: string }
export interface Release extends Omit<ReleaseSummary, 'notes'> { text: string; sha256: string }

const NOTES_CHARS = 2000
const FEED_TYPE = /^application\/(?:rss|atom)\+xml$/i

/** Each Stump installation has one company's D1 database. */
export async function listFeeds(db: D1Database) {
  const { results } = await db.prepare('SELECT id,url,title,last_error FROM stump_changelog_feeds WHERE connected=1 ORDER BY url').all<FeedSummary>()
  return { items: results }
}

export async function listReleases(db: D1Database) {
  const { results } = await db.prepare(`SELECT r.id,r.title,r.url,r.version,r.published_at,substr(r.text,1,${NOTES_CHARS}) AS notes,COALESCE(f.title,f.url) AS feed_title
    FROM stump_changelog_releases r JOIN stump_changelog_feeds f ON f.id=r.feed_id
    WHERE f.connected=1 ORDER BY COALESCE(r.published_at,strftime('%Y-%m-%dT%H:%M:%fZ', r.updated_at/1000.0, 'unixepoch')) DESC,r.id LIMIT 200`).all<ReleaseSummary>()
  return { items: results }
}

export async function readRelease(db: D1Database, id: string) {
  const release = await db.prepare(`SELECT r.id,r.title,r.url,r.text,r.version,r.published_at,r.sha256,COALESCE(f.title,f.url) AS feed_title
    FROM stump_changelog_releases r JOIN stump_changelog_feeds f ON f.id=r.feed_id WHERE r.id=? AND f.connected=1`).bind(id).first<Release>()
  if (!release) refuse('not_found', { release_id: id })
  return release
}

export async function connectedFeed(db: D1Database, id: string) {
  const feed = await db.prepare('SELECT id,url,title,last_error FROM stump_changelog_feeds WHERE id=? AND connected=1').bind(id).first<FeedSummary>()
  if (!feed) refuse('not_found', { feed_id: id })
  return feed
}

export async function connectFeed(env: StumpEnv, raw: string, now: number) {
  let url: URL
  try { url = assertFeedUrlAllowed(raw.trim()) } catch (error) {
    refuse('invalid_arguments', { field: 'feed_url', reason: error instanceof SourceError ? error.message : 'Enter a public RSS or Atom feed URL.' })
  }
  if (!publicByName(url)) refuse('invalid_arguments', { field: 'feed_url', reason: 'Enter a public RSS or Atom feed URL.' })
  url = await feedOf(env, url)
  url.hash = ''
  const { id } = (await env.DB.prepare(`INSERT INTO stump_changelog_feeds(id,url) VALUES(?,?)
    ON CONFLICT(url) DO UPDATE SET connected=1 RETURNING id`).bind(crypto.randomUUID(), url.href).first<{ id: string }>())!
  await pollChangelog(env, id, now, true)
  return connectedFeed(env.DB, id)
}

/**
 * A changelog web page given as the feed: the RSS or Atom feed the page itself links to, or a refusal in plain words before
 * anything is saved. Anything that is not a web page, or cannot be read now, goes on to the feed check as it is.
 */
async function feedOf(env: StumpEnv, url: URL): Promise<URL> {
  let response: Response
  try { response = await publicFetch(env)(url.href, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/html;q=0.5' }, signal: AbortSignal.timeout(15_000) }) } catch { return url }
  if (!response.ok || !/html/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); return url }
  const page = (await response.text()).slice(0, 1_000_000)
  // Past the last `>` no tag can end, so nothing there is searched for one.
  for (const tag of page.slice(0, page.lastIndexOf('>') + 1).match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find(value => value !== undefined)
    const href = attr('href')
    if (!href || !/(^|\s)alternate(\s|$)/i.test(attr('rel') ?? '') || !FEED_TYPE.test(attr('type') ?? '')) continue
    try {
      const feed = assertFeedUrlAllowed(new URL(href.replace(/&amp;/g, '&'), response.url || url.href).href)
      if (publicByName(feed)) return feed
    } catch { /* a link Stump may not read is passed over */ }
  }
  return refuse('invalid_arguments', { field: 'feed_url', reason: 'That address is a web page, not an RSS or Atom feed, and the page links to no feed. Enter the feed\'s own address; a GitHub repository\'s releases are at github.com/OWNER/REPO/releases.atom.' })
}

export async function disconnectFeed(db: D1Database, id: string) {
  const result = await db.prepare('UPDATE stump_changelog_feeds SET connected=0,lease_until=0,lease_token=NULL WHERE id=? AND connected=1').bind(id).run()
  if (!result.meta.changes) refuse('not_found', { feed_id: id })
  return { id }
}

export async function pollChangelog(env: StumpEnv, id: string, now: number, manual = false) {
  const db = env.DB, lease = crypto.randomUUID()
  const feed = await db.prepare(`UPDATE stump_changelog_feeds SET lease_until=?,lease_token=?
    WHERE id=? AND connected=1 AND lease_until<=? AND retry_at<=? AND (? OR next_poll_at<=?)
    RETURNING id,url,etag,last_modified,content_hash`).bind(now + 120_000, lease, id, now, now, Number(manual), now).first<Feed>()
  if (!feed) return { polled: false, changed: 0 }

  const send = publicFetch(env)
  let fetched
  try {
    fetched = await fetchFeed({ ...feed, now: () => now, fetch: (input, init) => send(input, { ...init, signal: AbortSignal.timeout(15_000) }) })
  } catch (error) {
    // A rate limit is the host asking Stump to wait, not a broken feed: say so, and that it reads again by itself (Settings › Connections shows this line).
    const detail = error instanceof SourceError && error.kind === 'rate_limited' ? `${new URL(feed.url).hostname} asked Stump to read this feed less often. Stump reads it again by itself; the releases already read stay in Compose.`
      : error instanceof SourceError ? error.message : 'The changelog feed could not be read.'
    const retry = error instanceof SourceError ? error.retry_at ?? 0 : 0
    await db.prepare(`UPDATE stump_changelog_feeds SET last_error=?,next_poll_at=?,retry_at=?,lease_until=0,lease_token=NULL
      WHERE id=? AND lease_token=?`).bind(detail, Math.max(now + DEFAULT_MIN_INTERVAL_MS, retry), retry, id, lease).run()
    return { polled: true, changed: 0 }
  }

  const statements: D1PreparedStatement[] = []
  if (fetched.status === 'ok') {
    // A repeated GUID in one response represents a single entry. Keep the first one.
    const unique = new Map<string, (typeof fetched.feed.items)[number]>()
    for (const entry of fetched.feed.items) {
      if (!unique.has(entry.guid) && entry.url.length <= 2048 && publicByName(new URL(entry.url))) unique.set(entry.guid, entry)
    }
    const entries = await Promise.all([...unique.values()].sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? '')).slice(0, 200).map(async entry => ({
      id: crypto.randomUUID(), guid: await sha256Hex(entry.guid), title: entry.title.slice(0, 300), url: entry.url, text: entry.text.slice(0, 12_000),
      published_at: entry.published_at, sha256: await sha256Hex(JSON.stringify([entry.title, entry.text, entry.url])),
    })))
    // Batch entries and validators in one transaction. A poll whose lease was lost writes neither.
    for (let start = 0; start < entries.length; start += 10) {
      statements.push(db.prepare(`INSERT INTO stump_changelog_releases(id,feed_id,guid,title,url,text,published_at,sha256,updated_at)
        SELECT value->>'$.id',?,value->>'$.guid',value->>'$.title',value->>'$.url',value->>'$.text',value->>'$.published_at',value->>'$.sha256',?
        FROM json_each(?) WHERE EXISTS (SELECT 1 FROM stump_changelog_feeds WHERE id=? AND lease_token=?)
        ON CONFLICT(feed_id,guid) DO UPDATE SET title=excluded.title,url=excluded.url,text=excluded.text,published_at=excluded.published_at,
          version=version+1,sha256=excluded.sha256,updated_at=excluded.updated_at
        WHERE sha256<>excluded.sha256`)
        .bind(id, now, JSON.stringify(entries.slice(start, start + 10)), id, lease))
    }
  }
  statements.push(db.prepare(`UPDATE stump_changelog_feeds SET title=COALESCE(?,title),etag=?,last_modified=?,content_hash=?,
    next_poll_at=?,retry_at=0,last_error=NULL,lease_until=0,lease_token=NULL WHERE id=? AND lease_token=?`)
    .bind(fetched.status === 'ok' ? fetched.feed.title.slice(0, 300) || null : null, fetched.etag, fetched.last_modified, fetched.content_hash, fetched.next_poll_at, id, lease))
  const results = await db.batch(statements)
  return { polled: true, changed: results.slice(0, -1).reduce((count, result) => count + result.meta.changes, 0) }
}

export async function pollDueChangelogs(env: StumpEnv, now: number) {
  const due = await env.DB.prepare(`SELECT id FROM stump_changelog_feeds WHERE connected=1 AND next_poll_at<=? AND lease_until<=?
    ORDER BY next_poll_at,id LIMIT 3`).bind(now, now).all<{ id: string }>()
  for (const { id } of due.results) {
    try { await pollChangelog(env, id, now) }
    catch { console.error(`Changelog feed ${id} could not be updated.`) }
  }
}
