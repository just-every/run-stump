// Checking a posted hand-off link (STUMP-HANDOFF-002, D-5): it must be on the
// venue, and where docs/networks.md lists a check for the network, the network's
// own public API confirms the post, its author and its text. Reddit, LinkedIn,
// members-only and other pages are confirmed by the person, with no request.
import { refuse } from '../actions/refusals.ts'
import type { StumpEnv } from '../env.ts'
import { redditPost } from '../lib/discovery/url.ts'
import { hnItemId } from '../lib/discovery/hn.ts'
import { extractLinks } from '../lib/discovery/text.ts'
import { resolveHandle } from '../lib/bluesky/index.ts'
import { htmlToText, statusIdIn } from '../lib/mastodon/index.ts'
import { NotPublicError, publicFetch, stumpFetch } from '../net/fetch.ts'
import type { VenueRow } from '../venues/model.ts'
import { localHost } from '../venues/network.ts'

const ALIASES: Record<string, string> = { 'old.reddit.com': 'reddit.com', 'new.reddit.com': 'reddit.com', 'np.reddit.com': 'reddit.com', 'twitter.com': 'x.com', 'mobile.twitter.com': 'x.com', 'mobile.x.com': 'x.com',
  'discordapp.com': 'discord.com', 'ptb.discord.com': 'discord.com', 'canary.discord.com': 'discord.com' }
const hostOf = (url: URL) => { const host = url.hostname.toLowerCase().replace(/^www\./, ''); return Object.hasOwn(ALIASES, host) ? ALIASES[host]! : host }

export function parseLink(value: string): URL {
  let url: URL
  try { url = new URL(value.trim()) } catch { return refuse('invalid_arguments', { field: 'url', reason: 'Paste the full address of the post.' }) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) refuse('invalid_arguments', { field: 'url', reason: 'Paste the full address of the post.' })
  return url
}

/**
 * A Discord server's id, from the venue's recorded Server (the id, or a
 * discord.com/channels/<server> address) or from its own address when that is a
 * discord.com/channels/<server> link. An invite link (discord.gg/<code>) names no server.
 */
export function discordServer(venue: Pick<VenueRow, 'url' | 'details'>): string | null {
  const fromUrl = (value: string) => { try { const url = new URL(value); return hostOf(url) === 'discord.com' ? /^\/channels\/(\d{5,25})(?:\/|$)/.exec(url.pathname)?.[1] ?? null : null } catch { return null } }
  let recorded: unknown = null
  try { recorded = (JSON.parse(venue.details || '{}') as { server?: unknown }).server } catch { recorded = null }
  if (typeof recorded === 'string') {
    const text = recorded.trim()
    if (/^\d{5,25}$/.test(text)) return text
    const server = fromUrl(text)
    if (server) return server
  }
  return venue.url ? fromUrl(venue.url) : null
}

/** The link's place, compared the way a person would: the same site, for a subreddit the same subreddit, and for a Discord server the same server. */
export function onVenue(venue: Pick<VenueRow, 'url' | 'kind' | 'details'>, link: URL): boolean {
  if (!venue.url) return false
  const home = new URL(venue.url)
  if (venue.kind === 'discord' || hostOf(home) === 'discord.gg' || hostOf(home) === 'discord.com') {
    // A message link is discord.com/channels/<server>/<channel>/<message>; the venue is usually recorded by its invite link.
    const server = discordServer(venue), linked = hostOf(link) === 'discord.com' ? /^\/channels\/(\d{5,25})\//.exec(link.pathname)?.[1] ?? null : null
    return !!server && server === linked
  }
  // A Facebook, Instagram or Google address has several hosts, the ones their Share buttons give among them.
  const local = localHost(hostOf(home))
  if (local ? local !== localHost(hostOf(link)) : hostOf(home) !== hostOf(link) || home.port !== link.port) return false
  const subreddit = /^\/r\/([A-Za-z0-9_]+)(?:\/|$)/.exec(home.pathname)?.[1]?.toLowerCase()
  return !subreddit || /^\/r\/([A-Za-z0-9_]+)(?:\/|$)/.exec(link.pathname)?.[1]?.toLowerCase() === subreddit
}

/** Why a link is not on the venue, in words: for a Discord server recorded only by its invite, how to record the server. */
export function notOnVenueReason(venue: Pick<VenueRow, 'url' | 'kind' | 'details' | 'name'>, link: URL): string {
  if ((venue.kind === 'discord' || /discord\.(gg|com)$/.test(venue.url ? new URL(venue.url).hostname : '')) && !discordServer(venue)) {
    return `${venue.name} is recorded by its invite link, which names no server. Edit the venue and set Server to the server's id (the first number in a discord.com/channels/<server>/… link), then record the link again.`
  }
  if (venue.kind === 'discord') return `That link is not a message in ${venue.name}'s server. Copy the message link (discord.com/channels/…) from that server.`
  return `That link is not on ${venue.name}.`
}

const discordChannel = (url: URL) => hostOf(url) === 'discord.com' ? /^\/channels\/(\d{5,25})\/(\d{5,25})/.exec(url.pathname)?.[2] : undefined
const slackChannel = (url: URL) => /^\/archives\/([A-Z0-9]+)(?:\/|$)/i.exec(url.pathname)?.[1]
const xStatus = (url: URL) => hostOf(url) === 'x.com' && !url.port ? /^\/(i\/web|[\w]+)\/status(?:es)?\/(\d+)\/?$/.exec(url.pathname) : null
const mastodonStatus = (url: URL) => statusIdIn(url) ? /^\/(?:@([^/]+)\/(?:statuses\/)?|users\/([^/]+)\/statuses\/)([^/]+)\/?$/.exec(url.pathname) : null
function blueskyPost(url: URL): { actor: string; rkey: string } | null {
  const [, actor, rkey] = /^\/profile\/([\w.:%-]+)\/post\/([\w.~-]+)\/?$/.exec(url.pathname) ?? []
  if (!actor || !rkey) return null
  try { return { actor: decodeURIComponent(actor), rkey } } catch { return null }
}

/** Compare the destination identifiers the permalink carries, without fetching the venue or its thread. */
export function onDestination(venue: VenueRow, link: URL, thread: URL | null): boolean {
  if (!onVenue(venue, link) || (thread && !onVenue(venue, thread))) return false
  const home = new URL(venue.url!)
  const { network } = methodFor(venue, link)
  if (network === 'reddit') {
    const expected = redditPost(thread ?? home), posted = redditPost(link)
    if (!expected) return !thread && !!posted
    return !!posted?.comment && posted.subreddit === expected.subreddit && posted.submission === expected.submission
      && posted.comment !== expected.comment
  }
  if (network === 'discord') {
    const expected = discordChannel(thread ?? home)
    const message = /^\/channels\/\d{5,25}\/\d{5,25}\/\d{5,25}\/?$/.test(link.pathname)
    return message && (!expected || discordChannel(link) === expected)
  }
  if (network === 'slack') {
    const expected = slackChannel(thread ?? home)
    return /^\/archives\/[A-Z0-9]+\/p\d+\/?$/i.test(link.pathname) && (!expected || slackChannel(link) === expected)
  }
  return true
}

/** The same permalink after dropping known tracking parameters. Generic paths and other query values keep their case. */
export function sameLink(a: string, b: string): boolean {
  const key = (value: string) => {
    const url = new URL(value), host = hostOf(url)
    if (host === 'news.ycombinator.com') return hnItemId(url) ? `hn:${hnItemId(url)}` : url.href
    const status = xStatus(url)
    if (status) return `x:${status[2]}`
    if (host === 'reddit.com' || host.endsWith('.reddit.com')) {
      const post = redditPost(url)
      if (post) return `reddit:${post.subreddit}:${post.submission}:${post.comment ?? ''}`
    }
    for (const name of [...url.searchParams.keys()]) {
      if (/^utm_|^(fbclid|gclid|ref_src)$/i.test(name)) url.searchParams.delete(name)
    }
    url.searchParams.sort()
    return `${host}:${url.port}${url.pathname.replace(/\/+$/, '')}?${url.searchParams}${url.hash}`
  }
  try { return key(a) === key(b) } catch { return false }
}

export type Method = 'bluesky' | 'mastodon' | 'x' | 'hn' | 'person'
export interface Checked {
  network: string; method: Method; confirmation: 'network' | 'person'; network_id: string | null; author: string | null; text: string | null; posted_at: number | null
  reply_to?: string | null
  hn_story?: { title: string; body: string; links: string[] }
  /** Bluesky: the post's author handle as the AppView shows it, and the handles this check resolved to DIDs. */
  author_handle?: string | null; resolved?: Map<string, string | null>
}

/** How docs/networks.md checks a link at this venue: by its host, or by the venue's own platform for a Mastodon instance. */
export function methodFor(venue: Pick<VenueRow, 'platform' | 'kind'>, link: URL): { method: Method; network: string } {
  const host = hostOf(link), platform = (venue.platform ?? '').toLowerCase()
  if (host === 'reddit.com' || host.endsWith('.reddit.com')) return { method: 'person', network: 'reddit' }
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return { method: 'person', network: 'linkedin' }
  if (venue.kind === 'slack' || host === 'slack.com' || host.endsWith('.slack.com')) return { method: 'person', network: 'slack' }
  if (venue.kind === 'discord' || host === 'discord.com') return { method: 'person', network: 'discord' }
  if (host === 'bsky.app') return { method: 'bluesky', network: 'bluesky' }
  if (host === 'x.com') return { method: 'x', network: 'x' }
  if (host === 'news.ycombinator.com') return { method: 'hn', network: 'hn' }
  if (platform === 'mastodon') return { method: 'mastodon', network: 'mastodon' }
  return { method: 'person', network: localHost(host) ?? (platform || host) }
}

/** The method a venue's links are checked with, from its record alone: what the call is classified by (D-7). */
const bare = (handle: string) => handle.trim().replace(/^@/, '').toLowerCase()

/** Whether the post's author is the person's recorded handle at the venue (STUMP-HANDOFF-002.3). */
function sameAuthor(method: Method, recorded: string, author: string, host: string): boolean {
  if (method === 'hn') return recorded.trim().replace(/^@/, '') === author
  const mine = bare(recorded), theirs = bare(author)
  if (method !== 'mastodon') return mine === theirs
  // Mastodon: a local account's acct has no instance; the recorded handle may carry one.
  const full = (acct: string) => acct.includes('@') ? acct : `${acct}@${host}`
  return full(mine) === full(theirs)
}

const APPVIEW = 'https://public.api.bsky.app'

/** A Bluesky handle's DID through the AppView's com.atproto.identity.resolveHandle; a DID stands for itself. Null when no account has that handle. */
async function blueskyDid(env: StumpEnv, actor: string, resolved: Map<string, string | null>): Promise<string | null> {
  const handle = actor.trim().replace(/^@/, '')
  if (/^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/.test(handle)) return handle
  if (!/^[a-z0-9.-]+$/i.test(handle)) return null
  const key = handle.toLowerCase()
  if (resolved.has(key)) return resolved.get(key)!
  const fetchPublic = stumpFetch(env, fetch, { maxBytes: LINK_ANSWER_BYTES })
  const answer = await resolveHandle({ fetch: (input, init) => fetchPublic(input, { ...init, redirect: 'manual' }), timeoutMs: 15_000 }, APPVIEW, key)
  if (!answer.ok) return refuse('link_check_failed', { network: 'bluesky', status: answer.error.status ?? null, reason: `Bluesky could not resolve ${key} when the link was checked. Try again.` })
  resolved.set(key, answer.value)
  return answer.value
}

/**
 * Whether the checked post is by the person's recorded handle at the venue
 * (STUMP-HANDOFF-002.3): on Bluesky, the post's author DID against the DID the
 * recorded handle resolves to; elsewhere, the handle the network shows.
 */
export async function authorMatches(env: StumpEnv, checked: Checked, recorded: string, host: string): Promise<boolean> {
  if (!checked.author) return false
  if (checked.method !== 'bluesky') return sameAuthor(checked.method, recorded, checked.author, host)
  return (await blueskyDid(env, recorded, checked.resolved ?? new Map())) === checked.author
}

/** A post's record is a few kilobytes; a link check reads at most this much of an answer. */
const LINK_ANSWER_BYTES = 1024 * 1024

async function read(env: StumpEnv, url: string, network: string): Promise<Record<string, unknown> | null> {
  let response: Response
  try { response = await publicFetch(env, fetch, { maxBytes: LINK_ANSWER_BYTES })(url, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }) }
  catch (error) {
    if (error instanceof NotPublicError) return refuse('link_check_failed', { network, reason: 'Stump checks links on public sites only.' })
    return refuse('link_check_failed', { network, reason: `${network} could not be reached to check the link. Try again.` })
  }
  if (response.status === 404) { await response.body?.cancel(); return null }
  let body: Record<string, unknown> | null = null, unread = false
  try { body = await response.json() as Record<string, unknown> | null } catch { unread = true }
  if (unread && response.ok) return refuse('link_check_failed', { network, status: response.status, reason: `${network}'s answer could not be read when the link was checked.` })
  // Bluesky answers 400 NotFound for a post that does not exist.
  if (response.status === 400 && body && /notfound/i.test(String(body.error ?? ''))) return null
  if (!response.ok || !body) return refuse('link_check_failed', { network, status: response.status, reason: `${network} answered ${response.status} when the link was checked.` })
  return body
}

const notFound = (network: string, url: string): never => refuse('post_not_found', { network, url, reason: `${network} has no post at that link.` })

/** Check the parent where the official response includes the post's reply reference. */
export async function replyMatches(env: StumpEnv, checked: Checked, thread: URL): Promise<boolean> {
  if (checked.method === 'hn') {
    const id = hnItemId(thread)
    return !id || id === checked.reply_to
  }
  if (checked.method === 'mastodon') {
    const id = mastodonStatus(thread)?.[3]
    return !id || id === checked.reply_to
  }
  if (checked.method === 'bluesky') {
    const post = blueskyPost(thread)
    if (!post) return true
    if (!checked.reply_to) return false
    const did = await blueskyDid(env, post.actor, checked.resolved ?? new Map())
    return !!did && checked.reply_to === `at://${did}/app.bsky.feed.post/${post.rkey}`
  }
  return true
}

const timestamp = (value: unknown) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : null
}

const parsedUrl = (value: unknown) => typeof value === 'string' ? URL.parse(value) : null

/** Reads the post back from its network where one is listed; anything else is confirmed by the person, with no request to its pages. */
export async function checkLink(env: StumpEnv, venue: VenueRow, link: URL): Promise<Checked> {
  const { method, network } = methodFor(venue, link), url = link.href
  const person: Checked = { network, method, confirmation: 'person', network_id: null, author: null, text: null, posted_at: null }
  if (method === 'person') return person
  if (method === 'bluesky') {
    // docs/networks.md: the post record and its author DID, from the public AppView. The link names a handle (or a DID); the record lives under the DID.
    const address = blueskyPost(link)
    if (!address || link.port) return notFound(network, url)
    const resolved = new Map<string, string | null>(), did = await blueskyDid(env, address.actor, resolved)
    if (!did) return notFound(network, url)
    const uri = `at://${did}/app.bsky.feed.post/${address.rkey}`
    const body = await read(env, `${APPVIEW}/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0&parentHeight=0`, network)
    const post = (body?.thread as { post?: { uri?: unknown; author?: { did?: unknown; handle?: string }; record?: {
      text?: unknown; createdAt?: unknown; reply?: { parent?: { uri?: string } }
    } } } | undefined)?.post
    if (post?.uri !== uri || post.author?.did !== did) return notFound(network, url)
    return { ...person, confirmation: 'network', network_id: uri, author: did, author_handle: post.author.handle ?? null, resolved,
      text: typeof post.record?.text === 'string' ? post.record.text : null, posted_at: timestamp(post.record?.createdAt), reply_to: post.record?.reply?.parent?.uri ?? null }
  }
  if (method === 'mastodon') {
    const [, atUser, webUser, id] = mastodonStatus(link) ?? []
    if (!id) return notFound(network, url)
    const body = await read(env, `${link.origin}/api/v1/statuses/${id}`, network)
    if (body?.id !== id || body.reblog || body.visibility === 'private' || body.visibility === 'direct') return notFound(network, url)
    const account = body.account as { acct?: unknown } | undefined
    const author = typeof account?.acct === 'string' ? account.acct : null
    const permalink = parsedUrl(body.url)
    if (author && !sameAuthor(method, atUser ?? webUser!, author, link.hostname) && (!permalink || !sameLink(permalink.href, url))) return notFound(network, url)
    return { ...person, confirmation: 'network', network_id: id, author, text: typeof body.content === 'string' ? htmlToText(body.content) : null,
      posted_at: timestamp(body.created_at), reply_to: typeof body.in_reply_to_id === 'string' ? body.in_reply_to_id : null }
  }
  if (method === 'x') {
    const status = xStatus(link), id = status?.[2]
    if (!id) return notFound(network, url)
    const body = await read(env, `https://publish.twitter.com/oembed?url=${encodeURIComponent(url)}&omit_script=true&dnt=true`, network)
    const authorUrl = parsedUrl(body?.author_url), author = authorUrl && hostOf(authorUrl) === 'x.com' && !authorUrl.port
      ? /^\/([\w]+)\/?$/.exec(authorUrl.pathname)?.[1] : undefined
    const html = typeof body?.html === 'string' ? body.html : ''
    const paragraph = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1]
    // The timestamp link after the quoted post names the id the embed actually describes.
    const credit = paragraph === undefined ? '' : html.slice(html.toLowerCase().indexOf('</p>') + 4)
    const permalink = parsedUrl(body?.url) ?? parsedUrl(extractLinks(credit).at(-1))
    const embedded = permalink && xStatus(permalink)
    if (!author || !embedded || embedded[2] !== id || (status[1] !== 'i/web' && bare(status[1]!) !== bare(author))
      || (embedded[1] !== 'i/web' && bare(embedded[1]!) !== bare(author))) return notFound(network, url)
    return { ...person, confirmation: 'network', network_id: id, author, text: paragraph === undefined ? null : htmlToText(paragraph) }
  }
  const id = hnItemId(link)
  if (!id) return notFound(network, url)
  const body = await read(env, `https://hn.algolia.com/api/v1/items/${id}`, network)
  if (!body || String(body.id) !== id || body.deleted === true || body.dead === true) return notFound(network, url)
  const html = typeof body.text === 'string' ? body.text : ''
  const text = htmlToText(html)
  const title = typeof body.title === 'string' ? body.title : null
  return { ...person, confirmation: 'network', network_id: String(body.id), author: typeof body.author === 'string' ? body.author : null,
    ...(body.type === 'story' && title ? { hn_story: { title, body: text, links: typeof body.url === 'string' && body.url ? [body.url] : extractLinks(html) } } : {}),
    text: html ? text : title, reply_to: typeof body.parent_id === 'number' ? String(body.parent_id) : null,
    posted_at: typeof body.created_at_i === 'number' ? body.created_at_i * 1000 : null }
}
