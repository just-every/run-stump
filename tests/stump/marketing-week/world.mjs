// The invented company, the outside world it meets and the clock. Fakes stand only at the network edge.
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { APP_PASSWORD, testNetwork } from '../../../scripts/stump/test-network.mjs'
import { stump } from '../instance.mjs'
export { APP_PASSWORD }

let now = Date.parse('2027-01-10T18:00:00Z')
export const clock = { get now() { return now }, iso: () => new Date(now).toISOString(), set(at) { const next = Date.parse(at); if (next < now) throw new Error('time runs forward: ' + at); now = next }, tickMs(ms) { now += ms } }

export const X = { me: { id: '1500000000000000700', username: 'kilnbookapp', name: 'Kilnbook' }, posts: new Map(), created: [], next: 1880000000000000100n, tokens: new Set(), mode: 'ok' }
export const LI = { member: { sub: 'maren-kiln', name: 'Maren Oduya' }, tokens: new Set(), posts: new Map(), lapsed: false }
export const bsky = testNetwork({ handle: 'kilnbook.example' })
export const pages = new Map(), hn = []
const J = (body, status = 200, headers) => Response.json(body, { status, headers })

export function xPerson(username, text, replyTo) {
  const id = String(X.next++), parent = replyTo ? X.posts.get(replyTo) : null
  const row = { id, text, author_id: '16' + String([...username].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) % 1e15).padStart(17, '0'), username, created_at: clock.iso(), conversation_id: parent?.conversation_id ?? id, edit_history_tweet_ids: [id],
    ...(parent ? { in_reply_to_user_id: parent.author_id, referenced_tweets: [{ type: 'replied_to', id: replyTo }] } : {}), metrics: { like_count: 0, reply_count: 0, retweet_count: 0, impression_count: 40, bookmark_count: 0, quote_count: 0 } }
  X.posts.set(id, row); return row
}
export async function bskyPerson(author, text, replyTo) {
  const response = await bsky.handle(new Request('http://edge/_test/posts', { method: 'POST', body: JSON.stringify({ author, text, reply_to: replyTo }) }))
  const row = await response.json(); if (response.status !== 201) throw new Error(JSON.stringify(row))
  bsky.records.get(row.uri).value.createdAt = clock.iso(); return row
}
const xPublic = row => { const { username, metrics, clicks, ...rest } = row; return rest }
const xUsers = () => [X.me, ...[...X.posts.values()].filter(p => p.username).map(p => ({ id: p.author_id, username: p.username, name: p.username }))]

async function edge(request) {
  const url = new URL(request.url), auth = request.headers.get('authorization')?.slice(7), method = request.method
  const page = pages.get(url.origin + url.pathname)
  if (page && method === 'GET') return page.status ? new Response('', { status: page.status }) : new Response(page.body, { headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } })
  if (url.origin === 'https://hn.algolia.com') {
    const words = (url.searchParams.get('query') ?? '').replace(/"/g, '').toLowerCase().split(/\s+/).filter(Boolean)
    const hits = hn.filter(h => words.every(w => `${h.title ?? ''} ${h.story_text ?? ''} ${h.comment_text ?? ''}`.toLowerCase().includes(w)))
    const item = /^\/api\/v1\/items\/(\d+)$/.exec(url.pathname)
    if (item) { const h = hn.find(h => h.objectID === item[1]); return h ? J({ id: Number(h.objectID), type: h.parent ? 'comment' : 'story', author: h.author, title: h.title, text: h.comment_text ?? h.story_text, parent_id: h.parent ?? null, story_id: h.story_id ?? Number(h.objectID), created_at: new Date(h.created_at_i * 1000).toISOString(), created_at_i: h.created_at_i, children: [] }) : J({ status: 404 }, 404) }
    return J({ hits, nbHits: hits.length, page: 0, nbPages: 1, hitsPerPage: 1000 })
  }
  if (url.origin === 'https://api.x.com') {
    if (url.pathname === '/2/oauth2/token') { const token = randomUUID(); X.tokens.add(token); return J({ token_type: 'bearer', expires_in: 7200, access_token: token, refresh_token: randomUUID(), scope: 'tweet.read tweet.write users.read offline.access media.write' }) }
    if (!X.tokens.has(auth)) return J({ title: 'Unauthorized', status: 401 }, 401)
    if (url.pathname === '/2/users/me') return J({ data: X.me })
    if (url.pathname === `/2/users/${X.me.id}/mentions`) {
      const since = url.searchParams.get('since_id')
      const data = [...X.posts.values()].filter(p => p.username && (p.in_reply_to_user_id === X.me.id || p.text.includes('@' + X.me.username)) && (!since || BigInt(p.id) > BigInt(since))).reverse().map(xPublic)
      return data.length ? J({ data, includes: { users: xUsers() }, meta: { result_count: data.length, newest_id: data[0].id, oldest_id: data.at(-1).id } }) : J({ meta: { result_count: 0 } })
    }
    if (url.pathname === `/2/users/${X.me.id}/tweets`) {
      if (X.mode === 'down') return J({ title: 'Service Unavailable', status: 503 }, 503)
      const data = [...X.posts.values()].filter(p => p.author_id === X.me.id).reverse().map(xPublic)
      return data.length ? J({ data, includes: { users: [X.me] }, meta: { result_count: data.length } }) : J({ meta: { result_count: 0 } })
    }
    if (url.pathname === '/2/tweets' && method === 'POST') {
      const body = await request.json(), id = String(X.next++)
      const keep = () => { X.created.push(body); X.posts.set(id, { id, text: body.text, author_id: X.me.id, created_at: clock.iso(), conversation_id: body.reply ? X.posts.get(body.reply.in_reply_to_tweet_id)?.conversation_id : id, edit_history_tweet_ids: [id], ...(body.reply ? { referenced_tweets: [{ type: 'replied_to', id: body.reply.in_reply_to_tweet_id }] } : {}), metrics: { like_count: 0, reply_count: 0, retweet_count: 0, impression_count: 0, bookmark_count: 0, quote_count: 0 }, clicks: 0 }) }
      if (X.mode === 'down') { keep(); return J({ title: 'Service Unavailable', status: 503 }, 503) }
      keep(); return J({ data: { id, text: body.text, edit_history_tweet_ids: [id] } }, 201)
    }
    const id = /^\/2\/tweets\/(\d+)$/.exec(url.pathname)?.[1], post = X.posts.get(id)
    if (post && X.mode === 'down') return J({ title: 'Service Unavailable', status: 503 }, 503)
    if (post && method === 'GET') return J({ data: { ...xPublic(post), public_metrics: post.metrics, ...(post.author_id === X.me.id ? { non_public_metrics: { url_link_clicks: post.clicks, engagements: post.metrics.like_count + post.metrics.reply_count + post.clicks } } : {}) }, includes: { users: xUsers() } })
    return J({ title: 'Not Found Error', status: 404 }, 404)
  }
  if (url.href === 'https://www.linkedin.com/oauth/v2/accessToken') { const token = randomUUID(); LI.tokens.add(token); LI.lapsed = false; return J({ token_type: 'Bearer', access_token: token, expires_in: LI.ttl ?? 5184000, scope: 'openid,profile,w_member_social' }) }
  if (url.origin === 'https://api.linkedin.com') {
    if (!LI.tokens.has(auth) || LI.lapsed) return J({ status: 401, serviceErrorCode: 65602, code: 'EXPIRED_ACCESS_TOKEN', message: 'The token used in the request has expired' }, 401)
    if (url.pathname === '/v2/userinfo') return J(LI.member)
    if (url.pathname === '/rest/posts' && method === 'POST') { const urn = 'urn:li:share:' + String(7280000000000000000n + BigInt(LI.posts.size)); LI.posts.set(urn, { ...(await request.json()), at: clock.iso() }); return new Response(null, { status: 201, headers: { 'x-restli-id': urn } }) }
    return J({ status: 403, serviceErrorCode: 100, code: 'ACCESS_DENIED', message: 'Not enough permissions' }, 403)
  }
  const before = bsky.records.size, answer = await bsky.handle(request)
  if (bsky.records.size > before) [...bsky.records.values()].at(-1).at = clock.iso()
  return answer.status === 502 && (await answer.clone().text()).startsWith('This test network does not serve') ? null : answer
}

export const trace = []
export async function open() {
  const app = await stump({ edge, clock: () => clock.now, bindings: { APP_NAME: 'Kilnbook' }, ...(process.env.CHECKOUT ? { checkout: process.env.CHECKOUT } : {}) })
  await app.owner()
  let token = null, n = 0
  const record = (who, tool, args, ok, body, note) => { trace.push({ n: ++n, at: clock.iso(), who, tool, args, ok, ...(note ? { note } : {}), answer: body }); clock.tickMs(7000) }
  /** The agent, through POST /mcp. Returns structuredContent or { refused, words, meta }. */
  async function agent(tool, action, args = {}, key = randomUUID(), state) {
    const sent = { ...(action ? { action } : {}), ...args, idempotency_key: key }
    const got = await app.mcp(token, 'stump.' + tool, sent, state)
    const meta = got.result?._meta ?? {}, bad = !got.result || got.result.isError || meta['com.runeditrun/approval']
    const body = bad ? { refused: got.error ?? got.rpcError ?? null, approval: meta['com.runeditrun/approval'], words: got.result?.content?.[0]?.text ?? null, state: got.result?.requestState } : got.result.structuredContent
    record('agent', tool + '.' + action, args, !bad, body)
    return body
  }
  /** A person's own signed-in step; every use says why it is theirs. */
  async function human(who, why, tool, action, args = {}) {
    const got = await app.action(who, 'stump.' + tool, { action, ...args })
    record(who, tool + '.' + action, args, got.status === 200, got.status === 200 ? got.body.result : { status: got.status, ...got.body }, why)
    return got.status === 200 ? got.body.result : { refused: got.body, status: got.status }
  }
  async function tick(until) { // the installation's own five-minute cron, up to a time
    if (until) for (let at = Math.ceil(clock.now / 300000) * 300000, end = Date.parse(until); at <= end; at += 300000) { if (at > clock.now) now = at; await app.scheduled(at) }
    else await app.scheduled(clock.now)
  }
  const click = async (short, times, agentName) => { for (let i = 0; i < times; i++) await app.request('visitor-' + randomUUID(), new URL(short).pathname, agentName ? { headers: { 'user-agent': agentName } } : {}) }
  return { app, agent, human, tick, click, use: value => { token = value } }
}
export const saveTrace = path => writeFileSync(path, trace.map(row => JSON.stringify(row)).join('\n') + '\n')
