import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const bioTool = 'stump.links.bio'
const shortTool = 'stump.links.manage'
const start = { kind: 'link', label: 'Get started', url: 'https://example.com/start?ref=one&utm_source=wrong&UTM_MEDIUM=wrong#details' }
const pricing = { kind: 'link', label: 'Pricing', url: 'https://example.com/pricing' }
const featured = { kind: 'post', label: 'Launch post', url: 'https://www.instagram.com/p/example/' }
const later = { kind: 'link', label: 'Monday news', url: 'https://example.com/monday' }
const pathFor = entry => `/s/${entry.code}`

test('company bio pages switch at the scheduled instant and shared redirects count by link and account', async t => {
  let outbound = 0
  const app = await stump({ clock: true, edge: () => { outbound++; return null } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const seedAccount = (id, network, person = null) => app.db.prepare(`INSERT INTO stump_accounts
    (id, network, handle, owner_kind, owner_person_id, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'connected', 0, 0)`).bind(id, network, id, person ? 'person' : 'company', person).run()
  await seedAccount('studio-instagram', 'instagram')
  await seedAccount('studio-x', 'x')
  await seedAccount('personal', 'instagram', owner.id)

  async function invite(role) {
    const email = app.email(role)
    assert.equal((await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: role, role, connection: 'employee' })).status, 200)
    assert.equal(await app.signIn(role, email), 303)
  }
  await invite('editor')
  await invite('viewer')
  assert.equal((await app.action('owner', shortTool, {
    action: 'set_rules', own_domains: ['example.com'], mediums: { published: 'referral', handoff: 'community' },
  })).status, 200)

  const call = args => app.action('editor', bioTool, args)
  async function result(args) {
    const response = await call(args)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.result
  }
  const get = account_id => result({ action: 'get', account_id })
  const input = (account_id, page_revision, header, entries, publish_at) => ({
    action: 'publish', account_id, page_revision, header, entries, publish_at,
  })
  const monday = '2037-12-07T09:00:00-05:00'
  const release = Date.parse(monday)
  assert.equal(new Date(release).getUTCDay(), 1)
  const visit = (path, { now = release, agent = 'Mozilla/5.0', method = 'GET' } = {}) =>
    app.request('visitor', path, { method, headers: { 'x-synthetic-stump-time': String(now), 'user-agent': agent, cookie: 'noise=synthetic-visitor' } })

  assert.deepEqual((await result({ action: 'list' })).accounts.map(account => account.id), ['studio-instagram', 'studio-x'])
  assert.equal((await app.action('visitor', bioTool, { action: 'list' })).status, 401)
  assert.equal((await app.action('viewer', bioTool, input('studio-instagram', 0, 'Forbidden', []))).status, 403)
  assert.equal((await call({ action: 'get', account_id: 'personal' })).status, 404)
  assert.equal((await call(input('personal', 0, 'Private', []))).status, 404)
  for (const path of ['/bio', '/bio/unknown', '/bio/personal', '/bio/%EF', '/bio/studio-instagram/extra']) {
    const missing = await visit(path)
    assert.equal(missing.status, 404)
    assert.deepEqual(missing.headers.getSetCookie(), [])
  }

  const outboundBefore = outbound
  const initial = await result(input('studio-instagram', 0, 'Studio <News>', [start, pricing, featured]))
  const instagramPath = new URL(initial.public_url).pathname
  assert.equal(new URL(initial.public_url).origin, app.origin)
  assert.equal(initial.scheduled, null)
  const [first, second, post] = initial.live.entries
  assert.deepEqual([first, second, post].map(entry => entry.label), ['Get started', 'Pricing', 'Launch post'])
  const initialPage = await visit(instagramPath, { now: release - 1 })
  assert.equal(initialPage.status, 200)
  assert.deepEqual(initialPage.headers.getSetCookie(), [])
  assert.equal(initialPage.headers.get('referrer-policy'), 'no-referrer')
  assert.match(initialPage.headers.get('content-security-policy'), /default-src 'none'/)
  const html = await initialPage.text()
  assert.match(html, /<h1>Studio &lt;News&gt;<\/h1>/)
  assert.ok(html.includes('Featured posts'))
  assert.deepEqual([...html.matchAll(/href="(\/s\/[0-9a-f]{12})"/g)].map(match => match[1]), [first, second, post].map(pathFor))
  assert.equal(await (await visit(instagramPath, { method: 'HEAD' })).text(), '')
  assert.equal((await visit(instagramPath, { method: 'POST' })).status, 405)

  async function redirected(entry, options) {
    const response = await visit(pathFor(entry), options)
    assert.equal(response.status, 302)
    assert.deepEqual(response.headers.getSetCookie(), [])
    return new URL(response.headers.get('location'))
  }
  const dest = await redirected(first)
  assert.equal(dest.origin + dest.pathname, 'https://example.com/start')
  assert.equal(dest.hash, '#details')
  assert.deepEqual(Object.fromEntries(dest.searchParams), { ref: 'one', utm_source: 'instagram', utm_medium: 'referral', utm_content: `bio-${first.code}` })
  await redirected(first, { agent: 'Slackbot-LinkExpanding 1.0' })
  await redirected(first, { method: 'HEAD' })
  const posted = await redirected(post, { agent: 'Twitterbot/1.0' })
  assert.equal(posted.origin, 'https://www.instagram.com')
  assert.equal(posted.searchParams.get('utm_source'), 'instagram')

  const firstSchedule = await result(input('studio-instagram', 1, 'Superseded', [later], monday))
  const discarded = firstSchedule.scheduled.entries[0]
  const scheduled = await result(input('studio-instagram', 2, 'Monday at the Studio', [pricing, start, later], monday))
  const [stillSecond, stillFirst, fresh] = scheduled.scheduled.entries
  assert.deepEqual([stillSecond.code, stillFirst.code], [second.code, first.code])
  assert.equal(scheduled.scheduled.publish_at, new Date(release).toISOString())
  assert.equal((await call(input('studio-instagram', 2, 'A stale edit', []))).status, 409)
  for (const impossible of ['2037-02-30T09:00:00-05:00', '2037-12-07T24:00Z']) {
    const rejected = await call(input('studio-instagram', 3, 'Impossible schedule', [], impossible))
    assert.deepEqual([rejected.status, rejected.body.field], [400, 'publish_at'])
  }
  assert.equal((await get('studio-instagram')).scheduled.publish_at, new Date(release).toISOString())
  assert.equal((await call(input('studio-instagram', 3, 'Bad URL', [{ ...featured, url: 'javascript:void(0)' }]))).status, 400)
  assert.equal((await call(input('studio-instagram', 3, 'A short-link loop', [{ ...featured, url: app.origin + pathFor(first) }]))).status, 400)

  assert.match(await (await visit(instagramPath, { now: release - 1 })).text(), /Studio &lt;News&gt;/)
  assert.equal((await visit(pathFor(fresh), { now: release - 1 })).status, 404)
  assert.equal((await visit(pathFor(discarded))).status, 404)
  const releasedPage = await (await visit(instagramPath)).text()
  assert.match(releasedPage, /Monday at the Studio/)
  assert.doesNotMatch(releasedPage, /Launch post|Superseded/)
  assert.deepEqual([...releasedPage.matchAll(/href="(\/s\/[0-9a-f]{12})"/g)].map(match => match[1]), [second, first, fresh].map(pathFor))
  await redirected(fresh)
  await redirected(fresh, { agent: 'LinkedInBot/1.0', method: 'HEAD' })

  const xPage = await result(input('studio-x', 0, 'Studio on X', [start], monday))
  const xLink = xPage.scheduled.entries[0]
  const xPath = new URL(xPage.public_url).pathname
  assert.equal(xPage.live, null)
  assert.equal((await visit(xPath, { now: release - 1 })).status, 404)
  assert.match(await (await visit(xPath)).text(), /Studio on X/)
  assert.notEqual(xLink.code, first.code)
  assert.equal((await redirected(xLink)).searchParams.get('utm_source'), 'x')
  assert.deepEqual((await get('studio-x')).scheduled.entries.map(({ clicks, preview_hits }) => [clicks, preview_hits]), [[1, 0]])
  const totals = await get('studio-instagram')
  assert.deepEqual(totals.live.entries.map(({ clicks, preview_hits }) => [clicks, preview_hits]), [[1, 1], [0, 0], [0, 1]])
  assert.deepEqual(totals.scheduled.entries.map(({ clicks, preview_hits }) => [clicks, preview_hits]), [[0, 0], [1, 1], [1, 1]])
  assert.equal((await app.action('editor', shortTool, { action: 'change_destination', short_code: first.code, destination: dest.href })).status, 404)
  const simultaneous = await Promise.all([
    call(input('studio-x', 1, 'First editor', [pricing])),
    call(input('studio-x', 1, 'Second editor', [later])),
  ])
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [200, 409])
  assert.equal((await get('studio-x')).scheduled, null)
  assert.equal((await visit(pathFor(xLink))).status, 404)
  assert.equal(outbound, outboundBefore)
})
