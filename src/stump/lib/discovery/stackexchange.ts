// Stack Exchange API v2.3. The API searches questions only, so the watch also
// reads recent activity and looks for term matches in the answers themselves.
import { SourceError } from './errors.ts'
import { assertOk, readJson, send } from './http.ts'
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
}
interface Question { id: number; origin: string; title: string; tags: string[]; hasAnswers: boolean }
type RecordValue = Record<string, unknown>

const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' ? value as RecordValue : {}
const idOf = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
const plain = (value: unknown) => typeof value === 'string' ? htmlToText(value) : ''

function finding(post: RecordValue, id: number, question: Question, site: string, kind: 'question' | 'answer'): Finding | null {
  const date = idOf(post.creation_date)
  if (!date || date > 8_640_000_000_000) return null
  const owner = record(post.owner)
  const authorId = idOf(owner.user_id)
  const questionUrl = `${question.origin}/q/${question.id}`
  return {
    source, source_id: `${source}:${site}:${id}`, source_ref: question.origin, kind,
    url: kind === 'question' ? questionUrl : `${question.origin}/a/${id}`,
    title: question.title, text: plain(post.body), author: plain(owner.display_name),
    ...(authorId ? { author_id: `${site}:${authorId}` } : {}),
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

  async function page(path: string, params: Record<string, string>) {
    const url = new URL(`https://api.stackexchange.com/2.3/${path}`)
    url.search = new URLSearchParams({
      site, order: 'desc', sort: 'activity', min: String(since), filter: 'withbody', pagesize: String(PAGE_SIZE), ...params,
    }).toString()
    const response = await send(source, options, url.href)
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
      const entry = finding(post, id, question, site, 'question')
      if (entry) findings.push(entry)
      questions.set(id, question)
    }
  }

  const tagged: Record<string, string> = tags.length ? { tagged: tags.join(';') } : {}
  const queries = remoteQueries(compileTerms(terms))
  try {
    // Search brings relevant questions into the poll even on a high-traffic site.
    for (const q of queries.slice(0, QUERY_LIMIT)) {
      const result = await page('search/advanced', { ...tagged, q })
      collect(result.items)
      truncated ||= result.more
      if (result.backoff || quotaExhausted) break
    }
    // A question need not match the search for a new answer under it to match.
    if (!quotaExhausted) {
      const result = await page('questions', tagged)
      collect(result.items)
      truncated ||= result.more
    }
    const answered = [...questions.values()].filter(question => question.hasAnswers)
    if (answered.length && !quotaExhausted) {
      // Each question page holds at most 25 IDs, so the union fits the API's 100-ID limit.
      const path = `questions/${answered.map(question => question.id).join(';')}/answers`
      const first = await page(path, {})
      const second = first.more && !first.backoff && !quotaExhausted ? await page(path, { page: '2' }) : null
      for (const item of [...first.items, ...(second?.items ?? [])]) {
        const post = record(item)
        const questionId = idOf(post.question_id), id = idOf(post.answer_id)
        const question = questionId ? questions.get(questionId) : undefined
        const entry = id && question ? finding(post, id, question, site, 'answer') : null
        if (entry) findings.push(entry)
      }
      truncated ||= second?.more ?? first.more
    }
  } catch (error) {
    // A later endpoint can fail after an earlier one already asked us to wait.
    if (!blockedUntil || !(error instanceof SourceError)) throw error
    throw new SourceError(error.kind, source, error.message, {
      status: error.status, code: error.code, retry_at: Math.max(blockedUntil, error.retry_at ?? 0),
    })
  }
  return { findings, blocked_until: blockedUntil, truncated, quota_exhausted: quotaExhausted }
}
