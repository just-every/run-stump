import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'

// The company's AI provider and a changelog page, faked at the network edge in
// their published shapes. Everything else runs through Stump's own doors.
const AI = 'https://ai.synthetic-stump.example'
const CHANGELOG = 'https://brightwell.example/changelog/3-2'
const RSS = 'https://brightwell.example/changelog.xml'
const ATOM = 'https://brightwell.example/updates.atom'
const RSS_RELEASE = 'https://brightwell.example/releases/3-3'
// A changelog web page that links its own feed, as a marketer pastes it.
const NEWS = 'https://brightwell.example/news'
const ATOM_RELEASE = 'https://brightwell.example/releases/3-4'
let rssBody = 'Booking patterns can repeat weekly.'
let rssNote = 'Release notes'
let feedTag = '"1"'
let conditionalPolls = 0
const sent = []
let aiDown = false
async function edge(request) {
  if (request.url === `${AI}/v1/chat/completions`) {
    if (aiDown) return new Response('{}', { status: 503 })
    // A key the provider does not know is refused in OpenAI's own shape, quoting it.
    if (/wrong/.test(request.headers.get('authorization') ?? '')) return Response.json({ error: { message: `Incorrect API key provided: ${request.headers.get('authorization').slice(7)}.`, type: 'invalid_request_error', code: 'invalid_api_key' } }, { status: 401 })
    const body = await request.json(), brief = JSON.parse(body.messages.at(-1).content)
    sent.push(brief)
    const content = JSON.stringify({ text: `Recurring bookings are here: set a pattern once and every visit books itself. ${brief.source?.url ?? ''}`.trim() })
    return Response.json({ object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content } }], usage: { prompt_tokens: 90, completion_tokens: 20, cost: 0.0003 } })
  }
  if (request.url === RSS) {
    if (request.headers.get('if-none-match') === feedTag) {
      conditionalPolls++
      return new Response(null, { status: 304, headers: { etag: feedTag } })
    }
    return new Response(`<rss version="2.0"><channel><title>Brightwell changelog</title><description>${rssNote}</description>
      <item><guid isPermaLink="false">brightwell-3.3</guid><title>Brightwell 3.3</title><link>${RSS_RELEASE}</link><description>${rssBody}</description></item>
      </channel></rss>`, { headers: { 'content-type': 'application/rss+xml', etag: feedTag } })
  }
  if (request.url === ATOM) {
    return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Brightwell updates</title>
      <entry><id>urn:brightwell:3.4</id><title>Brightwell 3.4</title><link href="${ATOM_RELEASE}"/>
      <updated>2026-09-01T12:00:00Z</updated><content>Calendar view added.</content></entry></feed>`,
    { headers: { 'content-type': 'application/atom+xml' } })
  }
  if (request.url === 'https://api.x.com/2/oauth2/token') return Response.json({ token_type: 'bearer', expires_in: 7200, access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', scope: 'tweet.read tweet.write users.read offline.access media.write' })
  if (request.url.split('?')[0] === 'https://api.x.com/2/users/me') return Response.json({ data: { id: '1500000000000000001', username: 'brightwell', name: 'Brightwell' } })
  if (request.url === NEWS) return new Response(`<html><head><link rel="alternate" type="application/atom+xml" href="/updates.atom"></head><body>News</body></html>`, { headers: { 'content-type': 'text/html' } })
  if (request.url === CHANGELOG) return new Response('<html><head><title>3.2</title></head><body><main><h1>Brightwell 3.2</h1><p>Recurring bookings: set a pattern once.</p></main></body></html>', { headers: { 'content-type': 'text/html' } })
  return null
}

let app, records
before(async () => { app = await stump({ bindings: { AI_ENABLED: 'true', AI_BASE_URL: `${AI}/v1`, AI_API_KEY: `synthetic-stump-${Date.now()}`, AI_MODEL: 'synthetic-stump-model' }, edge }); records = await brand() })
after(() => app?.stop())

const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }

async function brand() {
  const owner = await app.owner()
  const product = ok(await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Brightwell', tone: 'plain, warm, exact' }))
  const claim = args => app.action('owner', 'stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id, ...args })
  const recurring = ok(await claim({ text: 'Recurring bookings', kind: 'allowed', proof: { url: CHANGELOG }, review_on: '2099-01-01' }))
  const stale = ok(await claim({ text: 'Reminders cut no-shows', kind: 'allowed', proof: 'https://brightwell.example/no-shows', review_on: '2020-01-01' }))
  ok(await claim({ text: 'SOC 2 certified', kind: 'banned', reason: 'audit not finished' }))
  return { owner, product, recurring, stale }
}

test('changelog feeds replay one release, and edits flag only drafts using the old version', async () => {
  const act = async (tool, args) => ok(await app.action('owner', `stump.${tool}`, args))
  const stack = (action, args = {}) => act('stack.connect', { action, ...args })
  assert.equal((await app.action('visitor', 'stump.stack.connect', { action: 'list_releases' })).status, 401)
  const blocked = await app.action('owner', 'stump.stack.connect', { action: 'connect_feed', feed_url: 'http://127.0.0.1/feed' })
  assert.equal(blocked.body.code, 'invalid_arguments')

  // A changelog page with no feed of its own is refused in plain words and nothing is saved.
  const page = await app.action('owner', 'stump.stack.connect', { action: 'connect_feed', feed_url: CHANGELOG })
  assert.equal(page.body.code, 'invalid_arguments')
  assert.match(page.body.reason, /web page, not an RSS or Atom feed/)
  assert.deepEqual((await stack('list_feeds')).items, [])

  const feed = await stack('connect_feed', { feed_url: RSS })
  assert.equal(feed.last_error, null)
  const [original] = (await stack('list_releases')).items
  assert.deepEqual([original.title, original.url, original.version, original.feed_title, original.notes], ['Brightwell 3.3', RSS_RELEASE, 1, 'Brightwell changelog', rssBody])
  const repoll = () => stack('refresh_feed', { feed_id: feed.id })
  assert.equal((await repoll()).changed, 0)
  assert.equal(conditionalPolls, 1)
  // Send the same entry in a changed feed document, so the replay reaches the entry upsert.
  rssNote = 'Product updates'
  feedTag = '"2"'
  assert.equal((await repoll()).changed, 0)
  assert.deepEqual((await stack('list_releases')).items, [original])

  // A page that links its feed connects that feed.
  assert.equal((await stack('connect_feed', { feed_url: NEWS })).url, ATOM)
  const atom = (await stack('list_releases')).items.find(release => release.url === ATOM_RELEASE)
  assert.deepEqual([atom.title, atom.version, atom.published_at], ['Brightwell 3.4', 1, '2026-09-01T12:00:00.000Z'])

  const { product } = records
  const draft = release_id => act('drafts.write', { action: 'from_source', release_id, targets: [{ network: 'bluesky', product_id: product.id }] })
  const old = await draft(original.id)
  assert.equal(old.source.version, 1)
  assert.ok(old.items[0].text.includes(RSS_RELEASE))
  assert.deepEqual(sent.at(-1).source, { url: RSS_RELEASE, title: original.title, text: rssBody })
  const other = await draft(atom.id)
  // Written by hand for a network with no account yet, a draft keeps its release as its source and links it.
  const byHand = await act('drafts.write', { action: 'create', format: 'post', network: 'mastodon', text: 'Calendar view is here.', release_id: atom.id, product_id: product.id })
  assert.equal(byHand.text, `Calendar view is here.\n\n${ATOM_RELEASE}`)
  assert.equal(byHand.sources[0].release_id, atom.id)
  assert.deepEqual(sent.at(-1).source, { url: ATOM_RELEASE, title: atom.title, text: 'Calendar view added.' })

  // Compose opens variants through the master action and shows them through the master preview.
  await act('setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-drafting-app', client_secret: 'synthetic-drafting-app-only' })
  const { consent_url } = await act('accounts.connect', { action: 'start', network: 'x', owner: 'company' })
  const state = new URL(consent_url).searchParams.get('state')
  const connected = await app.request('owner', `/app/connected/x?${new URLSearchParams({ state, code: 'synthetic-drafting-code' })}`)
  assert.equal(connected.status, 303)
  const consent = new URL(connected.headers.get('location'), app.origin).searchParams.get('connection')
  const { connection } = await act('accounts.connect', { action: 'list', connection_id: consent })
  assert.equal(connection.outcome.ok, true, connection.outcome.code)
  const { items: [account] } = await act('drafts.preview', { action: 'targets' })
  const master = args => act('drafts.write', { action: 'master', account_ids: [account.id], text: 'See what shipped this week.', ...args })
  const oldMaster = await master({ release_id: original.id, campaign: 'patterns' })
  assert.equal(oldMaster.variants[0].campaign, 'patterns')
  assert.ok(oldMaster.variants[0].text.includes(RSS_RELEASE))
  const unrelated = await master({ source_url: RSS_RELEASE })
  assert.equal(oldMaster.variants[0].source_changed, false)

  rssBody = 'Booking patterns can repeat monthly.'
  feedTag = '"3"'
  assert.equal((await repoll()).changed, 1)
  assert.deepEqual((await stack('list_releases')).items.filter(release => release.url === RSS_RELEASE), [{ ...original, version: 2, notes: rssBody }])
  const fresh = await draft(original.id)
  assert.equal(fresh.source.version, 2)
  assert.equal(sent.at(-1).source.text, rssBody)
  const freshMaster = await master({ release_id: original.id })
  const preview = made => act('drafts.preview', { action: 'master', master_id: made.master.id })
  for (const [made, changed] of [[oldMaster, true], [freshMaster, false], [unrelated, false]]) {
    const view = await preview(made)
    assert.equal(view.items[0].source_changed, changed)
    assert.equal(view.master.sources[0].url, RSS_RELEASE)
  }
  const { items } = await act('drafts.revise', { action: 'list' })
  assert.deepEqual(items.filter(item => item.source_changed).map(item => item.id).sort(), [old.items[0].id, oldMaster.variants[0].id].sort())
  for (const [made, changed] of [[old, true], [fresh, false], [other, false]]) {
    const item = await act('drafts.revise', { action: 'get', item_id: made.items[0].id })
    assert.equal(item.source_changed, changed)
  }
  await stack('disconnect_feed', { feed_id: feed.id })
  assert.deepEqual((await stack('list_releases')).items, [atom])
  assert.equal((await preview(oldMaster)).items[0].source_changed, true, 'disconnect keeps draft provenance')
  assert.equal((await stack('connect_feed', { feed_url: RSS })).id, feed.id, 'reconnect keeps the same source identity')
})

test('the claim check, disclosure and near-duplicate hold stop a draft the same way for a person and their agent', async () => {
  const { owner, product } = records
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const email = app.email('sam')
  const sam = ok(await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Sam', role: 'editor', connection: 'employee' }))
  assert.equal(await app.signIn('sam', email), 303)
  const agent = (await app.json('sam', '/app/api/agent-credentials', { name: 'Sam agent' })).body

  // A banned claim stops the item for the person and the agent alike.
  const banned = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', product_id: product.id, text: 'Brightwell is SOC 2 certified.' }))
  assert.equal(banned.check.claims[0].status, 'banned')
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: banned.id })).body.code, 'checks_failed')
  const viaAgent = await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', product_id: product.id, text: 'Brightwell is SOC 2 certified.' })
  assert.deepEqual(viaAgent.result.structuredContent.flags.map(flag => flag.code), banned.flags.map(flag => flag.code))
  assert.equal(viaAgent.result._meta['com.runeditrun/decision'].classes[0].class, 'standard')
  // An agent's draft speaks for its own person without naming them, and a feature no claim backs is flagged and keeps it from passing.
  const own = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', product_id: product.id, text: 'Brightwell adds a weekly summary email: every Monday you get your bookings per room.' })).result.structuredContent
  assert.equal(own.person_id, sam.id)
  assert.equal(own.check.passed, false)
  assert.ok(own.check.claims.some(claim => claim.status === 'unmatched' && /weekly summary email/.test(claim.text)), JSON.stringify(own.check.claims))

  // An everyday number (a length, a time, a date, a count of things) needs no proof, for the person and the agent alike; a price, a result, a comparison or a promise does.
  const write = text => ({ action: 'create', format: 'post', person_id: owner.id, network: 'mastodon', product_id: product.id, text })
  for (const [text, needsProof, code = 'claim_unmatched'] of [
    ['Two minutes of running, eight of floor work, a story, and one dance they chose.', false], ['Doors open at 18:30 on 12 March for a 45-minute class.', false],
    ['Moving a term of classes takes four steps.', false], ['We are closed for two weeks in August.', false],
    ['Doors open 30 minutes earlier on Saturday.', false], ['Get your evenings back: 3 hours a week.', true], ['Fill your classes 2 weeks earlier.', true], ['The first 30 days are free.', true], ['Setup: 5 minutes.', true],
    ['Brightwell for one clinic is £29 a month.', 'flagged'], ['Recurring bookings in Brightwell for £29 a month.', 'flagged', 'claim_number_mismatch'], ['Brightwell for one clinic is $29 a month.', true], ['The labels are now 40% bigger.', true], ['Set up a front desk in 10 minutes.', true], ['Saves two hours a week.', true],
    // First and only are claims where they rank something, not where they order steps or limit a request.
    ['To move a class: first, call us.', false], ['Bring a towel to your first visit.', false], ['We only ask that you bring water.', false],
    ['We were the first in town.', true], ['It is the only planner in town.', true], ['It is the best planner in town.', true],
    ['We are the only day nursery with a forest school.', true], ['We are Leeds\' only climbing wall.', true], ['We got there first.', true],
    ['10,000 clinics use Brightwell.', 'flagged'], ['Trusted by 500 teams.', true], ['Guaranteed in 24 hours.', true], ['Your refund within 14 days.', true]]) {
    const person = ok(await app.action('owner', 'stump.drafts.write', write(text)))
    const byAgent = (await app.mcp(agent.token, 'stump.drafts.write', write(text))).result.structuredContent
    for (const made of [person, byAgent]) {
      assert.deepEqual(made.check.flags.filter(flag => flag.code.startsWith('claim_')).map(flag => [flag.code, flag.blocking]), needsProof ? [[code, needsProof !== 'flagged']] : [], text)
      assert.equal(made.check.passed, needsProof !== true, text)
      ok(await app.action('owner', 'stump.drafts.revise', { action: 'discard', item_id: made.id }))
    }
  }

  // An employee naming the product outside the company's accounts discloses first (D-2), through both doors.
  const reply = ok(await app.action('sam', 'stump.drafts.write', { action: 'create', format: 'reply', person_id: sam.id, network: 'x', reply_to: { url: 'https://x.com/someone/status/1' }, text: 'Brightwell has recurring bookings for this.' }))
  const refused = await app.action('sam', 'stump.drafts.revise', { action: 'mark_ready', item_id: reply.id })
  assert.equal(refused.status, 403); assert.equal(refused.body.code, 'act_refused'); assert.equal(refused.body.rule, 'D-2')
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'mark_ready', item_id: reply.id })).error.rule, 'D-2')
  const stale = await app.mcp(agent.token, 'stump.drafts.revise', { action: 'save', item_id: reply.id, expected_revision: 2, text: 'A stale edit.' })
  assert.equal(stale.error.code, 'revision_conflict')
  const disclosed = ok(await app.action('sam', 'stump.drafts.revise', { action: 'save', item_id: reply.id, expected_revision: 1, text: 'We shipped recurring bookings in Brightwell for this.' }))
  assert.equal(disclosed.revision, 2)
  assert.equal(ok(await app.action('sam', 'stump.drafts.revise', { action: 'mark_ready', item_id: reply.id })).state, 'ready')
  // Marked ready and never scheduled: the way back is ready, not a time nobody chose.
  const reopened = ok(await app.action('sam', 'stump.drafts.revise', { action: 'save', item_id: reply.id, text: 'We shipped recurring bookings in Brightwell for this.' }))
  assert.deepEqual([reopened.after_save.from, reopened.after_save.to], ['ready', 'draft'])
  assert.match(reopened.after_save.next, /^When its checks pass, mark it ready again/)
  assert.equal(ok(await app.action('sam', 'stump.drafts.revise', { action: 'mark_ready', item_id: reply.id })).state, 'ready')

  // A short link that leads to the product still names it.
  ok(await app.action('owner', 'stump.brand.manage', { action: 'product_update', product_id: product.id, urls: ['https://brightwell.example/'] }))
  ok(await app.action('owner', 'stump.links.manage', { action: 'set_rules', own_domains: ['brightwell.example'], mediums: { published: 'social', handoff: 'community' } }))
  const short = ok(await app.action('owner', 'stump.links.manage', { action: 'shorten', destination: 'https://brightwell.example/desk?utm_source=x&utm_medium=social&utm_content=desk' }))
  for (const link of ['https://brightwell.example/desk', short.short_url]) {
    const linked = ok(await app.action('sam', 'stump.drafts.write', { action: 'create', format: 'reply', person_id: sam.id, network: 'x', reply_to: { url: 'https://x.com/someone/status/3' }, text: `Have a look here: ${link}` }))
    assert.ok(linked.flags.some(flag => flag.code === 'disclosure_missing'), link)
    ok(await app.action('sam', 'stump.drafts.revise', { action: 'discard', item_id: linked.id }))
  }

  // Nearly repeating what is queued holds the item, naming the match, until it is rewritten.
  const repeat = ok(await app.action('sam', 'stump.drafts.write', { action: 'create', format: 'reply', person_id: sam.id, network: 'x', reply_to: { url: 'https://x.com/other/status/2' }, text: 'We shipped recurring bookings in Brightwell for exactly this.' }))
  assert.equal(repeat.state, 'held'); assert.equal(repeat.hold.matches[0].id, reply.id)
  // The agent reads what it repeats, the window it falls in and the setting that changes the window.
  const told = JSON.parse((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'mark_ready', item_id: repeat.id })).result.content[0].text)
  assert.equal(told.code, 'held'); assert.ok(told.message.includes(`item ${reply.id} (not sent yet), inside the company's 30-day window`), told.message)
  assert.match(told.next, /stump\.drafts\.check set_duplicate_window \(days, 1 to 365\)/)
  const rewritten = ok(await app.action('sam', 'stump.drafts.revise', { action: 'save', item_id: repeat.id, text: 'We added weekly patterns to Brightwell after clinics asked; glad to show your desk.' }))
  assert.equal(rewritten.state, 'draft')
  // Restoring revision 1 makes a new revision with its text, which is held again.
  const restored = ok(await app.action('sam', 'stump.drafts.revise', { action: 'restore', item_id: repeat.id, revision: 1 }))
  assert.equal(restored.revision, 3); assert.equal(restored.text, repeat.text); assert.equal(restored.state, 'held')

  // Where a venue allows AI-written text only with disclosure, the agent's draft carries the venue's line before it is ready; a person's own words need none.
  const instance = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', name: 'social.example', url: 'https://social.example', platform: 'mastodon', status: 'ready' }))
  const read_at = new Date().toISOString().slice(0, 10), rulesPage = 'https://social.example/about'
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: instance.id, rules: { ai_text: { value: 'allowed_with_disclosure', source_url: rulesPage, read_at }, disclosure_line: { value: 'Drafted with AI.', source_url: rulesPage, read_at } } }))
  const drafted = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', network: 'mastodon', venue_id: instance.id, text: 'Weekly patterns are in.' })).result.structuredContent
  assert.ok(drafted.flags.some(flag => flag.code === 'ai_disclosure_missing' && flag.venue_line === 'Drafted with AI.'), JSON.stringify(drafted.flags))
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'mark_ready', item_id: drafted.id })).error.code, 'checks_failed')
  const labelled = (await app.mcp(agent.token, 'stump.drafts.revise', { action: 'save', item_id: drafted.id, text: 'Weekly patterns are in. Drafted with AI.' })).result.structuredContent
  assert.ok(!labelled.flags.some(flag => flag.code === 'ai_disclosure_missing'), JSON.stringify(labelled.flags))
  const byHand = ok(await app.action('sam', 'stump.drafts.write', { action: 'create', format: 'post', person_id: sam.id, network: 'mastodon', venue_id: instance.id, text: 'Weekly patterns are in, by hand.' }))
  assert.ok(!byHand.flags.some(flag => flag.code === 'ai_disclosure_missing'), JSON.stringify(byHand.flags))
})

test('a draft from a changelog goes through the company\'s AI provider with the voice guide and current claims, and a failure leaves no draft', async () => {
  const { owner, product, recurring, stale } = records
  const voice = ok(await app.action('owner', 'stump.brand.manage', { action: 'voice_create', person_id: owner.id, samples: ['Shipped the calendar fix today.', 'Small change, real relief.'], do: ['short'], dont: ['exclamation marks'] }))
  const drafted = ok(await app.action('owner', 'stump.drafts.write', { action: 'from_source', source_url: CHANGELOG, targets: [{ network: 'bluesky', product_id: product.id }, { network: 'x', format: 'thread', product_id: product.id }] }))
  assert.equal(drafted.total, 2)
  for (const item of drafted.items) {
    assert.match(JSON.stringify(item.text ?? item.parts), /brightwell\.example\/changelog\/3-2/)
    assert.deepEqual(item.ai.host, 'ai.synthetic-stump.example'); assert.equal(item.ai.model, 'synthetic-stump-model'); assert.equal(item.ai.cost_usd, 0.0003)
    assert.ok(item.ai.fields_sent.includes('voice') && item.ai.fields_sent.includes('source'))
    assert.ok(item.claims_used.includes(recurring.id))
  }
  const brief = sent.at(-1)
  assert.deepEqual(brief.voice.do, voice.do)
  assert.ok(brief.claims.allowed.some(claim => claim.id === recurring.id))
  assert.ok(!brief.claims.allowed.some(claim => claim.id === stale.id), 'a stale claim is not offered to the model')

  const count = async () => (await app.action('owner', 'stump.drafts.revise', { action: 'list' })).body.result.total
  const before = await count()
  aiDown = true
  const failed = await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', generate: true, prompt: 'Announce recurring bookings.' })
  aiDown = false
  assert.equal(failed.body.code, 'ai_failed'); assert.equal(failed.body.status, 503)
  const unreadable = await app.action('owner', 'stump.drafts.write', { action: 'from_source', source_url: 'https://brightwell.example/changelog/missing', targets: [{ network: 'bluesky' }] })
  assert.equal(unreadable.body.code, 'source_unreadable')
  assert.equal(await count(), before)

  // The provider an admin saves in Settings drafts instead of the installation's: a refused key shows the provider's own words without the key, and leaves no draft.
  const wrong = `synthetic-stump-wrong-${Date.now()}`
  const saved = ok(await app.action('owner', 'stump.setup.ai', { action: 'set', base_url: `${AI}/v1`, model: 'synthetic-settings-model', api_key: wrong }))
  assert.deepEqual([saved.source, saved.model, saved.host], ['settings', 'synthetic-settings-model', 'ai.synthetic-stump.example'])
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(wrong), 'the key is never answered back')
  const refusedKey = await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', generate: true, prompt: 'Announce recurring bookings.' })
  assert.deepEqual([refusedKey.body.code, refusedKey.body.provider_code], ['ai_failed', 'upstream_auth'])
  assert.match(refusedKey.body.provider_message, /Incorrect API key/); assert.doesNotMatch(JSON.stringify(refusedKey.body), new RegExp(wrong))
  assert.equal(await count(), before)
  // A saved key answers only to the host it was given for: another address asks for its own.
  const moved = await app.action('owner', 'stump.setup.ai', { action: 'set', base_url: 'https://another-ai.synthetic-stump.example/v1', model: 'synthetic-settings-model' })
  assert.deepEqual([moved.body.code, moved.body.field], ['invalid_arguments', 'api_key'])
  ok(await app.action('owner', 'stump.setup.ai', { action: 'set', base_url: `${AI}/v1`, model: 'synthetic-settings-model', api_key: `synthetic-stump-right-${Date.now()}` }))
  const viaSettings = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', generate: true, prompt: 'Announce recurring bookings.' }))
  assert.equal(viaSettings.ai.model, 'synthetic-settings-model')
  assert.equal(ok(await app.action('owner', 'stump.setup.ai', { action: 'clear' })).source, 'installation')
})

test('an avoided word and an image without alt text keep an item from ready, each named, until they are fixed', async () => {
  const { owner } = records
  const product = ok(await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Brightwell Desk', words_use: ['visit'], words_avoid: ['revolutionary'], tone: 'plain' }))
  assert.deepEqual([product.words_use, product.words_avoid], [['visit'], ['revolutionary']])
  const item = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'mastodon', product_id: product.id, text: 'A revolutionary booking screen.' }))
  const word = await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: item.id })
  assert.equal(word.body.code, 'checks_failed'); assert.deepEqual(word.body.words, ['revolutionary'])
  ok(await app.action('owner', 'stump.drafts.revise', { action: 'save', item_id: item.id, expected_revision: 1, text: 'The new booking screen.' }))
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const media = ok(await app.action('owner', 'stump.items.media', { action: 'attach', item_id: item.id, file: { name: 'screen.png', type: 'image/png', base64: png } })).media
  const alt = await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: item.id })
  assert.equal(alt.body.code, 'checks_failed'); assert.ok(alt.body.flags.some(flag => flag.code === 'alt_text_missing' && flag.media_id === media.id))
  ok(await app.action('owner', 'stump.items.media', { action: 'set_alt', media_id: media.id, alt: 'The weekly booking screen.' }))
  assert.equal(ok(await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: item.id })).state, 'ready')
})

test('a draft is discarded by a person or their agent and leaves the list of drafts', async () => {
  const { owner } = records
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Owner agent' })).body
  const mine = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'mastodon', text: 'A stray draft nobody wants.' }))
  const theirs = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', network: 'mastodon', text: 'Another stray draft.' })).result.structuredContent
  // A discarded proof leaves the list but keeps the exact decisions behind
  // its words. The same words typed by hand don't identify an alternate.
  const opening = 'Our workshop catalogue includes the summer folios. '
  const early = opening + 'View on 3 June. Collect on 7 June.'
  const late = opening + 'View on 4 June. Collect on 9 June.'
  const undated = opening + 'Both dates to follow.'
  const originalDates = 'Viewing on 3 June. Collection on 7 June.'
  const newDates = 'Viewing on 4 June. Collection on 9 June.'
  const proof = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', network: 'mastodon', text: opening }))
  const revise = args => app.action('owner', 'stump.drafts.revise', { item_id: proof.id, ...args }).then(ok)
  const annotate = (draft, change) => revise({ action: 'save', expected_revision: draft.revision, editorial: { revision: draft.revision, ...change } })
  const first = await annotate(proof, { add_alternate: { label: 'Folio', text: early } })
  const second = await annotate(first, { add_alternate: { label: 'Folio', text: late } })
  const third = await annotate(second, { add_alternate: { label: 'Pending', text: undated } })
  const options = await annotate(third, { talking_points: originalDates })
  const [a, b] = options.editorial.alternates
  assert.deepEqual(options.editorial.alternates.map(option => option.text), [early, late, undated])
  assert.notEqual(a.id, b.id)
  const old = await annotate(options, { choose_alternate: a.id })
  const noted = await annotate(old, { comment: 'Keep the first pickup date.' })
  const next = await annotate(noted, { choose_alternate: b.id })
  assert.deepEqual([old.text, noted.revision, next.text], [early, old.revision, late])
  const points = await annotate(next, { talking_points: newDates })
  const compared = await revise({ action: 'diff', from: old.revision, to: points.revision })
  assert.deepEqual([compared.before.talking_points, compared.after.talking_points], [originalDates, newDates])
  assert.deepEqual(compared.after.choice, { id: b.id, revision: next.revision })
  assert.equal(compared.changes.filter(c => c.op !== 'insert').map(c => c.text).join(''), early)
  assert.equal(compared.changes.filter(c => c.op !== 'delete').map(c => c.text).join(''), late)
  const amended = await annotate(points, { comment: 'Update both dates.', supersedes: noted.editorial.comments[0].id })
  const typed = await revise({ action: 'save', expected_revision: amended.revision, text: early })
  const back = await revise({ action: 'restore', expected_revision: typed.revision, revision: old.revision })
  const diff = await revise({ action: 'diff', from: typed.revision, to: back.revision })
  assert.deepEqual(diff.changes, [{ op: 'equal', text: early }])
  assert.equal(diff.before.choice, undefined)
  assert.deepEqual(diff.after.choice, { id: a.id, revision: old.revision })
  assert.equal(diff.after.talking_points, newDates)
  const reopened = await revise({ action: 'get' })
  assert.equal(reopened.revisions.at(-1).restored_from, old.revision)
  assert.deepEqual(reopened.editorial.comments.map(c => [c.revision, c.status]), [[old.revision, 'superseded'], [points.revision, 'earlier']])
  assert.equal(reopened.editorial.comments[0].superseded_by, reopened.editorial.comments[1].id)
  const gone = ok(await app.action('owner', 'stump.drafts.revise', { action: 'discard', item_id: mine.id, expected_revision: 1 }))
  assert.equal(gone.state, 'cancelled')
  assert.deepEqual(await revise({ action: 'get' }), reopened)
  await revise({ action: 'discard', expected_revision: reopened.revision })
  const archived = await revise({ action: 'get' })
  assert.deepEqual(archived.revisions, reopened.revisions)
  assert.deepEqual(archived.editorial.comments, reopened.editorial.comments)
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'discard', item_id: theirs.id })).result.structuredContent.state, 'cancelled')
  // On the schedule it is refused with the step that works, and that step does.
  const queued = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'mastodon', text: 'A queued post nobody wants.' }))
  await app.db.prepare("UPDATE stump_items SET state='scheduled',scheduled_at=? WHERE id=?").bind(Date.now() + 86_400_000, queued.id).run()
  const refused = await app.mcp(agent.token, 'stump.drafts.revise', { action: 'discard', item_id: queued.id })
  assert.equal(refused.error.code, 'invalid_state'); assert.match(refused.error.next, /action save.*Then discard/)
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'save', item_id: queued.id, text: queued.text })).result.structuredContent.state, 'draft')
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'discard', item_id: queued.id })).result.structuredContent.state, 'cancelled')
  const open = ok(await app.action('owner', 'stump.drafts.revise', { action: 'list', state: 'draft' })).items.map(item => item.id)
  assert.ok(!open.includes(mine.id) && !open.includes(theirs.id))
  assert.ok(!open.includes(proof.id))
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'save', item_id: mine.id, text: 'Back again.' })).status >= 400, true)
})

test('a venue that keeps self-promotion to its weekly thread holds an item outside it, naming the rule, and lets one in the thread be marked ready', async () => {
  const { owner } = records
  const venue = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', kind: 'subreddit', name: 'r/smallclinics', url: 'https://www.reddit.com/r/smallclinics', platform: 'reddit', status: 'ready' }))
  const thread = 'https://www.reddit.com/r/smallclinics/comments/wk44/weekly_self_promotion_thread/', source = 'https://www.reddit.com/r/smallclinics/wiki/rules'
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { self_promotion: { value: 'thread', thread_url: thread, source_url: source, read_at: new Date().toISOString().slice(0, 10) } } }))
  const outside = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, venue_id: venue.id, network: 'reddit', text: 'I made a scheduling tool for front desks.' }))
  assert.equal(outside.state, 'held'); assert.equal(outside.hold.reason, 'self_promotion'); assert.equal(outside.hold.source_url, source)
  const refused = await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: outside.id })
  assert.equal(refused.body.code, 'held'); assert.equal(refused.body.rule, 'self_promotion')
  const inside = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'reply', person_id: owner.id, venue_id: venue.id, network: 'reddit', reply_to: { url: thread }, text: 'I made a scheduling tool for front desks; ask me anything here.' }))
  assert.equal(inside.state, 'draft')
  assert.equal(ok(await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: inside.id })).state, 'ready')

  // The first hold is evidence. The current rule and its source guide both readers.
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Venue reviewer' })).body
  const revise = 'stump.drafts.revise', venue_id = venue.id, item_id = outside.id
  const desk = async args => (await app.mcp(agent.token, 'stump.desk.read', args)).result.structuredContent
  const change = self_promotion => app.action('owner', 'stump.venues.rules', { action: 'set', venue_id, rules: { self_promotion } })
  const ban = { value: 'banned', source_url: source + '/updated', read_at: new Date().toISOString().slice(0, 10) }
  ok(await change(ban))
  const held = await desk({ action: 'draft', item_id })
  const flag = held.flags.find(value => value.code === 'venue_rule' && value.blocking)
  assert.match(flag.reason, /bans self-promotion/)
  assert.deepEqual(held.hold, { ...outside.hold, detail: flag.reason, source_url: ban.source_url })
  assert.deepEqual([held.state, held.revision, held.text, held.routes], ['held', outside.revision, outside.text, []])
  assert.deepEqual(held.history[0], outside.history[0])
  assert.match(held.history.at(-1).reason, /thread .* -> banned/)
  for (const action of ['venue', 'drafts']) {
    const items = (await desk({ action, venue_id })).items
    assert.deepEqual(items.find(item => item.id === item_id).hold, held.hold)
  }
  assert.deepEqual((await app.action('owner', revise, { action: 'mark_ready', item_id })).body.hold, held.hold)
  const refusal = JSON.parse((await app.mcp(agent.token, revise, { action: 'mark_ready', item_id })).result.content[0].text)
  assert.equal(refusal.code, 'held')
  assert.ok(refusal.message.includes(flag.reason))
  assert.deepEqual(refusal.hold, held.hold)
  const aim = { action: 'aim', item_id, expected_revision: outside.revision, venue_id, thread_url: thread }
  assert.equal((await app.mcp(agent.token, revise, aim)).error.field, 'thread_url')
  ok(await change({ value: 'thread', thread_url: thread, source_url: source, read_at: ban.read_at }))
  const corrected = await desk({ action: 'draft', item_id })
  assert.deepEqual(corrected.hold, outside.hold)
  assert.deepEqual(corrected.history.slice(0, held.history.length), held.history)
  assert.equal((await app.mcp(agent.token, revise, { ...aim, thread_url: thread + 'elsewhere' })).error.field, 'thread_url')
  const aimed = (await app.mcp(agent.token, revise, aim)).result.structuredContent
  assert.deepEqual([aimed.id, aimed.text, aimed.revision, aimed.options.thread_url, aimed.state, aimed.hold, aimed.scheduled_at],
    [item_id, outside.text, 2, thread, 'draft', null, null])
  assert.equal((await app.mcp(agent.token, revise, aim)).error.code, 'revision_conflict')
  const detached = ok(await app.action('owner', revise, { action: 'aim', item_id, expected_revision: aimed.revision, clear: ['venue'] }))
  assert.equal(detached.options.thread_url, undefined)
  const back = ok(await app.action('owner', revise, { action: 'aim', item_id, venue_id, expected_revision: detached.revision }))
  assert.deepEqual([back.text, back.state, back.hold, back.options.thread_url], [outside.text, 'held', outside.hold, undefined])

  // A sheet row has an intended day and flair even before there is an account.
  const paper = ok(await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Marble Folio' }))
  const club = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', platform: 'bluesky', name: 'Print Club',
    url: 'https://print.example', status: 'ready', how_to_post: { day: 'Tuesday', flair: 'Showcase' } }))
  const read_at = new Date().toISOString().slice(0, 10), thread_url = 'https://print.example/weekly', source_url = 'https://print.example/rules'
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: club.id, rules: {
    self_promotion: { value: 'thread', thread_url, source_url, read_at }, links: { value: 'banned', source_url, read_at },
  } }))
  ok(await app.action('owner', 'stump.venues.fit', { action: 'set_limit', venue_id: club.id, limit: { posts: 1, per: 'week' } }))
  const { revision: venue_revision } = ok(await app.action('owner', 'stump.venues.manage', { action: 'get', venue_id: club.id }))
  const draft_for = { product_id: paper.id, venue_id: club.id, draft_plan: { line: 2, ref: 'cover', time: '2030-06-04', thread_url, flair: 'Showcase', venue_revision, product_revision: paper.revision } }
  const text = 'A marbled cover from our workshop.'
  const preview = async (patch, words = text) => ok(await app.action('owner', 'stump.drafts.check', { action: 'count', text: words,
    networks: ['bluesky'], draft_for: { ...draft_for, draft_plan: { ...draft_for.draft_plan, ...patch } } }))
  assert.equal((await preview({ time: '2030-06-05' })).check.flags.find(flag => flag.rule === 'self_promotion').source_url, source_url)
  assert.equal((await preview({ flair: '' })).check.flags.some(flag => flag.rule === 'flair' && flag.blocking), true)
  assert.equal((await preview({}, text + ' https://paper.example')).check.flags.some(flag => flag.rule === 'links'), true)
  assert.equal((await preview({})).plan.checked.passed, true)
  const savedRows = async () => ok(await app.action('owner', 'stump.drafts.revise', { action: 'list', venue_id: club.id })).items
  assert.equal((await savedRows()).length, 0)
  const apply = () => app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', text, ...draft_for })
  const saved = ok(await apply())
  const postponed = ok(await app.action('owner', 'stump.drafts.revise', { action: 'save', item_id: saved.id, expected_revision: 1, text,
    draft_plan: { ...draft_for.draft_plan, time: '2030-06-11', note: 'Cover stock delayed' } }))
  assert.equal(postponed.options.draft_plan.checked.rules.links.read_at, read_at)
  assert.match(postponed.history.at(-1).reason, /Moved from 2030-06-04/)
  assert.equal((await apply()).body.code, 'revision_conflict')
  assert.deepEqual((await savedRows()).map(row => [row.state, row.scheduled_at, row.revision, row.options.draft_plan.time]), [['draft', null, 2, '2030-06-11']])

  // The editor gives the shared Tuesday to a later row. The original cannot take it too.
  const maps = ok(await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Inlet Map' }))
  const other = { ...draft_for.draft_plan, product_revision: maps.revision, time: '2030-06-11', ref: 'inlet', line: 3 }
  const inlet = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', text: 'A pocket map of the inlet.',
    venue_id: club.id, product_id: maps.id, draft_plan: other }))
  const choose = (draft, preference, choose_for) => app.action('owner', 'stump.drafts.revise', { action: 'save', item_id: draft.id,
    expected_revision: draft.revision, text: draft.text, draft_plan: { ...preference, choose_for } })
  const selected = ok(await choose(inlet, other, '2030-06-11'))
  assert.match(selected.history.at(-1).reason, /ahead of Marble Folio/)
  const delayed = { ...draft_for.draft_plan, time: '2030-06-11', note: 'Cover stock delayed' }
  assert.equal((await choose(postponed, delayed, '2030-06-11')).body.code, 'revision_conflict')
  const cover = ok(await choose(postponed, delayed, '2030-06-18'))
  assert.equal(cover.options.draft_plan.chosen_for, '2030-06-18')
  assert.deepEqual((await savedRows()).map(row => [row.state, row.scheduled_at]), [['draft', null], ['draft', null]])

  // The original sheet still identifies the moved cover after it is discarded.
  // Neither its ref nor its original details can be reused on their own.
  ok(await app.action('owner', 'stump.drafts.revise', { action: 'discard', item_id: cover.id, expected_revision: cover.revision }))
  const remaining = await savedRows()
  assert.equal(remaining.find(row => row.id === cover.id).state, 'cancelled')
  for (const patch of [{}, { ref: 'second-print' }, { note: 'Different binding' }]) {
    const { check } = await preview(patch)
    assert.equal(check.passed, false)
    assert.ok(check.flags.some(flag => flag.blocking && flag.code === 'sheet_conflict'))
  }
  assert.equal((await apply()).body.code, 'revision_conflict')
  assert.equal((await preview({ ref: 'second-print', note: 'Different binding' })).check.flags.some(flag => flag.blocking), false)
  assert.deepEqual(await savedRows(), remaining)
  assert.equal(remaining.find(row => row.id === selected.id).options.draft_plan.chosen_for, selected.options.draft_plan.chosen_for)

  // A network's limit is counted on the text as it goes out: a link to the company's own site carries its UTM tags.
  ok(await app.action('owner', 'stump.links.manage', { action: 'set_rules', own_domains: ['brightwell.example'], mediums: { published: 'social', handoff: 'community' } }))
  const link = 'https://brightwell.example/rooms', words = 'Room booking for clinics. '.repeat(10).trim()
  const tagged = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'bluesky', campaign: 'weekly', text: `${words} ${link}` }))
  const count = tagged.flags.find(flag => flag.code === 'over_limit')
  assert.ok(count && count.count > `${words} ${link}`.length, JSON.stringify(tagged.flags))
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: tagged.id })).body.code, 'checks_failed')
})

test('a claim edited or retired in the app changes what backs the drafts still waiting', async () => {
  const { owner, product } = records
  const brandAct = args => app.action('owner', 'stump.brand.manage', args)
  const claim = ok(await brandAct({ action: 'claim_create', product_id: product.id, owner_id: owner.id, text: 'Sends booking reminders by text', kind: 'allowed', proof: 'https://brightwell.example/reminders: "a text 24 hours before"', review_on: '2099-01-01' }))
  const draft = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, network: 'mastodon', product_id: product.id, text: 'We built Brightwell so it sends booking reminders by text.' }))
  assert.ok(draft.claims_used.includes(claim.id), JSON.stringify(draft.check.claims))
  const claimFlags = flags => flags.filter(code => code.startsWith('claim_'))

  // An edit to its proof keeps the draft backed, and says which waiting drafts were checked again.
  const edited = ok(await brandAct({ action: 'claim_update', claim_id: claim.id, proof: 'https://brightwell.example/reminders' }))
  assert.equal(edited.proof, 'https://brightwell.example/reminders')
  assert.deepEqual(edited.drafts.map(item => [item.item_id, claimFlags(item.flags)]), [[draft.id, []]])

  // Retired, it backs nothing: the waiting draft is flagged at once, the claim leaves the list, and it cannot back a sentence.
  const retired = ok(await brandAct({ action: 'claim_retire', claim_id: claim.id }))
  assert.ok(retired.retired_at)
  assert.deepEqual(retired.drafts.map(item => claimFlags(item.flags)), [['claim_unmatched']])
  const listed = ok(await app.action('owner', 'stump.drafts.revise', { action: 'list', state: 'draft' })).items.find(item => item.id === draft.id)
  assert.deepEqual(listed.claims_used, [])
  assert.ok(!ok(await brandAct({ action: 'claim_list' })).items.some(item => item.id === claim.id))
  assert.ok(ok(await brandAct({ action: 'claim_list', include_retired: true })).items.some(item => item.id === claim.id && item.retired_at))
  assert.equal((await app.action('owner', 'stump.drafts.check', { action: 'back', item_id: draft.id, claim_id: claim.id })).body.code, 'claim_not_current')

  // Brought back, it backs the draft again.
  const back = ok(await brandAct({ action: 'claim_retire', claim_id: claim.id, retired: false }))
  assert.equal(back.retired_at, null)
  assert.deepEqual(back.drafts.map(item => claimFlags(item.flags)), [[]])
})

test('a duration range flags only the unsupported endpoints', async () => {
  const { owner, product } = records
  const act = async (tool, args) => ok(await app.action('owner', `stump.${tool}`, args))
  const copy = duration => `The tray sorter files 20 cards in ${duration}.`
  const claim = await act('brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id,
    text: copy('13 minutes'), kind: 'allowed', proof: 'Observed 13 minutes.', review_on: '2099-01-01' })
  const draft = await act('drafts.write', { action: 'create', format: 'post', network: 'mastodon', product_id: product.id, text: copy('8–13 minutes') })
  const revise = (action, args = {}) => act('drafts.revise', { action, item_id: draft.id, ...args })

  function check(result, found, expected = found ? ['13 minutes'] : undefined) {
    assert.equal(result.passed, !found, result.claims[0]?.text)
    assert.deepEqual(result.claims.map(c => [c.status, c.claim_id, c.expected, c.found]),
      [[found ? 'number_mismatch' : 'matched', claim.id, expected, found]])
    assert.deepEqual(result.flags.map(f => [f.code, f.blocking, f.expected, f.found]),
      found ? [['claim_number_mismatch', true, expected, found]] : [])
  }
  check(draft.check, ['8'])
  for (const [duration, found] of [
    ['8-13min', ['8']], ['8 to 13 minutes', ['8']], ['13 minutes to 18 minutes', ['18 minutes']],
    ['13mins-18mins', ['18mins']], ['8.5 — 13 min', ['8.5']], ['eight to thirteen minutes', ['eight']],
    ['thirteen minutes to eighteen minutes', ['eighteen minutes']],
    ['8–18 minutes', ['8', '18 minutes']], ['8 minutes to 18 minutes', ['8 minutes', '18 minutes']],
    ['13 minutes'], ['13 min'], ['18 minutes', ['18 minutes']], ['13 minutes to 13 minutes'],
  ]) check((await revise('save', { text: copy(duration) })).check, found)

  const mixed = await revise('save', { text: copy('13–18 minutes') })
  check(mixed.check, ['18 minutes'])
  assert.deepEqual((await revise('get')).flags, mixed.check.flags)
  check(await act('drafts.check', { action: 'run', item_id: draft.id }), ['18 minutes'])

  const repeated = await revise('save', { text: `${copy('13 minutes')} ${copy('8–13 minutes')}` })
  assert.deepEqual(repeated.check.claims.map(c => [c.status, c.found]), [['matched', undefined], ['number_mismatch', ['8']]])
  assert.deepEqual(repeated.flags.map(f => repeated.text.slice(f.start, f.end)), [copy('8–13 minutes')])

  await act('brand.manage', { action: 'claim_update', claim_id: claim.id, proof: 'Observed 8–13 minutes.' })
  for (const duration of ['8–13 minutes', '8 minutes to 13 minutes', '8 min']) {
    check((await revise('save', { text: copy(duration) })).check)
  }
  check((await revise('save', { text: copy('14 minutes') })).check, ['14 minutes'], ['13 minutes', '8 minutes'])

  await act('brand.manage', { action: 'claim_update', claim_id: claim.id, text: copy('10–13 minutes'),
    proof: '13 minutes on a cold start. 10 minutes on a warm start.' })
  const mismatch = await revise('save', { text: copy('8–13 minutes') })
  check(mismatch.check, ['8'], ['10 minutes', '13 minutes'])
  assert.deepEqual((await revise('get')).flags, mismatch.check.flags)

  await act('brand.manage', { action: 'claim_update', claim_id: claim.id,
    proof: 'Thirteen mins on a cold start. 10 min on a warm start. 8 cards waited for 8 hours.' })
  check((await revise('save', { text: copy('8–13 minutes') })).check, ['8'], ['10 min', 'Thirteen mins'])

  // Without a matching claim, only a promised result needs proof.
  const setup = await revise('save', { text: 'Set up a front desk in 8–13 minutes.' })
  assert.deepEqual(setup.flags.map(f => [f.code, f.blocking]), [['claim_unmatched', true]])
  assert.deepEqual((await revise('save', { text: 'Doors open in 8–13 minutes.' })).flags, [])
})
