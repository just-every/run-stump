import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { paired } from './paired.mjs'
import { analytics, connect, person, providers, published, scope, tool } from './engagement-edge.mjs'

async function manager(t) {
  const edge = providers()
  const business = await paired(t, edge.edge)
  const { app, token, adopt } = business
  await adopt(autonomousPolicy())
  const bearer = await token(scope)
  async function call(args, grant = bearer) {
    const response = await app.mcp(grant, tool, args)
    assert.equal(response.status, 200)
    assert.equal(response.error?.code, undefined)
    assert.ok(response.result.structuredContent)
    return response.result.structuredContent
  }
  t.after(() => assert.deepEqual(edge.unexpected, []))
  return { ...business, call, edge, bearer }
}

test('a delegated X observation is priced, bound to the original post and replayed only once', async t => {
  const { app, token, edge, call, bearer, context } = await manager(t)
  const source = await published(app, 'x')
  const ledger = await token('stump:ledger')
  assert.ok(!(await app.mcp(ledger)).result.tools.some(item => item.name === tool))
  assert.deepEqual((await app.mcp(bearer)).result.tools.map(item => item.name), [tool])
  assert.equal((await app.mcp(ledger, tool, source)).status, 403)
  const managerAccess = await token(scope + ' stump:accounts stump:ledger')
  const accounts = (await app.mcp(managerAccess, 'stump.accounts.connect', { action: 'list' })).result.structuredContent.items
  const account_id = accounts.find(row => row.network === 'x' && row.state === 'connected').id
  const ledgerSearch = { action: 'search', account_id, state: 'posted', route: 'published' }
  const entries = (await app.mcp(managerAccess, 'stump.ledger.search', ledgerSearch)).result.structuredContent.items
  assert.equal(entries.length, 1)
  assert.equal(entries[0].confirmation, 'network')
  const first = await call({ action: 'history', entry_id: entries[0].id, account_id }, managerAccess)
  assert.equal(first.network_id, entries[0].network_id)
  assert.equal(first.post_read_usd, 0.005)
  assert.deepEqual(first.observations, [])
  await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x', prices: { post: 0.015, post_with_url: 0.2, read: 0.007, owned_read: 0.001 } })
  const { collect } = await call(source)
  const refusal = async args => (await app.mcp(bearer, tool, args)).error?.code
  assert.equal(await refusal(first.collect), 'revision_conflict')
  assert.equal(await refusal({ ...collect, network_id: '42' }), 'revision_conflict')
  assert.equal(await refusal({ ...collect, account_id: 'other' }), 'not_found')
  assert.equal(await refusal({ ...collect, expected_revision: 42 }), 'revision_conflict')
  assert.equal(await refusal({ ...collect, metrics: { likes: 50 } }), 'undeclared_arguments')
  assert.equal((await app.mcp(ledger, tool, collect)).status, 403)
  assert.equal(edge.reads.length, 0)
  const args = { ...collect, idempotency_key: crypto.randomUUID() }
  // Discard the manager's response, restart with the same stores and retry.
  await app.mcp(bearer, tool, args)
  await app.restart()
  const { observation } = await call(args)
  assert.deepEqual(edge.reads, [`https://api.x.com/2/tweets/${collect.network_id}?tweet.fields=author_id,public_metrics,non_public_metrics`])
  assert.deepEqual(observation.metrics, { likes: 0, reposts: 3, replies: 2, quotes: null, bookmarks: null, impressions: 302, engagements: null, link_clicks: 7 })
  assert.equal(observation.estimated_charge_usd, 0.007)
  assert.equal(observation.status, 'partial')
  assert.ok(Date.parse(observation.read_at))
  assert.equal(await refusal(collect), 'revision_conflict')
  assert.equal(await refusal({ ...args, network_id: '42' }), 'idempotency_conflict')
  const audit = (await app.json('owner', '/agents/api/audit?class=money')).body
  assert.equal(audit.differs_from_policy, 0)
  const rows = audit.rows.filter(row => row.idempotency_key === args.idempotency_key)
  const done = rows.find(row => row.outcome === 'done')
  assert.deepEqual(done.resource, { kind: 'ledger', id: source.entry_id })
  assert.equal(done.operation_id, observation.operation_id)
  assert.equal(done.consent, context.consent)
  assert.equal(done.agent.id, context.agentId)
  assert.deepEqual(done.classes.at(-1).facts, { measure: 0.007, counterparty: 'x', currency: 'usd' })
  assert.ok(rows.some(row => row.outcome === 'replayed'))
  const get = () => person(app, 'stump.ledger.search', { action: 'get', entry_id: source.entry_id })
  const entry = await get()
  assert.equal(entry.charge_usd, 0.015)
  assert.equal(entry.results, null)
  edge.mode = 'full'
  const later = (await call((await call(source)).collect)).observation
  assert.equal(later.status, 'observed')
  assert.equal(later.metrics.likes, 11)
  assert.equal(later.metrics.engagements, 49)
  assert.ok(Date.parse(later.read_at) > Date.parse(observation.read_at))
  assert.deepEqual((await call(source)).observations, [later, observation])
  assert.deepEqual((await call({ ...source, before: later.sequence })).observations, [observation])
  for (const [mode, status] of [['wrong', 'ambiguous_identity'], ['lost', 'network_error'], ['limited', 'rate_limited']]) {
    edge.mode = mode
    const next = await call(source)
    const attempt = await call(next.collect)
    assert.equal(attempt.observation.status, status)
    assert.equal(attempt.observation.metrics, null)
  }
  const limited = await call(source)
  assert.equal(limited.collect, null)
  assert.ok(Date.parse(limited.retry_at) > Date.now())
  assert.deepEqual(limited.observations.at(-1), observation)
  assert.deepEqual((await get()).traffic, entry.traffic)
  await person(app, 'stump.ledger.correct', { action: 'correct', entry_id: source.entry_id, network_id: '42', note: 'Different link supplied' })
  const changed = await call(source)
  assert.equal(changed.blocked_by, 'receipt_changed')
  assert.equal(changed.network_id, collect.network_id)
  assert.deepEqual(changed.observations, limited.observations)
  assert.equal(edge.reads.length, 5)
})

test('LinkedIn needs actual member analytics access and matches the entity and metric on every TOTAL', async t => {
  const { app, edge, call, bearer } = await manager(t)
  const source = await published(app, 'linkedin')
  const basic = await call(source)
  assert.equal(basic.blocked_by, 'missing_scope')
  assert.equal(basic.collect, null)
  assert.equal(edge.reads.length, 0)
  edge.linkedin = analytics
  assert.equal(await connect(app, 'linkedin'), source.account_id)
  const plan = await call(source)
  const args = { ...plan.collect, idempotency_key: crypto.randomUUID() }
  const result = await call(args)
  assert.deepEqual(result.observation.metrics, { comments: null, impressions: 38, reactions: 0, reshares: 38, saves: 38, link_clicks: 38 })
  assert.equal(result.observation.estimated_charge_usd, null)
  assert.deepEqual(await call(args), result)
  const entity = '(share:' + encodeURIComponent(plan.network_id) + ')'
  assert.deepEqual(edge.reads, ['IMPRESSION', 'REACTION', 'COMMENT', 'RESHARE', 'POST_SAVE', 'LINK_CLICKS'].map(metric =>
    [`https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&aggregation=TOTAL&queryType=${metric}`, '202610', '2.0.0']))
  const old = (await call(source)).collect
  edge.linkedin = 'r_member_social,w_member_social'
  await connect(app, 'linkedin')
  assert.equal((await app.mcp(bearer, tool, old)).error.code, 'revision_conflict')
  assert.equal((await call(source)).blocked_by, 'missing_scope')
  assert.equal(edge.reads.length, 6)
  edge.linkedin = analytics
  await connect(app, 'linkedin')
  for (const [mode, status] of [['wrong', 'ambiguous_identity'], ['limited', 'rate_limited']]) {
    edge.mode = mode
    const { observation } = await call((await call(source)).collect)
    assert.equal(observation.status, status)
    if (mode === 'wrong') assert.equal(observation.metrics, null)
    else {
      assert.equal(observation.metrics.impressions, 38)
      assert.equal(observation.metrics.reactions, null)
      assert.ok(Date.parse(observation.retry_at) > Date.now())
    }
  }
  const history = await call(source)
  assert.deepEqual(history.observations.at(-1), result.observation)
  assert.equal(history.collect, null)
  assert.equal(edge.reads.length, 9)
})

test('scope omission, narrowing during X refresh and rejected LinkedIn access never supply counts', async t => {
  const { app, edge, call } = await manager(t)
  const other = await published(app, 'x', 'Guests can move their own bookings.')
  const x = await published(app, 'x')
  // Reads that waited for a yes past the two hours of X's access all run: the refresh the first one makes does not void the next.
  edge.ttl = 2
  await connect(app, 'x')
  edge.ttl = 7200
  const waiting = [(await call(x)).collect, (await call(other)).collect]
  for (const read of waiting) assert.equal((await call(read)).observation.status, 'partial')
  // A read and a post that need the refresh at the same moment both run, and the account stays connected.
  const draft = await person(app, 'stump.drafts.write', { action: 'create', format: 'post', account_id: x.account_id, network: 'x', text: 'Studios can close a day early.' })
  edge.ttl = 2
  await connect(app, 'x')
  edge.ttl = 7200
  const { collect } = await call(x)
  const [read, sent] = await Promise.all([call(collect), person(app, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: x.account_id })])
  assert.deepEqual([read.observation.status, sent.item.state], ['partial', 'posted'])
  edge.x = undefined
  await connect(app, 'x')
  assert.equal((await call(x)).blocked_by, 'missing_scope')
  edge.x = 'tweet.read users.read offline.access'
  edge.ttl = 2
  await connect(app, 'x')
  edge.x = 'tweet.read offline.access'
  edge.ttl = 7200
  const changed = await call((await call(x)).collect)
  assert.equal(changed.observation.status, 'missing_scope')
  assert.equal((await call(x)).collect, null)
  edge.x = 'tweet.read users.read'
  await connect(app, 'x')
  edge.mode = 'expired'
  const expired = await call((await call(x)).collect)
  assert.equal(expired.observation.status, 'access_expired')
  assert.equal((await call(x)).blocked_by, 'access_expired')
  await person(app, 'stump.accounts.connect', { action: 'disconnect', account_id: x.account_id })
  assert.equal((await call(x)).blocked_by, 'account_not_connected')
  edge.linkedin = analytics
  edge.kind = 'ugcPost'
  const li = await published(app, 'linkedin')
  edge.mode = 'full'
  const ugc = await call((await call(li)).collect)
  assert.equal(ugc.observation.status, 'observed')
  assert.equal(ugc.observation.metrics.reactions, 0)
  assert.equal(ugc.observation.metrics.comments, 38)
  edge.mode = 'denied'
  const denied = await call((await call(li)).collect)
  assert.equal(denied.observation.status, 'access_denied')
  assert.equal(denied.observation.metrics, null)
  const after = await call(li)
  assert.equal(after.collect, null)
  assert.doesNotMatch(JSON.stringify(after), /discard-this-provider-detail/)
  assert.equal(edge.reads.length, 11)
  assert.deepEqual(after.observations.at(-1), ugc.observation)
  assert.match(edge.reads[4][0], /entity=\(ugc:urn%3Ali%3AugcPost%3A\d+\)/)
})
