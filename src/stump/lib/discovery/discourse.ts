// Signed-out Discourse JSON reads (STUMP-WATCH-017).
import { SourceError } from './errors.ts'
import { assertOk, readJson, send } from './http.ts'
import { compileTerms, remoteQueries, type TermLogic } from './terms.ts'
import { extractLinks, htmlToText, truncateGraphemes } from './text.ts'
import type { CommonOptions, Finding } from './types.ts'
import { isRedditUrl, parseHttpUrl } from './url.ts'

const DAY_MS = 86_400_000
const LATEST_TOPIC_LIMIT = 5
const RECENT_POST_LIMIT = 20

interface DiscourseOptions extends CommonOptions {
  url: string
  category?: string
  tag?: string
  terms: TermLogic
  since: number
}

interface Category {
  id: number
  slug: string
  name: string
  read_restricted?: boolean
  subcategory_list?: Category[]
}
interface Topic {
  id: number
  slug: string
  title: string
  category_id: number
  tags?: Array<string | { name: string }>
  reply_count?: number
  like_count?: number
  archetype?: string
}
interface Post {
  id: number
  topic_id?: number
  post_number: number
  username: string
  created_at: string
  blurb?: string
  cooked?: string
  hidden?: boolean
  deleted_at?: string | null
  like_count?: number
}
interface Results { findings: Finding[]; truncated: boolean }

export function discourseUrl(input: string): string {
  const url = parseHttpUrl(input)
  if (!url || url.username || url.password || url.search || url.hash || isRedditUrl(url.href)) {
    throw new SourceError('invalid_request', 'discourse', 'Enter the public Discourse forum’s base URL without credentials, query parameters or a fragment.')
  }
  url.search = ''
  url.hash = ''
  return url.href.replace(/\/+$/, '')
}

function signInRequired(message: string, status?: number): SourceError {
  return new SourceError('auth_required', 'discourse', message, { status })
}

async function forumJson<T>(options: DiscourseOptions, path: string, params?: URLSearchParams): Promise<T> {
  const endpoint = new URL(`${options.url}${path}`)
  if (params) endpoint.search = params.toString()
  const url = endpoint.href
  const response = await send('discourse', options, url, {
    headers: { accept: 'application/json' },
    redirect: 'manual',
  })
  const now = (options.now ?? Date.now)()
  const location = response.headers.get('location')
  const redirected = location && response.status >= 300 && response.status < 400 ? parseHttpUrl(location, url) : null
  if (response.status === 401 || response.status === 403 || (redirected && /\/(?:login|signin|session\/sso)(?:\/|$)/i.test(redirected.pathname))) {
    void response.body?.cancel().catch(() => {})
    throw signInRequired('Sign-in required to read this Discourse forum or category', response.status)
  }
  if (!response.ok) void response.body?.cancel().catch(() => {})
  assertOk('discourse', response, url, now)
  const data = await readJson('discourse', response, url)
  if (!data || typeof data !== 'object') throw new SourceError('bad_response', 'discourse', 'The Discourse forum did not return a JSON object')
  return data as T
}

function publicCategories(categories: Category[]): Category[] {
  return categories.flatMap(category => category.read_restricted ? [] : [category, ...publicCategories(category.subcategory_list ?? [])])
}

function matchesTopic(topic: Topic, category: Category | undefined, tag: string | undefined): boolean {
  return Number.isSafeInteger(topic.id) && topic.id > 0 && topic.archetype !== 'private_message'
    && (!category || topic.category_id === category.id)
    && (!tag || (topic.tags ?? []).some(value => (typeof value === 'string' ? value : value.name).toLowerCase() === tag))
}

function toFinding(options: DiscourseOptions, post: Post, topic: Topic, category: Category): Finding | null {
  if (!Number.isSafeInteger(post.id) || post.id <= 0 || !Number.isSafeInteger(post.post_number) || post.post_number <= 0
    || post.hidden || post.deleted_at || !post.username || typeof topic.title !== 'string') return null
  const published = Date.parse(post.created_at)
  if (!Number.isFinite(published) || published < options.since) return null
  const slug = encodeURIComponent(topic.slug || '-')
  const thread = `${options.url}/t/${slug}/${topic.id}`
  const first = post.post_number === 1
  const body = post.cooked ?? post.blurb ?? ''
  return {
    source: 'discourse', source_ref: options.url, source_id: `discourse:${options.url}:${post.id}`,
    kind: first ? 'topic' : 'post', url: first ? thread : `${thread}/${post.post_number}`, thread_url: thread,
    title: truncateGraphemes(htmlToText(topic.title), 500), text: truncateGraphemes(htmlToText(body), 8_000),
    author: htmlToText(post.username), published_at: new Date(published).toISOString(),
    points: post.like_count ?? null, links: extractLinks(body),
    counts: { likes: post.like_count ?? 0, replies: topic.reply_count ?? 0 },
    category: { id: category.id, name: htmlToText(category.name), slug: category.slug },
  }
}

export async function pollDiscourse(options: DiscourseOptions): Promise<Results> {
  const listing = await forumJson<{ category_list?: { categories: Category[] } }>(options, '/categories.json', new URLSearchParams({ include_subcategories: 'true' }))
  if (!Array.isArray(listing.category_list?.categories)) {
    throw new SourceError('bad_response', 'discourse', 'The Discourse forum did not return a category list')
  }
  const categories = publicCategories(listing.category_list.categories)
  const wanted = options.category
  let category: Category | undefined
  if (wanted) {
    const candidates = categories.filter(item => String(item.id) === wanted || item.slug.toLowerCase() === wanted)
    if (!candidates.length) throw signInRequired('This Discourse category is unavailable when signed out. Check its slug or ID. Private categories require sign-in')
    if (candidates.length > 1) throw new SourceError('invalid_request', 'discourse', 'More than one public Discourse category has this slug. Use its category ID')
    category = candidates[0]
  }
  const byId = new Map(categories.map(item => [item.id, item]))
  const findings: Finding[] = []
  function add(post: Post, topic: Topic) {
    const place = byId.get(topic.category_id)
    if (!place || !matchesTopic(topic, category, options.tag)) return
    const finding = toFinding(options, post, topic, place)
    if (finding) findings.push(finding)
  }

  const queries = remoteQueries(compileTerms(options.terms))
  let truncated = false
  if (queries.length) {
    // Pull one recent page for each positive query, then apply the watch's full term logic to each finding.
    const after = new Date(options.since - DAY_MS).toISOString().slice(0, 10)
    for (const query of queries) {
      const q = [query, category && `category:${category.id}`, options.tag && `tags:${options.tag}`, `after:${after}`, 'order:latest'].filter(Boolean).join(' ')
      const result = await forumJson<{ posts?: Post[]; topics?: Topic[]; grouped_search_result?: { more_posts?: boolean } }>(options, '/search.json', new URLSearchParams({ q }))
      if (!Array.isArray(result.posts) || !Array.isArray(result.topics)) {
        throw new SourceError('bad_response', 'discourse', 'Discourse search did not return posts and topics')
      }
      const topics = new Map(result.topics.map(topic => [topic.id, topic]))
      for (const post of result.posts) {
        const topic = topics.get(post.topic_id ?? 0)
        if (topic) add(post, topic)
      }
      truncated ||= result.grouped_search_result?.more_posts === true
    }
  } else {
    const path = category ? `/c/${encodeURIComponent(category.slug)}/${category.id}/l/latest.json`
      : options.tag ? `/tag/${encodeURIComponent(options.tag)}/l/latest.json` : '/latest.json'
    const latest = await forumJson<{ topic_list?: { topics: Topic[]; more_topics_url?: string } }>(options, path, options.tag && category ? new URLSearchParams({ tags: options.tag }) : undefined)
    if (!Array.isArray(latest.topic_list?.topics)) throw new SourceError('bad_response', 'discourse', 'Discourse did not return a latest topics list')
    const topics = latest.topic_list.topics.filter(topic => byId.has(topic.category_id) && matchesTopic(topic, category, options.tag))
    for (const topic of topics.slice(0, LATEST_TOPIC_LIMIT)) {
      const detail = await forumJson<Topic & { post_stream?: { posts: Post[]; stream?: number[] } }>(options, `/t/${topic.id}.json`)
      if (!Array.isArray(detail.post_stream?.posts)) throw new SourceError('bad_response', 'discourse', 'Discourse did not return this topic’s posts')
      const current = { ...topic, ...detail }
      if (current.id !== topic.id || !byId.has(current.category_id) || !matchesTopic(current, category, options.tag)) continue
      const firstBatch = detail.post_stream.posts
      for (const post of firstBatch) add(post, current)
      const loaded = new Set(firstBatch.map(post => post.id))
      const stream = detail.post_stream.stream ?? []
      const recent = stream.slice(-RECENT_POST_LIMIT).filter(id => Number.isSafeInteger(id) && !loaded.has(id))
      if (recent.length) {
        const params = new URLSearchParams(recent.map(id => ['post_ids[]', String(id)]))
        const result = await forumJson<{ post_stream?: { posts: Post[] } }>(options, `/t/${topic.id}/posts.json`, params)
        if (!Array.isArray(result.post_stream?.posts)) throw new SourceError('bad_response', 'discourse', 'Discourse did not return recent posts for this topic')
        const requested = new Set(recent)
        for (const post of result.post_stream.posts) if (requested.has(post.id)) add(post, current)
      }
      truncated ||= stream.length > loaded.size + recent.length
    }
    truncated ||= topics.length > LATEST_TOPIC_LIMIT || !!latest.topic_list.more_topics_url
  }
  return { findings, truncated }
}
