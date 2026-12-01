import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const GUIDE = 'https://www.producthunt.com/launch'
const launchTool = 'stump.launches.kit'
const kit = {
  product_url: 'https://brightwell.example/',
  logo_url: 'https://assets.example/logo.png',
  name: 'Brightwell',
  tagline: 'A quieter booking calendar',
  description: 'Organize appointments and reminders in one calendar.',
  gallery: [
    { url: 'https://assets.example/agenda.png', alt_text: 'Week of appointments in the agenda' },
    { url: 'https://assets.example/reminders.png', alt_text: 'The reminder settings screen' },
  ],
  topics: ['Productivity', 'Calendar'],
  maker_comment: 'We built Brightwell for small studios. What would you change?',
}

const ok = answer => {
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  return answer.body.result
}

async function invite(app, label) {
  const email = app.email(label.toLowerCase())
  const person = ok(await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: label, role: 'poster', connection: 'employee' }))
  assert.equal(await app.signIn(label, email), 303)
  return person
}

// The owner's company account is connected through the actual consent route, with X at the fixture edge.
async function companyAccount(app) {
  ok(await app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-id', client_secret: randomBytes(20).toString('hex') }))
  const start = ok(await app.action('owner', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' }))
  const state = new URL(start.consent_url).searchParams.get('state')
  const response = await app.request('owner', `/app/connected/x?${new URLSearchParams({ state, code: 'fixture' })}`)
  assert.equal(response.status, 303)
  const connection_id = new URL(response.headers.get('location'), app.origin).searchParams.get('connection')
  const connected = ok(await app.action('owner', 'stump.accounts.connect', { action: 'list', connection_id }))
  assert.equal(connected.connection.outcome.ok, true)
  return connected.connection.outcome.account_id
}

test('a Product Hunt kit reaches the named maker and the company drafts an announcement from the recorded launch', async t => {
  const app = await stump({ edge(request) {
    if (request.url === 'https://api.x.com/2/oauth2/token') return Response.json({
      token_type: 'bearer', expires_in: 7200, access_token: randomBytes(16).toString('hex'), refresh_token: randomBytes(16).toString('hex'), scope: 'tweet.read tweet.write users.read offline.access media.write',
    })
    if (request.url.startsWith('https://api.x.com/2/users/me')) return Response.json({
      data: { id: '1500000000000000001', username: 'brightwell', name: 'Brightwell', public_metrics: { followers_count: 10 } },
    })
    return null
  } })
  t.after(() => app.stop())

  await app.owner()
  const maker = await invite(app, 'Maya')
  const other = await invite(app, 'Priya')
  const account_id = await companyAccount(app)
  const prepare = (person_id, fields = {}) => app.action('owner', launchTool, { action: 'prepare', person_id, kit: { ...kit, ...fields } })

  const blockedMaker = await prepare(account_id)
  assert.equal(blockedMaker.body.code, 'act_refused')
  assert.equal(blockedMaker.body.source, GUIDE)
  assert.match(blockedMaker.body.reason, /personal account/)
  for (const fields of [
    { name: 'x'.repeat(41) }, { tagline: 'x'.repeat(61) }, { description: 'x'.repeat(501) }, { maker_comment: 'x'.repeat(5001) },
    { product_url: undefined }, { logo_url: undefined }, { logo_url: 'http://assets.example/logo.png' },
    { gallery: [{ url: 'https://assets.example/agenda.png', alt_text: '' }] },
    { gallery: [{ url: 'javascript:alert(1)', alt_text: 'An agenda' }] },
    { topics: ['Calendar', 'Productivity', 'Design', 'Business'] },
  ]) assert.equal((await prepare(maker.id, fields)).body.code, 'invalid_arguments', JSON.stringify(fields))

  for (const maker_comment of ['Please upvote us on Product Hunt.', 'Cast a vote to help Brightwell.', 'Vote on Product Hunt today.']) {
    const upvotes = await prepare(maker.id, { maker_comment })
    assert.equal(upvotes.body.code, 'act_refused')
    assert.equal(upvotes.body.rule, 'D-4')
    assert.equal(upvotes.body.source, GUIDE)
  }
  assert.equal(ok(await app.action('owner', 'stump.handoffs.manage', { action: 'queue' })).total, 0)

  assert.equal((await app.json('owner', '/agents/api/policy', { document: {
    schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true },
  } }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Launch assistant' })).body
  const call = await app.mcp(token, launchTool, { action: 'prepare', person_id: maker.id, kit, due_at: new Date(Date.now() + 86_400_000).toISOString() })
  assert.equal(call.error, null, JSON.stringify(call.error))
  const handoff = call.result.structuredContent, handoff_id = handoff.id
  assert.deepEqual(handoff.launch_kit, kit)
  assert.equal(handoff.person_id, maker.id)
  assert.equal(handoff.person_name, 'Maya')
  assert.equal(handoff.state, 'open')
  assert.equal(handoff.venue.platform, 'producthunt')
  assert.deepEqual(call.result._meta['com.runeditrun/decision'].classes.find(entry => entry.class === 'gated')?.facts,
    { measure: 1, provider: 'Product Hunt', step: 'a maker schedules the launch' })
  assert.deepEqual(ok(await app.action('Maya', 'stump.handoffs.manage', { action: 'queue' })).items.map(item => item.id), [handoff_id])
  assert.equal(ok(await app.action('Priya', 'stump.handoffs.manage', { action: 'queue' })).total, 0)
  assert.equal((await app.action('Priya', 'stump.handoffs.manage', { action: 'get', handoff_id })).body.code, 'not_found')
  assert.equal((await app.request('Maya', `/app/handoffs/${handoff_id}`)).status, 200)

  const edit = { action: 'edit', handoff_id, expected_revision: handoff.revision, kit: { ...kit, tagline: 'A calendar for small studios', description: 'b'.repeat(500) } }
  assert.deepEqual(ok(await app.action('Maya', launchTool, edit)).launch_kit, edit.kit)
  assert.equal((await app.action('Maya', launchTool, edit)).body.code, 'revision_conflict')

  const announce = args => app.action('owner', launchTool, { action: 'announcement', handoff_id, account_id, ...args })
  assert.equal((await announce()).body.code, 'handoff_not_open')

  const record = (who, url) => app.action(who, 'stump.handoffs.check_link', { action: 'record', handoff_id, url })
  const launch = 'https://www.producthunt.com/products/brightwell/launches/brightwell'
  assert.equal((await record('owner', launch)).body.code, 'forbidden')
  assert.equal((await record(other.display_name, launch)).body.code, 'not_found')
  for (const url of ['https://www.producthunt.com/@maya', 'https://www.producthunt.com/products/brightwell',
    'https://producthunt.com.example/posts/brightwell', 'https://www.producthunt.com/posts/brightwell/edit']) {
    assert.equal((await record('Maya', url)).body.code, 'link_not_on_venue', url)
  }
  const outcome = ok(await record('Maya', launch.replace('www.', '') + '/?utm_source=test#comments'))
  assert.equal(outcome.url, launch)
  assert.equal(outcome.confirmation, 'person')
  assert.equal(ok(await record('Maya', launch)).repeated, true)
  assert.equal((await record('Maya', 'https://www.producthunt.com/posts/other')).body.code, 'link_conflict')
  const saved = ok(await app.action('Maya', 'stump.handoffs.manage', { action: 'get', handoff_id }))
  assert.equal(saved.state, 'posted')
  assert.equal(saved.url, launch)
  assert.equal(saved.ledger_id, outcome.ledger_id)

  const blockedAnnouncement = await announce({ text: 'Please vote for us on Product Hunt.' })
  assert.equal(blockedAnnouncement.body.code, 'act_refused')
  assert.equal(blockedAnnouncement.body.source, GUIDE)
  assert.equal(ok(await app.action('owner', 'stump.drafts.revise', { action: 'list' })).total, 0)

  const draft = ok(await announce({ text: 'Come see Brightwell on Product Hunt.' }))
  const revise = args => app.action('owner', 'stump.drafts.revise', { item_id: draft.id, ...args })
  const item = ok(await revise({ action: 'get' }))
  assert.equal(item.state, 'draft')
  assert.equal(item.account_id, account_id)
  assert.equal(item.text, `Come see Brightwell on Product Hunt.\n\n${launch}`)
  assert.equal(ok(await revise({ action: 'mark_ready' })).state, 'ready')

  ok(await revise({ action: 'save', text: `See the launch. ${launch} https://www.producthunt.com/posts/another-product` }))
  assert.ok((await revise({ action: 'mark_ready' })).body.flags.some(flag => flag.code === 'launch_link_conflict'))

  ok(await revise({ action: 'save', text: 'Please upvote Brightwell on Product Hunt.' }))
  const ready = await revise({ action: 'mark_ready' })
  assert.equal(ready.body.code, 'checks_failed')
  assert.ok(ready.body.flags.some(flag => flag.code === 'vote_request' && flag.source === GUIDE))
  assert.ok(ready.body.flags.some(flag => flag.code === 'launch_link_missing'))

  const legacy = ok(await prepare(maker.id))
  const legacyUrl = 'https://www.producthunt.com/posts/brightwell'
  const legacyRecord = ok(await app.action('Maya', 'stump.handoffs.check_link', { action: 'record', handoff_id: legacy.id, url: legacyUrl }))
  assert.equal(legacyRecord.url, legacyUrl)
})

test('the Product Hunt API confirms the public launch, rejects missing or future launches and records only one ledger entry', async t => {
  const launch = 'https://www.producthunt.com/products/brightwell/launches/brightwell-calendar'
  const checked = []
  const app = await stump({ bindings: { STUMP_PRODUCT_HUNT_TOKEN: randomBytes(16).toString('hex') }, async edge(request) {
    if (request.url !== 'https://api.producthunt.com/v2/api/graphql') return null
    assert.equal(request.method, 'POST')
    assert.ok(request.headers.get('authorization')?.startsWith('Bearer '))
    const { query, variables: { slug } } = await request.json()
    assert.match(query, /post\(slug: \$slug\)/)
    checked.push(slug)
    if (slug === 'missing') return Response.json({ data: { post: null } })
    if (slug === 'unavailable') return new Response(null, { status: 503 })
    const url = slug === 'upcoming' ? 'https://www.producthunt.com/posts/upcoming' : launch
    return Response.json({ data: { post: {
      slug, id: '12345', url, scheduledAt: slug === 'upcoming' ? '2099-01-01T00:01:00Z' : '2026-11-01T08:01:00Z',
    } } })
  } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const handoff = ok(await app.action('owner', launchTool, { action: 'prepare', person_id: owner.id, kit }))
  const record = url => app.action('owner', 'stump.handoffs.check_link', { action: 'record', handoff_id: handoff.id, url })
  assert.equal((await record('https://www.producthunt.com/@brightwell')).body.code, 'link_not_on_venue')
  assert.deepEqual(checked, [])
  assert.equal((await record('https://www.producthunt.com/posts/missing')).body.code, 'post_not_found')
  assert.equal((await record('https://www.producthunt.com/posts/upcoming')).body.code, 'post_not_found')
  assert.equal((await record('https://www.producthunt.com/posts/unavailable')).body.code, 'link_check_failed')
  assert.equal((await record(launch.replace('/products/brightwell/', '/products/wrong-product/'))).body.code, 'post_not_found')
  assert.equal(ok(await app.action('owner', 'stump.handoffs.manage', { action: 'get', handoff_id: handoff.id })).state, 'open')
  assert.equal(ok(await app.action('owner', 'stump.ledger.search', { action: 'search' })).total, 0)

  const queryLink = 'https://www.producthunt.com/products/brightwell?launch=brightwell-calendar&utm_source=test'
  const attempts = await Promise.all([record(queryLink), record(queryLink)])
  const result = ok(attempts.find(attempt => attempt.status === 200))
  assert.equal(result.url, launch)
  assert.equal(result.confirmation, 'network')
  assert.ok(attempts.every(attempt => attempt.status === 200 || attempt.body.code === 'revision_conflict'))
  const ledger = ok(await app.action('owner', 'stump.ledger.search', { action: 'search' }))
  assert.equal(ledger.total, 1)
  assert.equal(ledger.items[0].id, result.ledger_id)
  assert.equal(ledger.items[0].network_id, '12345')
  assert.equal(ledger.items[0].url, launch)
  const reads = checked.length
  assert.equal(ok(await record('https://www.producthunt.com/posts/brightwell-calendar')).repeated, true)
  assert.equal(checked.length, reads)
})
