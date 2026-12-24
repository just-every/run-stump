// A fresh Stump from the production build (`pnpm run build` first), run in
// Miniflare on its own migrated D1, for tests through its public doors. People
// sign in as they do in production: the owner with the setup token, everyone
// else through the email link their invitation sends. The only fake is the
// mail provider at the network edge, which keeps each message it is given.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unstable_splitSqlQuery } from 'wrangler'
import { claimKeys, signClaim } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { ownerSigninDigest } from '../../src/modules/operator-auth/owner-signin-grant.mjs'

const require = createRequire(import.meta.resolve('wrangler/package.json'))
const { Miniflare, convertV4MiniflareOptions, Log, LogLevel } = require('miniflare')
const { Agent, request: navigate } = require('undici')
const root = new URL('../../', import.meta.url).pathname
const secret = () => randomBytes(32).toString('hex')

/** A time as an approval words it for the owner, on the zone's own clock: "Tue 19 Jan 2027, 09:00 (UTC)". */
export function wallTime(at, zone) {
  const form = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const part = Object.fromEntries(form.formatToParts(new Date(at)).map(({ type, value }) => [type, value]))
  return `${part.weekday} ${part.day} ${part.month} ${part.year}, ${part.hour}:${part.minute}${part.second === '00' ? '' : `:${part.second}`} (${zone})`
}

/** `bindings` adds Worker bindings; `edge(request)` is the network edge: it answers an outbound request with a Response, or null to leave it undeclared (502); `db` is the installation's D1 for seeding what other lanes write; `checkout` serves another checkout's build; `clock()` optionally supplies a test time for sequential requests. */
export async function stump({ bindings = {}, edge = null, signedOwner = false, checkout = root, clock = null, restartable = false } = {}) {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve))
  const directory = await mkdtemp(join(tmpdir(), 'stump-test-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' })
  const cert = await readFile(join(directory, 'cert.pem'), 'utf8'), origin = `https://127.0.0.1:${port}`, mail = []
  const setupToken = secret()
  const workerBindings = { AUTH_ORIGIN: origin, AUTH_LOCAL: 'false', OWNER_EMAIL: 'synthetic-stump-owner@example.com', SESSION_SECRET: secret(), INSTALLATION_KEY: secret(), SETUP_TOKEN: setupToken,
    MAIL_PROVIDER: 'sendgrid', MAIL_API_KEY: 'synthetic-stump-1', MAIL_FROM: 'synthetic-stump-2@example.com', ...(typeof bindings === 'function' ? bindings(origin) : bindings) }
  const keys = signedOwner ? signedOwner.keys ?? await claimKeys() : null
  const installationId = signedOwner?.installationId ?? randomUUID()
  const issuer = signedOwner?.issuer ?? origin
  if (keys) Object.assign(workerBindings, {
    RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys.publicKeys),
  })
  // Wrap the built Worker only in this fixture, keeping the test clock out of the application.
  const clockModule = server => ({ type: 'ESModule', path: join(server, 'test-clock.js'), contents: `
    import worker from './index.js'
    // Counts the statements each request sends the database, a batch's one by one, as the platform's limit may. They stay the platform's own objects.
    const counted = env => {
      let statements = 0
      const watch = statement => {
        const { bind, ...reads } = Object.fromEntries(['bind', 'first', 'all', 'run', 'raw'].map(name => [name, statement[name].bind(statement)]))
        for (const [name, read] of Object.entries(reads)) statement[name] = (...args) => { statements++; return read(...args) }
        statement.bind = (...values) => watch(bind(...values))
        return statement
      }
      return { count: () => statements, env: { ...env, DB: { prepare: sql => watch(env.DB.prepare(sql)), batch: all => { statements += all.length; return env.DB.batch(all) } } } }
    }
    export default { ...worker, async fetch(request, env, context) {
      const time = request.headers.get('stump-test-time')
      if (time === null) return worker.fetch(request, env, context)
      const realNow = Date.now
      Date.now = () => Number(time)
      const store = counted(env)
      try {
        const answer = await worker.fetch(request, store.env, context), response = new Response(answer.body, answer)
        response.headers.set('stump-test-statements', String(store.count()))
        return response
      }
      finally { Date.now = realNow }
    }, async scheduled(controller, env, context) {
      const realNow = Date.now
      Date.now = () => controller.scheduledTime
      try { return await worker.scheduled(controller, env, context) }
      finally { Date.now = realNow }
    } }
  ` })
  const clockHeader = () => {
    const time = clock?.()
    return time === undefined ? {} : { 'stump-test-time': String(time) }
  }
  let db
  const database = `stump-test-${randomUUID()}`
  const optionsFor = async (build, changed = {}) => {
    const server = join(build, 'dist/server')
    return convertV4MiniflareOptions({
      ...(restartable ? { resourcePersistencePath: join(directory, 'storage') } : {}),
      https: true, httpsKey: await readFile(join(directory, 'key.pem'), 'utf8'), httpsCert: cert, host: '127.0.0.1', port,
      modules: [...(clock ? [clockModule(server)] : []), { type: 'ESModule', path: join(server, 'index.js') }, ...(await readdir(join(server, 'assets'))).filter(name => name.endsWith('.js')).map(name => ({ type: 'ESModule', path: join(server, 'assets', name) }))],
      modulesRoot: server, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'], d1Databases: { DB: database },
      assets: { directory: join(build, 'dist/client'), binding: 'ASSETS', run_worker_first: true, routerConfig: { has_user_worker: true } },
      bindings: Object.fromEntries(Object.entries({ ...workerBindings, ...changed }).filter(([, value]) => value !== undefined)),
      log: new Log(LogLevel.ERROR),
      async outboundService(request) {
        const faked = edge ? await edge(request) : null
        if (faked) return faked
        if (request.url !== 'https://api.sendgrid.com/v3/mail/send') return new Response('Undeclared network request', { status: 502 })
        mail.push(await request.json())
        return new Response(null, { status: 202, headers: { 'x-message-id': `synthetic-stump-${mail.length}` } })
      },
    })
  }
  const options = await optionsFor(checkout)
  let worker = new Miniflare(options)
  try {
    db = await worker.getD1Database('DB')
    for (const name of (await readdir(join(checkout, 'migrations/core'))).filter(file => file.endsWith('.sql')).sort()) {
      await db.batch(unstable_splitSqlQuery(await readFile(join(checkout, 'migrations/core', name), 'utf8')).map(sql => db.prepare(sql)))
    }
    await worker.ready
  } catch (error) { await worker.dispose(); await rm(directory, { recursive: true, force: true }); throw error }

  const dispatcher = new Agent({ connect: { ca: cert } }), sessions = new Map()
  async function request(who, path, init = {}) {
    const jar = sessions.get(who) ?? new Map()
    const response = await fetch(origin + path, { dispatcher, redirect: 'manual', ...init, headers: { origin, cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
      ...(typeof init.body === 'string' ? { 'content-type': init.type ?? 'application/json' } : {}), ...clockHeader(), ...init.headers } })
    for (const cookie of response.headers.getSetCookie()) { const [pair] = cookie.split(';'); const at = pair.indexOf('='); jar.set(pair.slice(0, at), pair.slice(at + 1)) }
    sessions.set(who, jar)
    return response
  }
  async function json(who, path, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await request(who, path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  const sentTo = email => mail.filter(message => message.personalizations?.some(item => item.to?.some(to => to.email === email)))
  /** Signs in through the newest sign-in or invitation link mailed to this address; 303 means signed in. */
  async function signIn(who, email, confirm = async body => (await request(who, '/auth/confirm', { method: 'POST', body: JSON.stringify(body) })).status) {
    const text = sentTo(email).at(-1)?.content?.map(part => part.value).join('\n') ?? ''
    const token = text.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
    if (!token) return 0
    return confirm({ token })
  }
  const action = (who, tool, args) => json(who, `/app/api/actions/${tool}`, args)
  async function mcp(token, name, args, requestState) {
    const response = await fetch(origin + '/mcp', { dispatcher, method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28', 'mcp-method': name ? 'tools/call' : 'tools/list', ...(name ? { 'mcp-name': name } : {}), ...clockHeader() },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: name ? 'tools/call' : 'tools/list', params: { requestState, ...(name ? { name, arguments: { idempotency_key: randomUUID(), ...args } } : {}), _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }) })
    const body = await response.json().catch(() => null)
    return { status: response.status, result: body?.result, rpcError: body?.error, error: body?.result?._meta?.['com.runeditrun/error'] ?? null }
  }
  async function claimOwner() {
    if (!keys) return request('owner', '/auth/bootstrap', { method: 'POST', body: JSON.stringify({ token: setupToken, displayName: 'Synthetic Owner' }) })
    const iat = Math.floor(Date.now() / 1000), email = workerBindings.OWNER_EMAIL
    const token = issuer === origin ? await signClaim(keys, { origin, installationId, email, now: Date.now() })
      : await signJws(keys.privateKey, keys.kid, 'rer-owner-claim+jwt', { v: 1, iss: issuer, aud: origin, installationId, email, jti: randomUUID(), iat, exp: iat + 300 })
    return request('owner', '/auth/owner-claim', { method: 'POST', type: 'application/x-www-form-urlencoded', body: new URLSearchParams({ token }).toString() })
  }
  /** The owner opens this installation from their Business (`signedOwner.issuer`): its one-time row, then the browser's two form posts. */
  async function openFromBusiness(who, ownerId, { signed = true } = {}) {
    const id = `business_open:${randomUUID()}`, token = randomBytes(32).toString('base64url'), now = Date.now(), iat = Math.floor(now / 1000)
    await db.prepare(`INSERT INTO oa_business_opens(id,token_hash,operator_id,operator_version,created_at,expires_at,issuer_origin,tool_origin)
      SELECT ?,?,o.id,o.version,?,?,?,? FROM oa_operators o JOIN oa_bootstrap b ON b.singleton=1 AND b.claim_id=o.id`)
      .bind(id, await ownerSigninDigest(token), now, now + 60_000, issuer, origin).run()
    const statement = signed ? { signed: await signJws(keys.privateKey, keys.kid, 'rer-business-open+jwt',
      { v: 1, iss: issuer, aud: origin, installationId, sub: ownerId, jti: id, iat, exp: iat + 60 }) } : {}
    // A form a browser submits is a navigation, which fetch cannot say of itself.
    const post = async (path, from, fields) => {
      const jar = sessions.get(who) ?? new Map()
      const { statusCode, headers, body } = await navigate(origin + path, { dispatcher, method: 'POST', body: new URLSearchParams({ ...fields, ...statement }).toString(),
        headers: { origin: from, cookie: [...jar].map(pair => pair.join('=')).join('; '), 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })
      await body.dump()
      for (const cookie of [headers['set-cookie'] ?? []].flat()) { const [pair] = cookie.split(';'), at = pair.indexOf('='); jar.set(pair.slice(0, at), pair.slice(at + 1)) }
      sessions.set(who, jar)
      return statusCode
    }
    const begun = await post('/auth/business-open', issuer, { token })
    return begun === 200 ? post('/auth/owner-signin', origin, { businessOpen: id }) : begun
  }

  let ownerReady = null
  /** The installation owner: claimed once with the setup token, then Base's first run confirmed. */
  function owner() {
    ownerReady ??= (async () => {
      const claimed = await claimOwner()
      if (claimed.status !== 303) throw new Error(`Owner bootstrap answered ${claimed.status}`)
      await request('owner', '/setup', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'confirm=yes' })
    })()
    return ownerReady.then(async () => (await json('owner', '/app/api/me')).body.person)
  }
  const browserCookies = who => [...(sessions.get(who) ?? [])].map(([name, value]) => ({ name, value, url: origin, httpOnly: true, secure: true }))
  return { origin, get db() { return db }, request, json, signIn, action, mcp, owner, claimOwner, openFromBusiness, sentTo, browserCookies, email: label => `synthetic-stump-${label}-${randomUUID().slice(0, 8)}@example.com`,
    async scheduled(at) { return (await worker.getWorker()).scheduled({ scheduledTime: new Date(at), cron: '* * * * *' }) },
    /** Restarts on the same storage; `changed` replaces or (with undefined) drops bindings for this run only. */
    async restart(build = checkout, changed) {
      if (!restartable) throw new Error('Restart requires disposable persistent storage')
      await worker.dispose()
      worker = new Miniflare(build === checkout && !changed ? options : await optionsFor(build, changed))
      db = await worker.getD1Database('DB')
      await worker.ready
    },
    async stop() { await dispatcher.close(); await worker.dispose(); await rm(directory, { recursive: true, force: true }) } }
}
