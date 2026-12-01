// Stack Exchange API v2.3. Search excerpts locate matching posts, while recent
// activity also covers tag-only watches and answers the search index missed.
import { SourceError } from './errors.ts'
import { assertOk, rateLimitRetryAt, readJson, send } from './http.ts'
import { compileTerms, remoteQueries, type TermLogic } from './terms.ts'
import { htmlToText } from './text.ts'
import type { CommonOptions, Finding } from './types.ts'
import { parseHttpUrl } from './url.ts'

const source = 'stackexchange'
const PAGE_SIZE = 25
const QUERY_LIMIT = 2
const DAY_MS = 86_400_000

interface Options extends CommonOptions {
  site: string
  tags: string[]
  terms: TermLogic
  since: number
  key?: string
  queryOffset: number
}
interface Question { id: number; origin: string; title: string; tags: string[]; hasAnswers: boolean }
type RecordValue = Record<string, unknown>

const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' ? value as RecordValue : {}
const idOf = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
const plain = (value: unknown) => typeof value === 'string' ? htmlToText(value) : ''

function finding(post: RecordValue, id: number, question: Question, kind: 'question' | 'answer'): Finding | null {
  const date = idOf(post.creation_date)
  if (!date || date > 8_640_000_000_000) return null
  const owner = record(post.owner)
  const authorId = idOf(owner.user_id)
  const host = new URL(question.origin).hostname
  const questionUrl = `${question.origin}/q/${question.id}`
  return {
    source, source_id: `${source}:${host}:${id}`, source_ref: question.origin, kind,
    url: kind === 'question' ? questionUrl : `${question.origin}/a/${id}`,
    title: question.title, text: plain(post.body), author: plain(owner.display_name),
    ...(authorId ? { author_id: `${host}:${authorId}` } : {}),
    points: typeof post.score === 'number' && Number.isFinite(post.score) ? post.score : null,
    published_at: new Date(date * 1000).toISOString(),
    links: [], counts: {}, tags: question.tags,
    ...(kind === 'answer' ? { thread_url: questionUrl } : {}),
  }
}

export async function pollStackExchange(options: Options) {
  const { site, tags, since, terms } = options
  const now = options.now ?? Date.now
  const findings: Finding[] = []
  const questions = new Map<number, Question>()
  let blockedUntil: number | undefined
  let quotaExhausted = false
  let truncated = false
  let interrupted = false

  async function page(path: string, params: Record<string, string>) {
    const url = new URL(`https://api.stackexchange.com/2.3/${path}`)
    url.search = new URLSearchParams({
      site, order: 'desc', sort: 'activity', min: String(since), filter: 'withbody', pagesize: String(PAGE_SIZE), ...params,
    }).toString()
    if (options.key) url.searchParams.set('key', options.key)
    const response = await send(source, options, url.href, { redirect: 'manual' }).catch((error: unknown) => {
      if (options.key && error instanceof SourceError && error.kind === 'network') {
        throw new SourceError('network', source, 'The Stack Exchange API connection failed.')
      }
      throw error
    })
    if (!response.ok) {
      const failure = record(await readJson(source, response, url.href).catch(() => null))
      if (failure.error_id === 502 || failure.error_name === 'throttle_violation') {
        throw new SourceError('rate_limited', source, 'Stack Exchange rate limited the watch.', {
          status: response.status, retry_at: rateLimitRetryAt(response.headers, now()) ?? now() + 60_000,
        })
      }
    }
    assertOk(source, response, url.href, now())
    const body = record(await readJson(source, response, url.href))
    if (!Array.isArray(body.items)) throw new SourceError('bad_response', source, 'Stack Exchange answered without a list of posts.')
    const backoff = typeof body.backoff === 'number' && Number.isFinite(body.backoff) && body.backoff > 0 ? body.backoff : 0
    if (backoff) {
      blockedUntil = Math.max(blockedUntil ?? 0, now() + Math.ceil(backoff) * 1000)
    }
    if (body.quota_remaining === 0) {
      quotaExhausted = true
      blockedUntil = Math.max(blockedUntil ?? 0, now() + DAY_MS)
    }
    return { items: body.items as unknown[], more: body.has_more === true, backoff }
  }

  function collect(items: unknown[]) {
    for (const item of items) {
      const post = record(item)
      const id = idOf(post.question_id)
      const link = typeof post.link === 'string' ? parseHttpUrl(post.link) : null
      const postTags = Array.isArray(post.tags) ? post.tags.filter((tag): tag is string => typeof tag === 'string') : []
      if (!id || questions.has(id) || !link || link.protocol !== 'https:' || !tags.every(tag => postTags.includes(tag))) continue
      const question = { id, origin: link.origin, title: plain(post.title), tags: postTags, hasAnswers: post.answer_count !== 0 }
      const entry = finding(post, id, question, 'question')
      if (entry) findings.push(entry)
      questions.set(id, question)
    }
  }

  const tagged: Record<string, string> = tags.length ? { tagged: tags.join(';') } : {}
  const queries = remoteQueries(compileTerms(terms))
  const offset = options.queryOffset < queries.length ? options.queryOffset : 0
  const batch = queries.slice(offset, offset + QUERY_LIMIT)
  const questionIds = new Set<number>(), answerIds = new Set<number>()
  let searched = 0

  function collectAnswers(items: unknown[]) {
    for (const item of items) {
      const post = record(item)
      const questionId = idOf(post.question_id), id = idOf(post.answer_id)
      const question = questionId ? questions.get(questionId) : undefined
      const entry = id && question ? finding(post, id, question, 'answer') : null
      if (entry) findings.push(entry)
    }
  }

  try {
    for (const q of batch) {
      // Search returns question and answer IDs. Hydrate both for their attribution and links.
      const result = await page('search/excerpts', { ...tagged, q, filter: 'default' })
      for (const item of result.items) {
        const post = record(item)
        const question = idOf(post.question_id), answer = idOf(post.answer_id)
        if (question) questionIds.add(question)
        if (question && post.item_type === 'answer' && answer) answerIds.add(answer)
      }
      searched++
      truncated ||= result.more
      if (result.backoff || quotaExhausted) break
    }
    // A question need not match the search for a new answer under it to match.
    if (!quotaExhausted) {
      const result = await page('questions', tagged)
      collect(result.items)
      truncated ||= result.more
    }
    if (!quotaExhausted && questionIds.size) {
      const result = await page(`questions/${[...questionIds].join(';')}`, { pagesize: String(questionIds.size) })
      collect(result.items)
    }
    if (!quotaExhausted && answerIds.size) {
      const result = await page(`answers/${[...answerIds].join(';')}`, { pagesize: String(answerIds.size) })
      collectAnswers(result.items)
    }
    const answered = [...questions.values()].filter(question => question.hasAnswers)
    if (answered.length && !quotaExhausted) {
      // Search and recent activity together supply up to 75 IDs, below the API's 100-ID limit.
      const path = `questions/${answered.map(question => question.id).join(';')}/answers`
      const first = await page(path, {})
      const second = first.more && !first.backoff && !quotaExhausted ? await page(path, { page: '2' }) : null
      collectAnswers(first.items)
      if (second) collectAnswers(second.items)
      truncated ||= second?.more ?? first.more
      interrupted ||= first.more && !second
    }
  } catch (error) {
    // A later endpoint can fail after an earlier one already asked us to wait.
    if (!blockedUntil) throw error
    if (!(error instanceof SourceError)) throw new SourceError('bad_response', source, 'The Stack Exchange API response could not be read.', { retry_at: blockedUntil })
    throw new SourceError(error.kind, source, error.message, {
      status: error.status, code: error.code, retry_at: Math.max(blockedUntil, error.retry_at ?? 0),
    })
  }
  interrupted ||= quotaExhausted
  const nextOffset = interrupted ? offset : offset + searched
  return { findings, blocked_until: blockedUntil, truncated, interrupted, next_query_offset: nextOffset < queries.length ? nextOffset : 0 }
}
