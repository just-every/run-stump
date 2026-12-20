import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

const secret = randomBytes(16).toString('hex')
const slackAddress = `https://hooks.slack.com/services/T${randomBytes(4).toString('hex')}/B${randomBytes(4).toString('hex')}/${randomBytes(12).toString('hex')}`
const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

test('a burst keeps every eligible channel across a batch boundary and Worker restart', async t => {
  const feed = watchEdge({ webhookSecret: secret })
  const worker = await stump({ restartable: true, edge: feed.edge })
  t.after(() => worker.stop())
  await worker.owner()
  const call = async args => {
    const response = await worker.action('owner', 'stump.watches.manage', { idempotency_key: crypto.randomUUID(), ...args })
    assert.equal(response.status, 200, response.body?.code)
    return response.body.result
  }
  const add = id => feed.addHn({ id, author: 'writer' + id, title: id % 5 ? 'Ask HN: which nebula crm should we pick?' : 'Nebula crm news' })
  add(99)
  const { id: watch_id } = await call({ action: 'create', name: 'Burst', terms: { all: ['nebula'] }, sources: [{ kind: 'hn' }],
    alerts: { immediate_min_relevance: 60, slack: { webhook_url: slackAddress }, webhook: { url: 'https://receiver.example.test/hook', secret } } })
  for (let id = 100; id < 132; id++) add(id)
  const poll = () => call({ action: 'poll', watch_id })
  const rows = async () => (await worker.db.prepare('SELECT * FROM stump_watch_deliveries').all()).results
  const first = await poll()
  assert.equal(first.added, 32)
  assert.equal((await rows()).length, 50)
  assert.deepEqual([first.alerts_queued, first.alerts_sent], [50, 20])
  assert.deepEqual([feed.state.slack.length, feed.state.webhooks.length], [10, 10])
  assert.equal((await poll()).added, 0)
  const snapshot = await rows()
  const observed = await call({ action: 'get', watch_id })
  assert.deepEqual(observed.delivery_counts, ['slack', 'webhook'].flatMap(channel => [
    { channel, state: 'delivered', total: 10 }, { channel, state: 'pending', total: 15 },
  ]))
  const eligible = (await worker.db.prepare('SELECT id FROM stump_findings WHERE backfill=0 AND relevance>=60').all()).results
  assert.equal(eligible.length, 25)
  for (const { id } of eligible) {
    const pair = snapshot.filter(row => row.finding_id === id)
    assert.deepEqual(pair.map(row => row.channel).sort(), ['slack', 'webhook'])
    assert.equal(pair[0].event_id, pair[1].event_id)
  }
  const pause = async action => {
    const response = await worker.action('owner', 'stump.calendar.pause', { action, ...(action === 'state' ? {} : { scope: 'all' }) })
    assert.equal(response.status, 200)
    if (action === 'state') assert.deepEqual(response.body.result.paused.map(row => row.scope), ['all'])
    else assert.equal(response.body.result.paused, action === 'pause')
  }
  await pause('pause')
  const sources = async () => (await worker.db.prepare('SELECT * FROM stump_watch_sources').all()).results
  const savedSources = await sources()
  if (process.env.STUMP_V36) {
    // No jobs or writes on the older build. Keep the same D1 and bindings.
    await worker.restart(process.env.STUMP_V36)
    await pause('state')
    const old = await call({ action: 'get', watch_id })
    assert.equal(old.findings.total, 33)
    assert.equal(old.deliveries.length, 20)
    assert.deepEqual(await rows(), snapshot)
  }
  await worker.restart()
  await pause('state')
  assert.deepEqual(await sources(), savedSources)
  assert.deepEqual(await rows(), snapshot)
  const read = []
  let cursor
  do {
    const page = await call({ action: 'get', watch_id, delivery_cursor: cursor })
    read.push(...page.deliveries)
    cursor = page.next_delivery_cursor
  } while (cursor)
  const keys = items => items.map(r => [r.event_id, r.finding_id, r.channel, r.state, r.attempts]).sort()
  assert.deepEqual(keys(read), keys(snapshot))
  await pause('resume')
  await Promise.all([worker.scheduled(Date.now()), worker.scheduled(Date.now())])
  await worker.scheduled(Date.now())
  assert.equal((await rows()).filter(row => row.state === 'delivered' && row.attempts === 1).length, 50)
  assert.deepEqual([feed.state.slack.length, feed.state.webhooks.length], [25, 25])
  assert.ok(feed.state.webhooks.every(item => item.verified && !item.duplicate && !item.body.includes('dispatch')))
  assert.deepEqual(feed.state.webhooks.map(item => JSON.parse(item.body).findings[0].id).sort(), eligible.map(row => row.id).sort())
  // A pending row from before the upgrade has no dispatch evidence. Preserve it verbatim.
  await worker.db.prepare(`INSERT INTO stump_watch_deliveries(event_id,channel,watch_id,finding_id,message,state,attempts,created_at)
    SELECT 'legacy',channel,watch_id,finding_id,json_remove(message,'$.dispatch'),'pending',0,1
    FROM stump_watch_deliveries WHERE channel='webhook' LIMIT 1`).run()
  await worker.db.prepare(`INSERT INTO stump_watch_deliveries(event_id,channel,watch_id,finding_id,message,state,attempts,next_attempt_at,created_at)
    SELECT 'old-retry',channel,watch_id,finding_id,json_remove(message,'$.dispatch'),'retry',1,0,1
    FROM stump_watch_deliveries WHERE channel='slack' LIMIT 1`).run()
  const legacy = await rows()
  await worker.scheduled(Date.now())
  assert.equal((await poll()).alerts_queued, 0)
  assert.deepEqual(await rows(), legacy)
  assert.equal(feed.state.webhooks.length, 25)
  // A scheduled poll cannot infer who approved pre-upgrade destinations.
  await worker.db.prepare(`UPDATE stump_watches SET next_poll_at=0,
    alerts=json_remove(alerts,'$.slack.actor','$.webhook.actor')`).run()
  await worker.db.prepare('UPDATE stump_watch_sources SET next_poll_at=0').run()
  add(133)
  await worker.scheduled(Date.now())
  const inherited = await call({ action: 'get', watch_id })
  assert.equal(inherited.findings.total, 34)
  assert.ok(inherited.alerts.slack.requires_confirmation && inherited.alerts.webhook.requires_confirmation)
  assert.deepEqual(await rows(), legacy)
  assert.deepEqual([inherited.alerts.slack.authority, inherited.alerts.webhook.authority], ['inherited', 'inherited'])
  const rotation = await call({ action: 'update', watch_id, alerts: { webhook: { secret } } })
  assert.equal(rotation.alerts.webhook.authority, 'inherited')
  add(134)
  assert.equal((await poll()).alerts_queued, 0)
  const mixed = await call({ action: 'update', watch_id, alerts: { webhook: { url: 'https://receiver.example.test/hook' } } })
  assert.deepEqual([mixed.alerts.slack.authority, mixed.alerts.webhook.authority], ['inherited', 'current'])
  add(136)
  assert.equal((await poll()).alerts_sent, 1)
  assert.deepEqual([feed.state.slack.length, feed.state.webhooks.length], [25, 26])
})

test('an interrupted batch resumes without replay and settings fence queued work and retries', async t => {
  const feed = watchEdge({ webhookSecret: secret })
  let hold, receiver
  const worker = await stump({ restartable: true, edge: async request => {
    if (receiver && new URL(request.url).hostname === 'receiver.example.test') {
      const gate = receiver
      receiver = null
      const reply = await feed.edge(request)
      gate.entered.resolve()
      await gate.resume.promise
      return reply
    }
    if (hold && new URL(request.url).hostname === 'hn.algolia.com') {
      const gate = hold
      hold = null
      gate.entered.resolve()
      await gate.resume.promise
    }
    return feed.edge(request)
  } })
  t.after(() => worker.stop())
  await worker.owner()
  const action = args => worker.action('owner', 'stump.watches.manage', { idempotency_key: crypto.randomUUID(), ...args })
  const call = async args => {
    const response = await action(args)
    assert.equal(response.status, 200, response.body?.code)
    return response.body.result
  }
  const { id: watch_id } = await call({ action: 'create', name: 'Recovery', terms: { all: ['quasar'] }, sources: [{ kind: 'hn' }],
    alerts: { immediate_min_relevance: 0, slack: { webhook_url: slackAddress }, webhook: { url: 'https://receiver.example.test/hook', secret } } })
  let id = 500
  const add = count => {
    for (let i = 0; i < count; i++) feed.addHn({ id: ++id, author: 'writer' + id, title: 'Quasar news' })
  }
  const poll = { action: 'poll', watch_id }
  const update = alerts => call({ action: 'update', watch_id, alerts })
  const sql = statement => worker.db.prepare(statement).run()
  const rows = async () => (await worker.db.prepare('SELECT * FROM stump_watch_deliveries').all()).results
  const counts = () => [feed.state.slack.length, feed.state.webhooks.length]
  const tick = () => worker.scheduled(Date.now())
  // Keep the first source response in flight while another poll takes an expired lease.
  const gate = { entered: Promise.withResolvers(), resume: Promise.withResolvers() }
  hold = gate
  const stale = action(poll)
  await gate.entered.promise
  try {
    assert.equal((await action(poll)).body.code, 'poll_in_progress')
    await sql('UPDATE stump_watches SET lease_until=0')
    assert.equal((await call(poll)).added, 0)
  } finally { gate.resume.resolve() }
  assert.equal((await stale).body.code, 'revision_conflict')
  add(18)
  await sql(`CREATE TRIGGER interrupt_batch BEFORE INSERT ON stump_watch_deliveries
    WHEN NEW.channel='webhook' AND (SELECT count(*) FROM stump_watch_deliveries)>=32
    BEGIN SELECT RAISE(ABORT,'synthetic interruption'); END`)
  assert.ok((await action(poll)).status >= 400)
  assert.equal((await rows()).length, 32)
  assert.equal((await call({ action: 'get', watch_id })).findings.total, 16)
  assert.deepEqual(counts(), [0, 0])
  await sql('DROP TRIGGER interrupt_batch')
  await worker.restart()
  assert.equal((await call(poll)).added, 2)
  await tick()
  await tick()
  assert.deepEqual(counts(), [18, 18])
  assert.equal(new Set(feed.state.webhooks.map(entry => entry.eventId)).size, 18)

  // Lose the local acknowledgement after the receiver accepted the request.
  await sql(`CREATE TRIGGER lose_receipt BEFORE UPDATE ON stump_watch_deliveries
    WHEN NEW.channel='webhook' AND NEW.state='delivered'
    BEGIN SELECT RAISE(ABORT,'synthetic lost receipt'); END`)
  add(1)
  assert.ok((await action(poll)).status >= 400)
  await sql('DROP TRIGGER lose_receipt')
  await worker.restart()
  await tick()
  assert.equal((await call(poll)).added, 0)
  assert.deepEqual(counts(), [19, 19])
  const uncertain = (await rows()).find(row => row.state === 'unknown')
  assert.equal(uncertain.attempts, 1)
  assert.equal((await action({ action: 'replay_delivery', event_id: uncertain.event_id })).status, 403)

  feed.state.fail.webhook = true
  add(1)
  const partial = await call(poll)
  assert.deepEqual([partial.alerts_queued, partial.alerts_sent], [2, 1])
  feed.state.fail.webhook = false
  await tick()
  assert.deepEqual(counts(), [20, 20])
  await sql("UPDATE stump_watch_deliveries SET next_attempt_at=0 WHERE state='retry'")
  await Promise.all([tick(), tick()])
  assert.deepEqual(counts(), [20, 21])
  assert.equal(feed.state.webhooks.at(-1).body, feed.state.webhooks.at(-2).body)
  assert.ok(feed.state.webhooks.at(-1).duplicate)

  add(12)
  await call(poll)
  await update({ webhook: { url: 'https://receiver.example.test/replaced' } })
  await tick()
  assert.deepEqual(counts(), [32, 31], 'only unchanged Slack drains')
  // The lost reply is no longer among the newest twenty. Follow the public
  // history through the agent door without asking the receiver to replay it.
  await worker.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')
  const { token } = (await worker.json('owner', '/app/api/agent-credentials', { name: 'Reconciliation' })).body
  const latest = await call({ action: 'get', watch_id })
  assert.ok(latest.deliveries.every(row => row.event_id !== uncertain.event_id))
  const page = await worker.mcp(token, 'stump.watches.manage', { action: 'get', watch_id, delivery_cursor: latest.next_delivery_cursor })
  const found = page.result.structuredContent.deliveries.find(row => row.event_id === uncertain.event_id && row.channel === uncertain.channel)
  assert.deepEqual([found.finding_id, found.state, found.attempts], [uncertain.finding_id, 'unknown', 1])
  assert.equal((await action({ action: 'get', watch_id, delivery_cursor: 'bad' })).status, 400)
  for (const change of ['mute', 'threshold', 'pause', 'remove']) {
    feed.state.fail.webhook = true
    add(11)
    assert.equal((await call(poll)).alerts_queued, 22)
    feed.state.fail.webhook = false
    await sql("UPDATE stump_watch_deliveries SET next_attempt_at=0 WHERE state='retry'")
    const before = counts()
    const pause = async action => assert.equal((await worker.action('owner', 'stump.calendar.pause', { action, scope: 'all' })).status, 200)
    if (change === 'mute') {
      await call({ action: 'mute', watch_id })
      await call({ action: 'mute', watch_id, muted: false })
    }
    if (change === 'threshold') {
      await update({ immediate_min_relevance: 100 })
      await update({ immediate_min_relevance: 0 })
    }
    if (change === 'pause') await pause('pause')
    if (change === 'remove') await update({ webhook: {}, slack: {} })
    await tick()
    if (change === 'pause') await pause('resume')
    await tick()
    assert.deepEqual(counts(), before, change)
  }
  await update({ webhook: { url: 'https://receiver.example.test/hook', secret } })
  // A late retryable reply after mute and unmute cannot revive a cancelled retry.
  const late = { entered: Promise.withResolvers(), resume: Promise.withResolvers() }
  receiver = late
  feed.state.fail.webhook = true
  add(1)
  const sending = call(poll)
  await late.entered.promise
  try {
    await call({ action: 'mute', watch_id })
    await call({ action: 'mute', watch_id, muted: false })
    await tick()
  } finally { late.resume.resolve() }
  assert.equal((await sending).alerts_sent, 0)
  const last = (await rows()).find(row => row.event_id === feed.state.webhooks.at(-1).eventId)
  assert.deepEqual([last.state, last.next_attempt_at, last.attempts], ['retry', null, 1])
  add(1)
  assert.equal((await call({ action: 'backfill', watch_id })).alerts_queued, 0)
  assert.equal((await call(poll)).added, 0)
})

test('each saved destination needs current authority and a deliberate address confirmation for future findings', async t => {
  const feed = watchEdge({ webhookSecret: secret })
  const app = await stump({ restartable: true, edge: async request => {
    const response = await feed.edge(request)
    return response?.status === 503 ? new Response(request.url, { status: 503 }) : response
  } })
  t.after(() => app.stop())
  await app.owner()
  const tool = 'stump.watches.manage'
  const local = (await app.json('owner', '/app/api/agent-credentials', { name: 'Watch manager' })).body
  const put = async document => {
    const saved = await app.json('owner', '/agents/api/policy', { document }, 'PUT')
    assert.equal(saved.status, 200)
    const revision = (await app.json('owner', '/agents/api/state')).body.policy.revision
    assert.equal(saved.body.revision, revision)
    return revision
  }
  const original = await put(autonomous)
  const url = 'https://receiver.example.test/hook'
  const slack = { webhook_url: slackAddress }
  const agent = async args => {
    const response = await app.mcp(local.token, tool, args)
    assert.equal(response.error?.code, undefined)
    assert.equal(response.status, 200)
    return response.result.structuredContent
  }
  const person = async args => {
    const response = await app.action('owner', tool, args)
    assert.equal(response.status, 200, response.body?.code)
    return response.body.result
  }
  const create = { action: 'create', idempotency_key: crypto.randomUUID(), name: 'Vega', terms: { all: ['vega'] },
    sources: [{ kind: 'hn' }], alerts: { immediate_min_relevance: 0, slack, webhook: { url, secret } } }
  const created = await agent(create)
  const watch_id = created.id
  const get = { action: 'get', watch_id }
  const update = alerts => ({ action: 'update', watch_id, alerts })
  const check = (watch, left, right, block = null) => {
    const shown = JSON.stringify(watch)
    for (const sensitive of [secret, url, slackAddress, local.client_id, '"actor"', '"dispatch"', '"consent"']) {
      assert.ok(!shown.includes(sensitive), 'no private address, secret or authority evidence')
    }
    for (const [channel, expected] of [['slack', left], ['webhook', right]]) {
      const info = watch.alerts[channel]
      assert.deepEqual([info.configured, info.authority, info.requires_confirmation, info.blocked_by],
        [true, expected, expected !== 'current', block])
    }
  }
  const bothDoors = async (left, right, block = null) => {
    for (const call of [person, agent]) {
      check(await call(get), left, right, block)
      check((await call({ action: 'list' })).items.find(row => row.id === watch_id), left, right, block)
    }
  }
  let id = 2000
  const poll = async (queued, sent = queued) => {
    feed.addHn({ id: ++id, author: 'writer' + id, title: 'Vega news' })
    const result = await person({ action: 'poll', watch_id })
    assert.deepEqual([result.added, result.alerts_queued, result.alerts_sent], [1, queued, sent])
  }
  const counts = () => [feed.state.slack.length, feed.state.webhooks.length]
  check(created, 'current', 'current')
  await poll(2)
  const delivered = feed.state.webhooks[0].eventId
  const agentPause = async paused => assert.equal((await app.json('owner', '/agents/api/pause', { paused })).status, 200)
  await agentPause(true)
  check(await person(get), 'current', 'current', 'agent_pause')
  assert.equal((await app.mcp(local.token, tool, update({ slack }))).error.code, 'agents_paused')
  await poll(0)
  await agentPause(false)
  await bothDoors('current', 'current')
  feed.state.fail.webhook = true
  await poll(2, 1)
  feed.state.fail.webhook = false
  const retry = (await person(get)).deliveries.find(row => row.state === 'retry')
  assert.deepEqual([retry.attempts, retry.last_error.status], [1, 503])
  assert.ok(!retry.last_error.message.includes(url))

  // The pin may advance on an identical PUT. Follow the public revision
  // either way. A genuine change and restoration must always invalidate.
  const repeated = await put(autonomous)
  const expected = repeated === original ? 'current' : 'stale'
  await bothDoors(expected, expected)
  await poll(repeated === original ? 2 : 0)
  const before = counts()
  const denied = await put({ ...autonomous, rules: [{ id: 'deny', class: 'security', do: 'blocked' }, ...autonomous.rules] })
  assert.notEqual(denied, repeated)
  await bothDoors('stale', 'stale')
  assert.equal((await app.mcp(local.token, tool, update({ slack }))).error.code, 'policy_blocked')
  assert.notEqual(await put(autonomous), denied)
  await bothDoors('stale', 'stale')
  assert.equal((await agent(create)).id, watch_id) // The original key cannot re-authorize this watch.
  await bothDoors('stale', 'stale')
  check(await person(update({ immediate_min_relevance: 0, webhook: { secret } })), 'stale', 'stale')
  assert.equal((await app.action('owner', tool, { action: 'replay_delivery', event_id: delivered })).status, 403)
  await poll(0)
  assert.deepEqual(counts(), before)

  const pause = async action => {
    const answer = await app.action('owner', 'stump.calendar.pause', { action, ...(action === 'state' ? {} : { scope: 'all' }) })
    assert.equal(answer.status, 200)
    if (action === 'state') assert.deepEqual(answer.body.result.paused.map(row => row.scope), ['all'])
  }
  await pause('pause')
  const retained = async () => Promise.all(['stump_watches', 'stump_watch_sources', 'stump_watch_deliveries', 'stump_findings']
    .map(async table => (await app.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results))
  const snapshot = await retained()
  const unchanged = async () => assert.ok(JSON.stringify(await retained()) === JSON.stringify(snapshot), 'settings, sources, bodies, attempts and findings retained')
  const blocked = await app.action('owner', tool, { ...update({ webhook: { url }, immediate_min_relevance: 100 }), sources: [] })
  assert.equal(blocked.status, 403)
  await unchanged()
  const history = await person(get)
  check(history, 'stale', 'stale', 'global_pause')
  if (process.env.STUMP_V37) {
    await app.restart(process.env.STUMP_V37)
    await pause('state')
    assert.deepEqual((await person(get)).deliveries, history.deliveries)
    await unchanged()
  }
  await app.restart()
  await pause('state')
  await unchanged()
  check(await person(get), 'stale', 'stale', 'global_pause')
  await pause('resume')
  await bothDoors('stale', 'stale')

  // Renew the second channel alone. A fresh key with the address is required.
  const renew = { ...update({ webhook: { url } }), idempotency_key: crypto.randomUUID() }
  const renewed = await agent(renew)
  check(renewed, 'stale', 'current')
  await agent(renew)
  assert.equal((await person(get)).revision, renewed.revision)
  assert.equal((await app.action('owner', tool, { action: 'replay_delivery', event_id: delivered })).status, 403)
  await bothDoors('stale', 'current')
  assert.deepEqual((await person(get)).deliveries, history.deliveries)
  await app.db.prepare("UPDATE stump_watch_deliveries SET next_attempt_at=0 WHERE state='retry'").run()
  await app.scheduled(Date.now())
  const retired = (await agent(get)).deliveries.find(row => row.event_id === retry.event_id && row.channel === retry.channel)
  assert.deepEqual([retired.finding_id, retired.state, retired.attempts, retired.next_attempt_at], [retry.finding_id, 'rejected', 1, null])
  assert.equal((await person({ action: 'poll', watch_id })).alerts_queued, 0)
  assert.deepEqual(counts(), before)
  await poll(1)
  const receipt = feed.state.webhooks.at(-1)
  assert.ok(receipt.verified && !receipt.duplicate)
  assert.equal(JSON.parse(receipt.body).findings[0].id, (await agent(get)).deliveries[0].finding_id)
  check(await person(update({ slack })), 'current', 'current')
  await pause('pause')
  check(await person(get), 'current', 'current', 'global_pause')
  await pause('resume')
  await poll(2)
  await app.scheduled(Date.now())
  assert.deepEqual(counts(), [before[0] + 1, before[1] + 2])
  assert.equal((await app.json('owner', '/app/api/agent-credentials/' + local.client_id + '/revoke', {})).body.revoked, true)
  assert.equal((await app.mcp(local.token, tool, renew)).status, 401)
  check(await person(get), 'current', 'stale')
  await poll(1)
  assert.deepEqual(counts(), [before[0] + 2, before[1] + 2])
})

test('a demoted watch manager cannot confirm an old destination through either door', async t => {
  const feed = watchEdge({ webhookSecret: secret })
  const app = await stump({ edge: feed.edge })
  t.after(() => app.stop())
  await app.owner()
  const email = app.email('manager'), tool = 'stump.watches.manage'
  const invited = await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Watch Manager', role: 'admin', connection: 'employee' })
  assert.equal(await app.signIn('manager', email), 303)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await app.json('manager', '/app/api/agent-credentials', { name: 'Watches' })).body
  const slack = { webhook_url: slackAddress }
  const created = await app.action('manager', tool, { action: 'create', name: 'Manager', alerts: { slack } })
  const watch_id = created.body.result.id
  const url = 'https://receiver.example.test/hook'
  const update = { action: 'update', watch_id, alerts: { webhook: { url, secret } } }
  const saved = (await app.mcp(token, tool, update)).result.structuredContent
  assert.deepEqual([saved.alerts.slack.authority, saved.alerts.webhook.authority], ['current', 'current'])
  assert.equal((await app.action('owner', 'stump.team.manage', { action: 'set_role', person_id: invited.body.result.id, role: 'editor' })).status, 200)
  const read = async () => (await app.action('owner', tool, { action: 'get', watch_id })).body.result
  const lost = await read()
  assert.deepEqual([lost.alerts.slack.authority, lost.alerts.webhook.authority], ['stale', 'stale'])
  assert.equal((await app.action('manager', tool, update)).status, 403)
  assert.equal((await app.mcp(token, tool, update)).error?.code, 'forbidden')
  assert.equal((await read()).revision, saved.revision)
  const renewed = (await app.action('owner', tool, { action: 'update', watch_id, alerts: { slack } })).body.result
  assert.deepEqual([renewed.alerts.slack.authority, renewed.alerts.webhook.authority], ['current', 'stale'])
})
