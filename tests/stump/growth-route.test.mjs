import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const HN = 'https://news.ycombinator.com'
const HN_RULES = HN + '/newsguidelines.html'
const PDS = 'https://synthetic-growth-pds.example'
const RULES = 'https://synthetic-growth-policy.example/rules'
const ID = 'synthetic-growth-account'
const HANDLE = 'synthetic-growth.bsky.social'
const DID = 'did:plc:syntheticgrowth'
const PREPARE = 'stump.handoffs.prepare'
const SCHEDULE = 'stump.items.schedule'
const DAY = 86_400_000
const iso = at => new Date(at).toISOString()
const sourced = (value, source_url = RULES) => ({ value, source_url, read_at: '2026-10-30' })
const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
const agentResult = answer => {
  assert.equal(answer.error, null, JSON.stringify(answer.error))
  return answer.result.structuredContent
}

// Seed an already connected synthetic account with Stump's own credential format.
// The journey starts after connection, so no provider sign-in or OAuth call is needed.
async function connectedAccount(app, installationKey, id, name, at) {
  const source = await readFile(new URL('../../src/stump/accounts/seal.ts', import.meta.url), 'utf8')
  const { seal } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64'))
  const did = id === ID ? DID : 'did:plc:syntheticunrelated'
  const credentials = await seal({ INSTALLATION_KEY: installationKey }, `account:${id}`, {
    network: 'bluesky', pds_url: PDS, auth: { kind: 'password', did, handle: name, accessJwt: 'synthetic-growth-access',
      refreshJwt: 'synthetic-growth-refresh', passwordKind: 'app', accessExpiresAtMs: null, refreshExpiresAtMs: null },
  })
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,owner_kind,state,credentials,network_user_id,created_at,updated_at)
    VALUES(?,'bluesky',?,'company','connected',?,?,?,?)`).bind(id, name, credentials, did, at, at).run()
}

test('an eligible exact delivery publishes through the connected account and reads back; forbidden and reserved acts take their own routes', async t => {
  const installationKey = randomBytes(32).toString('hex')
  const seen = [], posts = new Map(), hnPosts = new Map()
  const app = await stump({ bindings: { INSTALLATION_KEY: installationKey }, async edge(request) {
    const url = new URL(request.url)
    seen.push([request.method, url.origin, url.pathname])
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.createRecord' && request.method === 'POST') {
      assert.equal(request.headers.get('authorization'), 'Bearer synthetic-growth-access')
      const { repo, collection, rkey, record } = await request.json()
      assert.equal(repo, DID)
      assert.equal(collection, 'app.bsky.feed.post')
      assert.ok(rkey)
      assert.equal(posts.has(rkey), false)
      const posted = { uri: `at://${repo}/${collection}/${rkey}`, cid: `bafy${'a'.repeat(55)}`, value: record }
      posts.set(rkey, posted)
      return Response.json({ uri: posted.uri, cid: posted.cid })
    }
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.getRecord' && request.method === 'GET') {
      assert.equal(url.searchParams.get('repo'), DID)
      assert.equal(url.searchParams.get('collection'), 'app.bsky.feed.post')
      const posted = posts.get(url.searchParams.get('rkey'))
      return posted ? Response.json(posted) : Response.json({ error: 'RecordNotFound' }, { status: 400 })
    }
    if (url.origin === PDS && url.pathname === '/xrpc/app.bsky.actor.getProfile' && request.method === 'GET') {
      return Response.json({ did: DID, handle: HANDLE, followersCount: 3 })
    }
    if (url.origin === 'https://hn.algolia.com' && request.method === 'GET') {
      const record = hnPosts.get(url.pathname)
      return record ? Response.json(record) : new Response(null, { status: 404 })
    }
    return null
  } })
  t.after(() => app.stop())

  const owner = await app.owner()
  const action = (tool, args) => app.action('owner', tool, args)
  const act = async (tool, args) => ok(await action(tool, args))
  const setRules = (venue_id, rules) => act('stump.venues.rules', { action: 'set', venue_id, rules })
  const makeVenue = (name, url, fields = {}) => act('stump.venues.manage', { action: 'create', kind: 'forum', name, url, status: 'ready', ...fields })
  assert.equal((await app.json('owner', '/agents/api/policy', { document: {
    schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'sends', class: 'external', do: 'autonomous' }, { id: 'growth', class: '*', do: 'autonomous' }], spend: { none: true },
  } }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic growth agent' })).body
  const agent = (tool, args) => app.mcp(token, tool, args)

  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Synthetic timetable' })
  const proof = 'https://synthetic-timetable.example/release'
  const fact = await act('stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id,
    text: 'Imports timetable rows from CSV.', kind: 'allowed', proof: { url: proof }, review_on: '2099-01-01' })
  const now = Date.now(), monday = Math.floor(now / DAY) * DAY + (8 - new Date(now).getUTCDay()) % 7 * DAY + 7 * DAY
  const due = monday + 12 * 3_600_000
  const request = (venue, extra = {}) => ({ action: 'prepare', venue_id: venue.id, product_id: product.id, person_id: owner.id, due_at: iso(due), lapse: 'expire', ...extra })
  const calendar = (venue_id, state) => act('stump.calendar.plan', { action: 'range', from: iso(due).slice(0, 10), to: iso(due + 2 * DAY).slice(0, 10), venue_id, state })

  const profile = `https://bsky.app/profile/${HANDLE}`
  const connected = await makeVenue('Synthetic own Bluesky', profile, { kind: 'own_channel', network: 'bluesky', handle: HANDLE })
  await setRules(connected.id, { posting: sourced('api'), ai_text: sourced('allowed'), self_promotion: { ...sourced('day'), detail: 'Monday' } })
  await connectedAccount(app, installationKey, ID, HANDLE, now)
  await connectedAccount(app, installationKey, 'unrelated-account', 'unrelated.bsky.social', now)
  const text = `Imports timetable rows from CSV. ${proof}`
  const draft = agentResult(await agent('stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, product_id: product.id,
    venue_id: connected.id, account_id: ID, text }))
  const route = request(connected, { item_id: draft.id, format: 'post', account_id: ID })
  assert.equal((await action(PREPARE, { ...route, account_id: 'unrelated-account' })).body.code, 'variant_mismatch')
  assert.equal((await action(PREPARE, request(connected, { format: 'post', account_id: 'unrelated-account' }))).body.code, 'route_unavailable')
  const outsideDay = await action(PREPARE, { ...route, due_at: iso(due + DAY) })
  assert.deepEqual([outsideDay.body.code, outsideDay.body.rule, outsideDay.body.source_url], ['venue_rule', 'self_promotion', RULES])
  const scheduled = { action: 'schedule', item_id: draft.id, account_id: ID, at: iso(due) }
  const publish = { action: 'publish', item_id: draft.id, account_id: ID }
  assert.equal((await action(SCHEDULE, { ...publish, account_id: 'unrelated-account' })).body.code, 'route_unavailable')
  await setRules(connected.id, { posting: { value: 'api' } })
  assert.equal((await agent(SCHEDULE, publish)).error?.code, 'route_unavailable')
  await setRules(connected.id, { posting: sourced('api') })
  assert.equal(posts.size, 0)
  const outsideSchedule = await action(SCHEDULE, { ...scheduled, at: iso(due + DAY) })
  assert.deepEqual([outsideSchedule.body.code, outsideSchedule.body.rule], ['venue_rule', 'self_promotion'])
  const decision = await action(PREPARE, route)
  assert.deepEqual([decision.body.code, decision.body.route, decision.body.source_url, decision.body.account_id, decision.body.item_id, decision.body.format, decision.body.target_url, decision.body.at],
    ['route_publish', 'publish', RULES, ID, draft.id, 'post', profile, iso(due)])
  assert.deepEqual(decision.body.next, { tool: SCHEDULE, action: 'schedule' })
  assert.equal((await agent(PREPARE, route)).error.code, 'route_publish')
  assert.equal(seen.length, 0)

  const pause = 'stump.calendar.pause'
  assert.equal((await act(pause, { action: 'pause', scope: 'account', account_id: ID })).paused, true)
  const queued = agentResult(await agent(SCHEDULE, scheduled)).item
  assert.equal(queued.state, 'paused')
  assert.equal(seen.length, 0)
  const resumed = await act(pause, { action: 'resume', scope: 'account', account_id: ID })
  assert.deepEqual(resumed.will_post.map(entry => [entry.item_id, entry.scheduled_at]), [[draft.id, iso(due)]])
  assert.deepEqual((await calendar(connected.id, 'scheduled')).items.map(row => [row.id, row.account_id, row.at]), [[draft.id, ID, iso(due)]])
  await app.scheduled(due)
  assert.equal(posts.size, 1)
  const posted = (await act('stump.ledger.search', { action: 'search', network: 'bluesky' })).items
  assert.equal(posted.length, 1)
  assert.deepEqual([posted[0].network_id, posted[0].text, posted[0].confirmation, posted[0].route, posted[0].account_id],
    [[...posts.values()][0].uri, text, 'network', 'published', ID])
  assert.deepEqual(seen.slice(0, 3).map(entry => entry[2]), [
    '/xrpc/com.atproto.repo.createRecord', '/xrpc/com.atproto.repo.getRecord', '/xrpc/app.bsky.actor.getProfile',
  ])

  // A Mastodon server has its own address. One recorded without its platform is known by the account connected there, and only there.
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,instance,owner_kind,state,credentials,network_user_id,created_at,updated_at)
    VALUES('synthetic-mastodon','mastodon','growth@social.example','https://social.example','company','connected','synthetic','7',?,?)`).bind(now, now).run()
  for (const [host, code] of [['social.example', 'route_publish'], ['elsewhere.example', 'route_unavailable']]) {
    const server = await makeVenue(host, `https://${host}`)
    await setRules(server.id, { posting: sourced('api'), ai_text: sourced('allowed') })
    const answer = await action(PREPARE, request(server, { format: 'post', account_id: 'synthetic-mastodon' }))
    assert.equal(answer.body.code, code, JSON.stringify(answer.body))
  }

  const forbidden = await makeVenue('Synthetic no promotion', 'https://synthetic-no-promotion.example')
  await setRules(forbidden.id, { posting: sourced('members_only'), self_promotion: sourced('banned') })
  const counts = () => app.db.prepare('SELECT (SELECT COUNT(*) FROM stump_items) AS items, (SELECT COUNT(*) FROM stump_handoffs) AS handoffs').first()
  const before = await counts(), requests = seen.length
  const skip = await action(PREPARE, request(forbidden, { generate: true }))
  assert.deepEqual([skip.body.code, skip.body.route, skip.body.rule, skip.body.source_url, skip.body.read_at],
    ['route_closed', 'skip', 'self_promotion', RULES, '2026-10-30'])
  assert.equal((await agent(PREPARE, request(forbidden, { generate: true }))).error.code, 'route_closed')
  assert.deepEqual(await counts(), before)
  assert.equal(seen.length, requests)

  const memberThread = profile + '/post/synthetic-thread'
  const memberVenue = await makeVenue('Synthetic members', memberThread)
  await setRules(memberVenue.id, { posting: sourced('members_only'), ai_text: sourced('allowed') })
  await act('stump.venues.members', { action: 'add', venue_id: memberVenue.id, person_id: owner.id, handle: HANDLE })
  const manually = await act('stump.drafts.write', { action: 'create', format: 'reply', person_id: owner.id, product_id: product.id,
    venue_id: memberVenue.id, account_id: ID, reply_to: { url: memberThread }, text: 'The release notes answer this question.' })
  const reserve = request(memberVenue, { item_id: manually.id, format: 'reply', thread_url: memberThread })
  const otherThread = profile + '/post/other-thread'
  assert.equal((await action(PREPARE, { ...reserve, thread_url: otherThread })).body.code, 'variant_mismatch')
  const raced = await Promise.all([agent(PREPARE, reserve), agent(PREPARE, reserve)])
  assert.equal(raced.filter(answer => !answer.error).length, 1, JSON.stringify(raced.map(answer => answer.error)))
  const handoff = agentResult(raced.find(answer => !answer.error))
  assert.deepEqual([handoff.item_id, handoff.person_id, handoff.draft_text, handoff.thread_url, handoff.state],
    [manually.id, owner.id, manually.text, reserve.thread_url, 'open'])
  const refused = raced.find(answer => answer.error).error
  assert.equal(refused.code, 'delivery_reserved')
  assert.deepEqual(handoff.delivery, { step: 'Post the checked reply by hand', reason: 'Only members post here.', rule: 'posting',
    source_url: RULES, read_at: '2026-10-30', format: 'reply', target_url: reserve.thread_url, requested_account_id: ID })
  assert.deepEqual(await counts(), { items: before.items + 1, handoffs: before.handoffs + 1 })
  assert.deepEqual((await calendar(memberVenue.id)).items.map(row => row.id), [handoff.id])
  // A rules change cannot make the same variant publish while it is in the member's queue.
  await setRules(memberVenue.id, { posting: sourced('api') })
  const cannotSchedule = await action(SCHEDULE, { ...scheduled, item_id: manually.id })
  assert.equal(cannotSchedule.body.code, 'delivery_reserved')
  assert.equal(cannotSchedule.body.handoff_id, handoff.id)
  const wrongTarget = await act('stump.drafts.write', { action: 'create', format: 'reply', person_id: owner.id, product_id: product.id,
    venue_id: memberVenue.id, account_id: ID, reply_to: { url: otherThread }, text: 'Thanks for sharing how you use calendar exports.' })
  const wrongSchedule = await action(SCHEDULE, { ...scheduled, item_id: wrongTarget.id })
  assert.equal(wrongSchedule.body.code, 'route_unavailable')
  assert.equal(wrongSchedule.body.handoff_id, undefined)
  assert.equal(seen.length, requests)

  const hackerNews = await makeVenue('Hacker News fixture', HN, { platform: 'hn' })
  await setRules(hackerNews.id, { posting: sourced('api'), ai_text: sourced('allowed') })
  await act('stump.venues.members', { action: 'add', venue_id: hackerNews.id, person_id: owner.id, handle: 'syntheticHnAuthor' })
  const hnCount = await counts()
  const story = agentResult(await agent(PREPARE, request(hackerNews, { format: 'post', generate: true })))
  const target = HN + '/item?id=72001'
  const replyArgs = request(hackerNews, { format: 'reply', thread_url: target + '#comments', text: 'Synthetic copy should never enter this brief.' })
  const reply = agentResult(await agent(PREPARE, replyArgs))
  for (const brief of [story, reply]) {
    assert.deepEqual([brief.route, brief.draft_text, brief.item_id, brief.talking_points, brief.own_words_required],
      ['handoff_brief', null, null, [], true])
    assert.deepEqual(brief.facts.map(entry => [entry.claim_id, entry.proof.url]), [[fact.id, proof]])
    assert.equal(brief.delivery.source_url, HN_RULES)
    assert.equal(brief.person_id, owner.id)
    assert.equal(JSON.stringify(brief).includes(replyArgs.text), false)
  }
  assert.equal(story.delivery.step, 'Write and post the submission')
  assert.equal(story.delivery.target_url, HN + '/submit')
  assert.equal(reply.delivery.step, 'Write and post the reply')
  assert.equal(reply.thread_url, target)
  assert.equal((await agent(PREPARE, { ...replyArgs, thread_url: target })).error.code, 'delivery_reserved')
  assert.equal((await action(PREPARE, { ...replyArgs, thread_url: HN + '/newest' })).body.code, 'invalid_arguments')
  assert.deepEqual(await counts(), { items: hnCount.items, handoffs: hnCount.handoffs + 2 })
  assert.equal(seen.length, requests)

  const parallelBrief = agentResult(await agent(PREPARE, { ...replyArgs, due_at: iso(due + DAY) }))
  assert.notEqual(parallelBrief.id, reply.id)
  const verify = (url, handoff_id = reply.id) => agent('stump.handoffs.check_link', { action: 'record', handoff_id, url })
  const replyUrl = HN + '/item?id=72002'
  const memberText = 'The release notes have the details.'
  hnPosts.set('/api/v1/items/72002', { id: 72002, type: 'comment', parent_id: 72001, author: 'someOtherAuthor', text: memberText })
  assert.equal((await verify(replyUrl)).error.code, 'author_mismatch')
  hnPosts.get('/api/v1/items/72002').author = 'syntheticHnAuthor'
  const ids = [reply.id, parallelBrief.id]
  const competing = await Promise.all(ids.map(id => verify(replyUrl, id)))
  const winner = competing.findIndex(call => !call.error)
  assert.notEqual(winner, -1, JSON.stringify(competing.map(call => call.error)))
  assert.equal(competing[1 - winner].error?.code, 'link_conflict')
  const recorded = agentResult(competing[winner])
  assert.deepEqual([recorded.url, recorded.confirmation, recorded.state], [replyUrl, 'network', 'posted'])
  const ledger = await act('stump.ledger.search', { action: 'get', entry_id: recorded.ledger_id })
  assert.deepEqual([ledger.text, ledger.person_id, ledger.venue_id, ledger.route], [memberText, owner.id, hackerNews.id, 'handed_off'])
  assert.equal(agentResult(await verify(replyUrl, ids[winner])).repeated, true)
  const receipts = (await act('stump.ledger.search', { action: 'search', network: 'hn' })).items
  assert.deepEqual(receipts.map(entry => entry.id), [recorded.ledger_id])
  assert.deepEqual(seen.slice(requests), Array.from({ length: 3 }, () => ['GET', 'https://hn.algolia.com', '/api/v1/items/72002']))

  // Direct scheduling and the due tick must agree on the current X grant and profile.
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,owner_kind,state,network_user_id,created_at,updated_at)
    VALUES('a-x','x','synthcompany','company','connected','1000001',?,?)`).bind(now, now).run()
  const own = 'https://x.com/synthcompany'
  const channel = await makeVenue('Synthetic X', own, { kind: 'own_channel', network: 'x' })
  const posting = { value: 'company_account' }
  await setRules(channel.id, { posting })
  const update = url => act('stump.venues.manage', { action: 'update', venue_id: channel.id, url })
  const x = await act('stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: 'a-x',
    venue_id: channel.id, text: 'Calendar export now keeps event notes.' })
  const scheduleX = { ...scheduled, item_id: x.id, account_id: 'a-x' }
  assert.equal((await action(SCHEDULE, scheduleX)).body.code, 'route_unavailable')
  await setRules(channel.id, { posting: sourced(posting.value) })
  await update('https://x.com/someoneelse')
  assert.equal((await action(SCHEDULE, scheduleX)).body.code, 'route_unavailable')
  await update(own)
  assert.equal((await act(SCHEDULE, scheduleX)).item.state, 'scheduled')
  await setRules(channel.id, { posting })
  await app.scheduled(due)
  const held = await act('stump.drafts.revise', { action: 'get', item_id: x.id })
  assert.deepEqual([held.state, held.hold.code], ['held', 'route_unavailable'])
  assert.equal(seen.some(([method, origin]) => method === 'POST' && origin === 'https://api.x.com'), false)
  assert.equal((await act('stump.ledger.search', { action: 'search', network: 'x', state: 'posted' })).items.length, 0)
})
