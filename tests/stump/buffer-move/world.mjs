// The outside world the invented company meets, its clock and its trace. Fakes stand only at the network edge.
import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'
import { APP_PASSWORD, testNetwork } from '../../../scripts/stump/test-network.mjs'
import { stump } from '../instance.mjs'
import { comments, ids, MOVE_DAY, ORGANIZATION, PICTURES, sent } from './company.mjs'
export { APP_PASSWORD }

let now = Date.parse(MOVE_DAY)
export const clock = { get now() { return now }, iso: () => new Date(now).toISOString(), tickMs(ms) { now += ms } }
const J = (body, status = 200, headers) => Response.json(body, { status, headers })

/** A real picture of one colour, as large as asked. */
function png(seed, bytes = 0) {
  const uint = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([uint(data.length), body, uint(crc32(body))]) }
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(24, createHash('sha256').update(seed).digest().subarray(0, 3))])
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([uint(8), uint(8), Buffer.of(8, 2, 0, 0, 0)])), ...(bytes ? [chunk('tEXt', Buffer.alloc(bytes, 65))] : []), chunk('IDAT', deflateSync(Buffer.concat(Array(8).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
export const smaller = png('doors-large.png')
/** Buffer's picture storage: one file is over Stump's size, one is a video, one is gone. */
export const pictures = { reads: 0, answer(name) {
  this.reads++
  if (name === 'three-pages.png') return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403, headers: { 'content-type': 'application/xml' } })
  if (name.endsWith('.mp4')) return new Response(Buffer.alloc(4096), { headers: { 'content-type': 'video/mp4' } })
  return new Response(png(name, name === 'doors-large.png' ? 3_400_000 : 0), { headers: { 'content-type': 'image/png' } })
} }

export const X = { me: { id: '1500000000000000801', username: 'quillmere', name: 'Quillmere' }, signedInAs: null, posts: new Map(), created: [], media: new Map(), next: 1990000000000000100n, tokens: new Map() }
export const bsky = testNetwork({ handle: 'quillmere.example' })
export const M = { origin: 'https://dance.example', me: { id: '7001', username: 'barrefly', acct: 'barrefly', display_name: 'Barrefly', url: 'https://dance.example/@barrefly', followers_count: 910, statuses_count: 1200, created_at: '2024-02-01T00:00:00.000Z' }, posts: new Map(), media: new Map(), next: 119000000000000100n }

// Buffer's posts stand on Bluesky, and the unanswered comments under the posts they answer.
const onBluesky = post => `at://${bsky.company.did}/app.bsky.feed.post/${post.externalLink.split('/').at(-1)}`
for (const post of sent.filter(row => row.channelId === ids.BLUESKY && row.externalLink)) {
  const uri = onBluesky(post)
  bsky.records.set(uri, { uri, cid: 'bafyreib' + createHash('sha256').update(uri).digest('hex').slice(0, 51).replace(/[0189]/g, 'a'), value: { $type: 'app.bsky.feed.post', text: post.text, createdAt: post.sentAt }, author: bsky.company, likes: 0, reposts: 0 })
}
for (const comment of comments) {
  const on = sent.find(row => row.id === comment.postId)
  if (comment.channelId === ids.X && on.externalLink) {
    const parent = on.externalLink.split('/').at(-1), id = String(X.next++)
    X.posts.set(parent, { id: parent, text: on.text, author_id: X.me.id, created_at: on.sentAt, conversation_id: parent, edit_history_tweet_ids: [parent] })
    X.posts.set(id, { id, text: '@quillmere ' + comment.text, author_id: '16000000000000' + id.slice(-4), username: comment.author.username, created_at: comment.publishedAt, conversation_id: parent, edit_history_tweet_ids: [id], in_reply_to_user_id: X.me.id, referenced_tweets: [{ type: 'replied_to', id: parent }] })
  }
  if (comment.channelId === ids.BLUESKY && on.externalLink) {
    const answer = await bsky.handle(new Request('http://edge/_test/posts', { method: 'POST', body: JSON.stringify({ author: comment.author.username.replace('_', '-') + '.example', text: comment.text, reply_to: onBluesky(on) }) }))
    if (answer.status !== 201) throw new Error(await answer.text())
  }
}
const xPublic = ({ username, ...row }) => row

async function mastodon(request, url, auth) {
  const path = url.pathname, form = async () => Object.fromEntries((await request.formData()).entries())
  if (path === '/api/v1/apps') return J({ id: '1', client_id: 'dance-app', client_secret: 'dance-app-key', redirect_uris: [] })
  if (path === '/oauth/token') return J({ access_token: 'dance-access', token_type: 'Bearer', scope: 'read write', created_at: 1 })
  if (path === '/oauth/revoke') return J({})
  if (path === '/api/v2/instance') return J({ domain: 'dance.example', title: 'Dance', version: '4.5.0', configuration: { statuses: { max_characters: 500, max_media_attachments: 4, characters_reserved_per_url: 23 }, media_attachments: { supported_mime_types: ['image/png', 'image/jpeg', 'video/mp4'], image_size_limit: 16777216, video_size_limit: 103809024, description_limit: 1500 }, polls: { max_options: 4, max_characters_per_option: 50, min_expiration: 300, max_expiration: 2629746 } }, rules: [] })
  if (auth !== 'dance-access') return J({ error: 'The access token is invalid' }, 401)
  if (path === '/api/v1/accounts/verify_credentials') return J(M.me)
  if (path === '/api/v2/media') { const body = await form(), id = String(M.media.size + 1); M.media.set(id, body.description ?? null); return J({ id, type: 'image', url: `${M.origin}/media/${id}`, description: body.description ?? null }) }
  if (path === '/api/v1/statuses' && request.method === 'POST') {
    const body = new URLSearchParams(await request.text()), key = request.headers.get('idempotency-key'), seen = [...M.posts.values()].find(row => row.key === key)
    if (seen) return J(seen.status)
    const id = String(M.next++), status = { id, uri: `${M.origin}/users/barrefly/statuses/${id}`, url: `${M.origin}/@barrefly/${id}`, created_at: clock.iso(), content: `<p>${body.get('status')}</p>`, in_reply_to_id: body.get('in_reply_to_id'), account: M.me, visibility: 'public', media_attachments: body.getAll('media_ids[]').map(id => ({ id, type: 'image' })), replies_count: 0, reblogs_count: 0, favourites_count: 0 }
    M.posts.set(id, { key, text: body.get('status'), media: body.getAll('media_ids[]').length, at: clock.iso(), status })
    return J(status)
  }
  const id = /^\/api\/v1\/statuses\/(\d+)/.exec(path)?.[1]
  if (id && M.posts.has(id)) return J(path.endsWith('/source') ? { id, text: M.posts.get(id).text, spoiler_text: '' } : M.posts.get(id).status)
  return J({ error: 'Record not found' }, 404)
}

async function edge(request) {
  const url = new URL(request.url), auth = request.headers.get('authorization')?.slice(7), method = request.method
  if (url.origin === PICTURES) return pictures.answer(url.pathname.slice(`/${ORGANIZATION}/`.length))
  if (url.origin === M.origin) return mastodon(request, url, auth)
  if (url.origin === 'https://api.x.com') {
    if (url.pathname === '/2/oauth2/token') { const token = randomUUID(); X.tokens.set(token, X.signedInAs ?? X.me); return J({ token_type: 'bearer', expires_in: 7200, access_token: token, refresh_token: randomUUID(), scope: 'tweet.read tweet.write users.read offline.access media.write' }) }
    if (url.pathname === '/2/oauth2/revoke') return J({ revoked: true })
    const me = X.tokens.get(auth)
    if (!me) return J({ title: 'Unauthorized', status: 401 }, 401)
    if (url.pathname === '/2/users/me') return J({ data: { ...me, public_metrics: { followers_count: 5400 } } })
    if (url.pathname === '/2/media/upload/initialize') { const id = String(X.media.size + 1); X.media.set(id, null); return J({ data: { id, media_key: '3_' + id } }) }
    if (/\/append$/.test(url.pathname)) return J({ data: {} })
    if (/\/finalize$/.test(url.pathname)) return J({ data: { id: url.pathname.split('/')[4] } })
    if (url.pathname === '/2/media/metadata') { const body = await request.json(); X.media.set(body.id, body.metadata.alt_text.text); return J({ data: { id: body.id } }) }
    if (url.pathname === `/2/users/${me.id}/mentions`) {
      const since = url.searchParams.get('since_id'), data = [...X.posts.values()].filter(row => row.username && (!since || BigInt(row.id) > BigInt(since))).reverse()
      return data.length ? J({ data: data.map(xPublic), includes: { users: data.map(row => ({ id: row.author_id, username: row.username, name: row.username })) }, meta: { result_count: data.length, newest_id: data[0].id, oldest_id: data.at(-1).id } }) : J({ meta: { result_count: 0 } })
    }
    if (url.pathname === `/2/users/${me.id}/tweets`) return J({ data: [...X.posts.values()].filter(row => row.author_id === me.id).reverse(), meta: { result_count: 1 } })
    if (url.pathname === '/2/tweets' && method === 'POST') {
      const body = await request.json(), id = String(X.next++)
      X.created.push({ as: me.username, id, text: body.text, media: body.media?.media_ids?.length ?? 0, reply: body.reply?.in_reply_to_tweet_id ?? null, at: clock.iso() })
      X.posts.set(id, { id, text: body.text, author_id: me.id, created_at: clock.iso(), conversation_id: id, edit_history_tweet_ids: [id] })
      return J({ data: { id, text: body.text, edit_history_tweet_ids: [id] } }, 201)
    }
    const post = X.posts.get(/^\/2\/tweets\/(\d+)$/.exec(url.pathname)?.[1])
    return post && method === 'GET' ? J({ data: { ...xPublic(post), public_metrics: { like_count: 3, reply_count: 0, retweet_count: 1, quote_count: 0, impression_count: 210, bookmark_count: 0 } }, includes: { users: [me] } }) : J({ title: 'Not Found Error', status: 404 }, 404)
  }
  const before = bsky.records.size, answer = await bsky.handle(request)
  if (bsky.records.size > before) [...bsky.records.values()].at(-1).at = clock.iso()
  return answer.status === 502 && (await answer.clone().text()).startsWith('This test network does not serve') ? null : answer
}
/** Everything this installation put on a network, as the networks hold it. */
export const outside = () => [
  ...X.created.map(row => ({ network: 'x', as: row.as, text: row.text, media: row.media, at: row.at, reply: row.reply })),
  ...[...bsky.records.values()].filter(row => row.at && row.author === bsky.company).map(row => ({ network: 'bluesky', as: 'quillmere.example', text: row.value.text, media: row.value.embed?.images?.length ?? 0, card: row.value.embed?.external?.uri ?? null, at: row.at, reply: row.value.reply?.parent.uri ?? null })),
  ...[...M.posts.values()].map(row => ({ network: 'mastodon', as: 'barrefly', text: row.text, media: row.media, at: row.at, reply: row.status.in_reply_to_id }))]

export const trace = []
/** `quiet` keeps a second installation out of the trace and off the clock. */
export async function open({ quiet = false } = {}) {
  const app = await stump({ edge, clock: () => clock.now, bindings: { APP_NAME: 'Quillmere' }, ...(process.env.CHECKOUT ? { checkout: process.env.CHECKOUT } : {}) })
  let token = null, n = 0
  const record = (who, tool, args, ok, body, note) => { if (quiet) return; trace.push({ n: ++n, at: clock.iso(), who, tool, args, ok, ...(note ? { note } : {}), answer: body }); clock.tickMs(3000) }
  /** The agent, through POST /mcp. Returns the answer or { refused, words }. */
  async function agent(tool, action, args = {}) {
    const got = await app.mcp(token, 'stump.' + tool, { action, ...args }), meta = got.result?._meta ?? {}, bad = !got.result || got.result.isError || meta['com.runeditrun/approval']
    const body = bad ? { refused: got.error ?? got.rpcError ?? { code: 'approval' }, approval: meta['com.runeditrun/approval'], words: got.result?.content?.[0]?.text ?? null } : got.result.structuredContent
    record('agent', tool + '.' + action, args, !bad, body)
    return body
  }
  /** A person's own signed-in step; every use says why it is theirs. */
  async function human(who, why, tool, action, args = {}) {
    const got = await app.action(who, 'stump.' + tool, { action, ...args }), ok = got.status === 200
    record(who, tool + '.' + action, args, ok, ok ? got.body.result : { status: got.status, ...got.body }, why)
    return ok ? got.body.result : { refused: got.body, status: got.status }
  }
  /** The import door: the agent works in the owner's signed-in session, since the door takes no agent credential. */
  async function door(verb, body, source = 'buffer') {
    const response = await app.request('owner', `/api/operator/import/${verb}?source=${source}`, { method: 'POST', body: JSON.stringify(body) }), answer = await response.json()
    if (verb !== 'uploads') record('agent in the owner session', 'import.' + verb, body, response.ok, answer)
    return { ok: response.ok, status: response.status, body: answer }
  }
  /** The installation's own schedule, every five minutes up to a time. */
  async function tick(until) { for (let at = Math.ceil(now / 300000) * 300000, end = Date.parse(until); at <= end; at += 300000) { if (at > now) now = at; await app.scheduled(at) } }
  /** Skips quiet hours: one tick every half hour and one at each wanted moment. */
  async function run(until, moments = []) {
    const end = Date.parse(until), times = new Set(moments.map(Date.parse).filter(at => at > now && at <= end))
    for (let at = Math.ceil(now / 1800000) * 1800000; at <= end; at += 1800000) times.add(at)
    for (const at of [...times].sort((a, b) => a - b)) { now = Math.max(now, at); await app.scheduled(now) }
    now = Math.max(now, end)
  }
  return { app, agent, human, door, tick, run, use: value => { token = value } }
}
export const saveTrace = path => writeFileSync(path, trace.map(row => JSON.stringify(row)).join('\n') + '\n')
