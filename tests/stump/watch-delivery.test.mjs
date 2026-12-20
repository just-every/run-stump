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
  await call({ action: 'update', watch_id, alerts: { webhook: { secret } } })
  add(134)
  assert.equal((await poll()).alerts_queued, 0)
  await call({ action: 'update', watch_id, alerts: { webhook: { url: 'https://receiver.example.test/hook' } } })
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
