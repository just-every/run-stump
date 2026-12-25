import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'

const tool = 'stump.links.manage'
const unknown = '000000000000'
let app, outbound = 0

before(async () => {
  app = await stump({ edge: () => { outbound++; return null } })
  await app.owner()
  await asOwner({ action: 'set_rules', own_domains: ['example.com'], mediums: { published: 'social', handoff: 'community' } })
})
after(() => app?.stop())

async function asOwner(args) {
  const response = await app.action('owner', tool, args)
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body.result
}

async function tag(text) {
  return (await asOwner({ action: 'preview', text, route: 'published', source: 'bluesky', campaign: 'launch', content: 'item-1' })).links[0].tagged
}

const visit = (path, agent = 'Mozilla/5.0', method = 'GET') => app.request('visitor', path, { method, headers: { 'user-agent': agent, cookie: 'noise=synthetic-visitor' } })

test('a branded link redirects cookie-free, counts previews separately, and keeps destination edits', async () => {
  const first = await tag('https://example.com/signup?plan=starter#details')
  const second = await tag('https://docs.example.com/get-started')
  const created = await asOwner({ action: 'shorten', destination: first })
  const short = new URL(created.short_url)
  assert.equal(short.origin, app.origin)
  assert.equal(short.pathname, `/s/${created.code}`)
  assert.deepEqual([created.clicks, created.preview_hits], [0, 0])

  const outboundBefore = outbound
  async function redirects(destination, agent, method) {
    const response = await visit(short.pathname, agent, method)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), destination)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(response.headers.getSetCookie(), [])
    assert.equal(await response.text(), '')
  }
  async function totals() {
    const { items } = await asOwner({ action: 'short_links' })
    const item = items.find(item => item.code === created.code)
    assert.deepEqual(Object.keys(item).sort(), ['clicks', 'code', 'destination', 'preview_hits', 'short_url'])
    return [item.clicks, item.preview_hits]
  }

  await redirects(first)
  assert.deepEqual(await totals(), [1, 0])
  await redirects(first, 'Mozilla/5.0', 'HEAD')
  assert.deepEqual(await totals(), [1, 0])
  for (const agent of ['Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0', 'LinkedInBot/1.0', 'Discordbot/2.0', 'facebookexternalhit/1.1']) {
    await redirects(first, agent)
  }
  await redirects(first, 'TelegramBot (like TwitterBot)', 'HEAD')
  assert.deepEqual(await totals(), [1, 6])

  const changed = await asOwner({ action: 'change_destination', short_code: created.code, destination: second })
  assert.equal(changed.revision, 2)
  await redirects(second)
  assert.deepEqual(await totals(), [2, 6])
  const { items } = await asOwner({ action: 'short_link_history', short_code: created.code })
  const owner = await app.owner()
  assert.deepEqual(items.map(item => [item.revision, item.destination, item.person_id, item.agent_id]), [[2, second, owner.id, null], [1, first, owner.id, null]])
  assert.ok(items.every(item => Number.isFinite(Date.parse(item.changed_at))))

  for (const path of [`/s/${unknown}`, '/s/bad.code', '/s', `${short.pathname}/extra`]) {
    const response = await visit(path)
    assert.equal(response.status, 404)
    assert.deepEqual(response.headers.getSetCookie(), [])
    assert.equal(response.headers.get('location'), null)
  }
  const rejected = await visit(short.pathname, 'Mozilla/5.0', 'POST')
  assert.equal(rejected.status, 405)
  assert.equal(rejected.headers.get('allow'), 'GET, HEAD')
  assert.deepEqual(await totals(), [2, 6])
  assert.equal(outbound, outboundBefore)
})

test('both management doors enforce company scope and MCP records destination edits under live policy', async () => {
  const destination = await tag('https://example.com/pricing')
  const second = await tag('https://example.com/plans')
  const edit = { action: 'change_destination', short_code: unknown, destination: second }
  assert.equal((await app.action('owner', tool, edit)).body.code, 'not_found')
  assert.equal((await app.action('visitor', tool, { action: 'short_links' })).status, 401)

  for (const url of ['https://example.net/?utm_source=x&utm_medium=social&utm_content=item', 'https://example.com/', 'javascript:alert(1)', 'https://example.com@elsewhere.net/']) {
    const response = await app.action('owner', tool, { action: 'shorten', destination: url })
    assert.deepEqual([response.status, response.body.code, response.body.field], [400, 'invalid_arguments', 'destination'])
  }

  const viewerEmail = app.email('viewer')
  await app.action('owner', 'stump.team.manage', { action: 'invite', email: viewerEmail, display_name: 'Synthetic Viewer', role: 'viewer', connection: 'employee' })
  assert.equal(await app.signIn('viewer', viewerEmail), 303)
  assert.equal((await app.action('viewer', tool, { action: 'shorten', destination })).status, 403)
  assert.equal((await app.action('viewer', tool, edit)).status, 403)
  assert.equal((await app.action('viewer', tool, { action: 'short_links' })).status, 403)

  const owner = await app.owner()
  const issued = await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic link agent' })
  assert.equal(issued.status, 201)
  const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true } }
  const allow = { id: 'allow', class: '*', do: 'autonomous' }
  const live = { id: 'hold-live', class: 'live', do: 'blocked' }
  const put = rules => app.json('owner', '/agents/api/policy', { document: { ...policy, rules } }, 'PUT')
  assert.equal((await put([live, allow])).status, 200)
  const call = args => app.mcp(issued.body.token, tool, args)
  const created = await call({ action: 'shorten', destination })
  assert.ok(!created.result.isError, created.error?.code)
  const link = created.result.structuredContent

  const change = { ...edit, short_code: link.code }
  const denied = await call(change)
  assert.equal(denied.error?.code, 'policy_blocked')
  const path = new URL(link.short_url).pathname
  assert.equal((await visit(path)).headers.get('location'), destination)
  assert.equal((await put([allow])).status, 200)
  const changed = await call(change)
  assert.ok(!changed.result.isError, changed.error?.code)
  assert.equal((await visit(path, 'Twitterbot')).headers.get('location'), second)

  const listed = await call({ action: 'short_links' })
  const current = listed.result.structuredContent.items.find(item => item.code === link.code)
  assert.deepEqual([current.destination, current.clicks, current.preview_hits], [second, 1, 1])
  const history = await call({ action: 'short_link_history', short_code: link.code })
  assert.deepEqual(history.result.structuredContent.items.map(row => [row.destination, row.person_id, row.agent_id]),
    [[second, owner.id, issued.body.client_id], [destination, owner.id, issued.body.client_id]])
})

test('with the tags switched off a short link follows its page on its own site, and switching them on names the planned posts they make too long', async () => {
  const mediums = { published: 'social', handoff: 'community' }, own = await app.owner()
  const first = await tag('https://example.com/rooms'), link = await asOwner({ action: 'shorten', destination: first })
  await asOwner({ action: 'set_rules', own_domains: [], mediums })
  const moved = first.replace('/rooms', '/rooms-new')
  assert.equal((await asOwner({ action: 'change_destination', short_code: link.code, destination: moved })).destination, moved)
  const elsewhere = await app.action('owner', tool, { action: 'change_destination', short_code: link.code, destination: moved.replace('example.com', 'example.net') })
  assert.deepEqual([elsewhere.status, elsewhere.body.field], [400, 'destination'])

  const plan = async (text, state = 'scheduled') => {
    const { id } = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: own.id, network: 'bluesky', text })).body.result
    await app.db.prepare("UPDATE stump_items SET state=?,scheduled_at=? WHERE id=?").bind(state, Date.now() + 86_400_000, id).run()
    return id
  }
  await plan('Short enough either way: https://example.com/rooms')
  const words = `${'The front desk sees which bookings move. '.repeat(5)}Read how: https://example.com/repairs-in-one-room`
  const long = [await plan(words), await plan(`Again. ${words}`, 'paused')]
  const rules = await asOwner({ action: 'set_rules', own_domains: ['example.com'], mediums })
  assert.deepEqual(rules.too_long.map(post => [post.item_id, post.limit, post.count > post.limit]), long.map(id => [id, 300, true]))
  assert.equal((await asOwner({ action: 'set_rules', own_domains: [], mediums })).too_long, undefined)
})
