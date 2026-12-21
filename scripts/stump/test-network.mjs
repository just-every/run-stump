#!/usr/bin/env node
// A test transport for a local Stump: a small Bluesky network (handle resolver,
// PLC directory, the company's PDS and the public AppView) and a release feed,
// served on loopback as STUMP_NETWORK_EDGE (src/stump/net/fetch.ts). With it a
// person or an agent connects a synthetic company account, publishes, reads
// the record back, receives replies and verifies a member's hand-off without
// any request leaving the computer. Every other address answers 502.
//
//   rer run test-network -- --port N   (or node scripts/stump/test-network.mjs --port N)
//
// Requests from Stump carry their original origin in x-stump-edge-origin.
// Requests without it are the operator's own, under /_test (docs/test-network.md).
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const ORIGIN_HEADER = 'x-stump-edge-origin'
const POST = 'app.bsky.feed.post'
const THREAD = 'app.bsky.feed.defs#threadViewPost'
export const DOMAIN = 'stump-test.example'
export const PDS = `https://pds.${DOMAIN}`
export const FEED = `https://changelog.${DOMAIN}/feed.xml`
export const RELEASE = `https://changelog.${DOMAIN}/releases/1`
export const RULES = `https://pds.${DOMAIN}/rules`
export const APP_PASSWORD = 'test-app-pass-word'
const APPVIEWS = ['https://public.api.bsky.app', 'https://api.bsky.app']
const RESOLVERS = ['https://bsky.social', PDS, ...APPVIEWS]

const base32 = bytes => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('')
  return bits.match(/.{1,5}/g).map(part => alphabet[parseInt(part.padEnd(5, '0'), 2)]).join('')
}
// A CIDv1 (dag-cbor, sha-256) over the record as stored: stable for the same record.
const recordCid = value => 'b' + base32(Buffer.concat([Buffer.from([1, 0x71, 0x12, 0x20]), createHash('sha256').update(JSON.stringify(value)).digest()]))
const didFor = handle => 'did:plc:' + base32(createHash('sha256').update(handle).digest()).slice(0, 24)
const token = (did, scope, days) => ['{"alg":"ES256K","typ":"JWT"}', JSON.stringify({ scope, sub: did, exp: Math.floor(Date.now() / 1000) + days * 86_400, jti: randomBytes(8).toString('hex') }), 'test']
  .map(part => Buffer.from(part).toString('base64url')).join('.')
const json = (body, status = 200) => Response.json(body, { status })
const xrpcError = (status, error, message) => json({ error, message }, status)
const webUrl = uri => { const [, , did, , key] = uri.split('/'); return `https://bsky.app/profile/${did}/post/${key}` }

const releaseFeed = () => `<?xml version="1.0"?><rss version="2.0"><channel><title>Test company releases</title><link>https://changelog.${DOMAIN}/</link>
<item><guid isPermaLink="false">release-1</guid><title>Calendar export keeps event notes</title><link>${RELEASE}</link>
<pubDate>${new Date(Date.UTC(2026, 11, 1)).toUTCString()}</pubDate><description>Calendar export now keeps each event's notes.</description></item></channel></rss>`
const releasePage = () => `<!doctype html><html><head><title>Calendar export keeps event notes</title></head><body><main><article>
<h1>Calendar export keeps event notes</h1><p>Calendar export now keeps each event's notes.</p></article></main></body></html>`
const rulesPage = () => `<!doctype html><html><head><title>Posting rules</title></head><body><main><h1>Posting rules</h1>
<p>A company may post from its own account, by hand or through the API.</p><p>AI-written text is allowed.</p>
<p>A company may write about its own products, and links to its own site are welcome.</p></main></body></html>`

/** The network's state and its handler. `handle(request)` answers a request from Stump (edge header or a direct Miniflare outbound request) or an operator /_test call. */
export function testNetwork({ handle: companyHandle = `company.${DOMAIN}` } = {}) {
  const people = new Map(), records = new Map(), sessions = new Map(), log = []
  const pages = new Map([[FEED, { type: 'application/rss+xml', body: releaseFeed() }], [RELEASE, { type: 'text/html; charset=utf-8', body: releasePage() }],
    [RULES, { type: 'text/html; charset=utf-8', body: rulesPage() }]])
  const faults = { create: null, read: null }
  const person = handle => {
    const name = handle.toLowerCase().replace(/^@/, '')
    if (!people.has(name)) people.set(name, { did: didFor(name), handle: name, displayName: name.split('.')[0] })
    return people.get(name)
  }
  const company = person(companyHandle)
  const byDid = did => [...people.values()].find(entry => entry.did === did)
  const actor = value => value?.startsWith('did:') ? byDid(value) : people.get(String(value ?? '').toLowerCase().replace(/^@/, ''))

  function store(author, record, rkey = null) {
    const key = rkey ?? (Date.now() * 1000 + records.size).toString(32).padStart(13, '2')
    const uri = `at://${author.did}/${POST}/${key}`
    const row = { uri, cid: recordCid(record), value: record, author, likes: 0, reposts: 0 }
    records.set(uri, row)
    return row
  }
  const strongRef = target => {
    const uri = target?.startsWith('https://bsky.app/') ? (() => {
      const [, , , , repo, , key] = target.split('/')
      return `at://${actor(repo)?.did ?? repo}/${POST}/${key}`
    })() : target
    const row = records.get(uri)
    return row ? { uri: row.uri, cid: row.cid, root: row.value.reply?.root ?? { uri: row.uri, cid: row.cid } } : null
  }
  const view = row => ({ uri: row.uri, cid: row.cid, record: row.value, indexedAt: row.value.createdAt,
    author: { did: row.author.did, handle: row.author.handle, displayName: row.author.displayName },
    replyCount: [...records.values()].filter(other => other.value.reply?.parent.uri === row.uri).length, likeCount: row.likes, repostCount: row.reposts, quoteCount: 0 })
  const thread = row => ({ $type: THREAD, post: view(row),
    replies: [...records.values()].filter(other => other.value.reply?.parent.uri === row.uri).map(thread) })
  const session = (who) => {
    const accessJwt = token(who.did, 'com.atproto.appPass', 30), refreshJwt = token(who.did, 'com.atproto.refresh', 90)
    sessions.set(accessJwt, who); sessions.set(refreshJwt, who)
    return { did: who.did, handle: who.handle, accessJwt, refreshJwt, active: true, didDoc: didDoc(who) }
  }
  const didDoc = who => ({ '@context': ['https://www.w3.org/ns/did/v1'], id: who.did, alsoKnownAs: [`at://${who.handle}`],
    service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] })
  const bearer = request => sessions.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))

  async function network(request, origin, url) {
    const method = request.method, name = url.pathname.startsWith('/xrpc/') ? url.pathname.slice(6) : null, q = url.searchParams
    const page = pages.get(origin + url.pathname + url.search) ?? pages.get(origin + url.pathname)
    if (page && method === 'GET') return new Response(page.body, { headers: { 'content-type': page.type } })
    if (name === 'com.atproto.identity.resolveHandle' && RESOLVERS.includes(origin)) {
      const who = actor(q.get('handle'))
      return who ? json({ did: who.did }) : xrpcError(400, 'HandleNotFound', 'Unable to resolve handle')
    }
    if (origin === 'https://plc.directory') {
      const who = byDid(decodeURIComponent(url.pathname.slice(1)))
      return who ? json(didDoc(who)) : json({ message: 'DID not registered' }, 404)
    }
    if (APPVIEWS.includes(origin) && name === 'app.bsky.feed.getPostThread') {
      const row = records.get(q.get('uri'))
      return row ? json({ thread: thread(row) }) : xrpcError(400, 'NotFound', `Post not found: ${q.get('uri')}`)
    }
    if (origin === 'https://api.bsky.app' && name === 'app.bsky.feed.searchPosts') {
      // Loose like the real search: every word somewhere in the text, newest first. Stump re-checks the terms itself.
      const wanted = (q.get('q') ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [], since = q.get('since')
      const found = [...records.values()].reverse().filter(row => wanted.every(word => row.value.text.toLowerCase().includes(word)) && (!since || row.value.createdAt >= since))
      return json({ posts: found.slice(0, Number(q.get('limit') ?? 25)).map(view), hitsTotal: found.length })
    }
    if (APPVIEWS.includes(origin) && name === 'app.bsky.feed.getPosts') {
      return json({ posts: q.getAll('uris').map(uri => records.get(uri)).filter(Boolean).map(view) })
    }
    if ((APPVIEWS.includes(origin) || origin === PDS) && name === 'app.bsky.actor.getProfile') {
      const who = actor(q.get('actor'))
      return who ? json({ did: who.did, handle: who.handle, displayName: who.displayName, followersCount: 12, followsCount: 3, postsCount: [...records.values()].filter(row => row.author === who).length })
        : xrpcError(400, 'InvalidRequest', 'Profile not found')
    }
    if (origin !== PDS) return null
    if (url.pathname.startsWith('/.well-known/oauth-')) return json({ error: 'NotFound', message: 'This test server signs in with app passwords.' }, 404)
    switch (name) {
      case 'com.atproto.server.createSession': {
        const { identifier, password } = await request.json()
        const who = actor(identifier)
        if (who !== company || password !== APP_PASSWORD) return xrpcError(401, 'AuthenticationRequired', 'Invalid identifier or password')
        return json(session(who))
      }
      case 'com.atproto.server.refreshSession': {
        const who = bearer(request)
        return who ? json(session(who)) : xrpcError(400, 'ExpiredToken', 'Token has expired')
      }
      case 'com.atproto.server.getSession': {
        const who = bearer(request)
        return who ? json({ did: who.did, handle: who.handle, active: true, didDoc: didDoc(who) }) : xrpcError(401, 'AuthenticationRequired', 'Authentication Required')
      }
      case 'com.atproto.server.deleteSession': return new Response(null, { status: 200 })
      case 'com.atproto.repo.describeRepo': {
        const who = actor(q.get('repo'))
        return who ? json({ did: who.did, handle: who.handle, didDoc: didDoc(who), collections: [POST], handleIsCorrect: true }) : xrpcError(400, 'RepoNotFound', 'Could not find repo')
      }
      case 'com.atproto.repo.uploadBlob': {
        if (!bearer(request)) return xrpcError(401, 'AuthenticationRequired', 'Authentication Required')
        const bytes = Buffer.from(await request.arrayBuffer())
        const link = 'bafkrei' + base32(createHash('sha256').update(bytes).digest()).slice(0, 52)
        return json({ blob: { $type: 'blob', ref: { $link: link }, mimeType: request.headers.get('content-type') ?? 'application/octet-stream', size: bytes.length } })
      }
      case 'com.atproto.repo.createRecord': {
        const who = bearer(request)
        const { repo, collection, rkey, record } = await request.json()
        if (!who || actor(repo) !== who) return xrpcError(401, 'AuthenticationRequired', 'Authentication Required')
        if (collection !== POST) return xrpcError(400, 'InvalidRequest', `This test server keeps only ${POST} records.`)
        const fault = faults.create
        faults.create = null
        if (fault === 'reject') return xrpcError(400, 'InvalidRecord', 'The test network rejected this record.')
        if (rkey && records.has(`at://${who.did}/${POST}/${rkey}`)) return xrpcError(400, 'InvalidRequest', 'Record already exists.')
        const row = store(who, record, rkey)
        // The record is kept and the answer is lost: what a gateway timeout after acceptance looks like.
        if (fault === 'lose_ack') return xrpcError(502, 'UpstreamFailure', 'The test network kept the record and lost its answer.')
        return json({ uri: row.uri, cid: row.cid, commit: { cid: row.cid, rev: String(records.size) }, validationStatus: 'valid' })
      }
      case 'com.atproto.repo.getRecord': {
        const uri = `at://${actor(q.get('repo'))?.did ?? q.get('repo')}/${q.get('collection')}/${q.get('rkey')}`
        const row = faults.read === 'missing' ? null : records.get(uri)
        return row ? json({ uri: row.uri, cid: row.cid, value: row.value }) : xrpcError(400, 'RecordNotFound', `Could not locate record: ${uri}`)
      }
      case 'com.atproto.repo.listRecords': {
        const who = actor(q.get('repo'))
        const rows = [...records.values()].filter(row => row.author === who && q.get('collection') === POST).reverse()
        return json({ records: rows.slice(0, Number(q.get('limit') ?? 50)).map(row => ({ uri: row.uri, cid: row.cid, value: row.value })) })
      }
      case 'com.atproto.repo.deleteRecord': {
        const who = bearer(request)
        const { repo, rkey } = await request.json()
        if (!who || actor(repo) !== who) return xrpcError(401, 'AuthenticationRequired', 'Authentication Required')
        records.delete(`at://${who.did}/${POST}/${rkey}`)
        return json({})
      }
      default: return null
    }
  }

  const summary = row => ({ uri: row.uri, url: webUrl(row.uri), cid: row.cid, author: { did: row.author.did, handle: row.author.handle },
    text: row.value.text, created_at: row.value.createdAt, reply_to: row.value.reply?.parent.uri ?? null, likes: row.likes, reposts: row.reposts })

  async function control(request, url) {
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /_test': return json({ company: { handle: company.handle, did: company.did, app_password: APP_PASSWORD, server: PDS },
        release_feed: FEED, release_url: RELEASE, rules_url: RULES, faults, records: records.size, calls: log.length, unserved: log.filter(entry => !entry.served).length })
      case 'GET /_test/records': return json({ items: [...records.values()].map(summary) })
      case 'GET /_test/log': return json({ items: log })
      case 'POST /_test/posts': {
        // Someone else posts: a reader replying to the company's post, or a member posting a hand-off by hand.
        if (typeof body.author !== 'string' || typeof body.text !== 'string') return json({ error: 'Send author (a handle) and text.' }, 400)
        const who = person(body.author)
        if (who === company) return json({ error: 'The company account posts through Stump.' }, 400)
        const parent = body.reply_to ? strongRef(body.reply_to) : null
        if (body.reply_to && !parent) return json({ error: `No post at ${body.reply_to}.` }, 404)
        const record = { $type: POST, text: body.text, createdAt: new Date().toISOString(), langs: ['en'],
          ...(parent ? { reply: { root: parent.root, parent: { uri: parent.uri, cid: parent.cid } } } : {}) }
        return json(summary(store(who, record)), 201)
      }
      case 'POST /_test/engagement': {
        // People like or repost a post: the counts the AppView reports for it from now on.
        const row = records.get(strongRef(body.uri)?.uri)
        if (!row) return json({ error: `No post at ${body.uri}.` }, 404)
        for (const key of ['likes', 'reposts']) if (Number.isSafeInteger(body[key]) && body[key] >= 0) row[key] = body[key]
        return json(summary(row))
      }
      case 'POST /_test/faults': {
        for (const [key, allowed] of [['create', ['lose_ack', 'reject', null]], ['read', ['missing', null]]]) {
          if (Object.hasOwn(body, key)) {
            if (!allowed.includes(body[key])) return json({ error: `${key} takes ${allowed.map(String).join(', ')}.` }, 400)
            faults[key] = body[key]
          }
        }
        return json({ faults })
      }
      case 'POST /_test/pages': {
        if (typeof body.url !== 'string' || typeof body.body !== 'string') return json({ error: 'Send url and body.' }, 400)
        const page = new URL(body.url)
        pages.set(page.origin + page.pathname + page.search, { type: body.type ?? 'text/html; charset=utf-8', body: body.body })
        return json({ url: page.href }, 201)
      }
      default: return json({ error: 'Unknown test control. GET /_test lists what this network serves.' }, 404)
    }
  }

  async function handle(request) {
    const url = new URL(request.url), edge = request.headers.get(ORIGIN_HEADER)
    if (!edge && url.pathname.startsWith('/_test')) return control(request, url)
    const origin = edge ?? url.origin
    const answer = await network(request, origin, url).catch(error => xrpcError(400, 'InvalidRequest', error.message))
    const response = answer ?? new Response(`This test network does not serve ${origin}${url.pathname}.`, { status: 502 })
    log.push({ at: new Date().toISOString(), method: request.method, origin, path: url.pathname, status: response.status, served: answer !== null })
    return response
  }
  return { handle, records, log, faults, company, pages }
}

/** Serve the network on loopback; resolves with its origin and a close(). */
export async function serveTestNetwork({ port = 0, ...options } = {}) {
  const net = testNetwork(options)
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: Object.entries(req.headers).flatMap(([key, value]) => [value].flat().map(v => [key, v])), body })
    const response = await net.handle(request)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  return { ...net, origin, close: () => new Promise(resolve => server.close(resolve)) }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // rer dev refuses to start beside a listener working in the checkout, so this one works elsewhere.
  process.chdir(tmpdir())
  const at = process.argv.indexOf('--port')
  const served = await serveTestNetwork({ port: at > 0 ? Number(process.argv[at + 1]) : 0 })
  console.log(`STUMP_NETWORK_EDGE=${served.origin}`)
  console.log(`Bluesky handle ${served.company.handle}, app password ${APP_PASSWORD}; release feed ${FEED}; posting rules ${RULES}`)
  console.log(`Records: ${served.origin}/_test/records · calls: ${served.origin}/_test/log · Ctrl-C stops it`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => served.close().then(() => process.exit(0)))
}
