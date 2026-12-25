import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autonomousPolicy, heldPolicy, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'
import { paired } from './paired.mjs'
import { analytics, person, providers, published, scope, tool } from './engagement-edge.mjs'

test('review, spending limits, Pause and durable Business authority govern the actual observation', async t => {
  const edge = providers()
  const { app, token, adopt, context, sync, settings } = await paired(t, edge.edge)
  const source = await published(app, 'x')
  const policy = autonomousPolicy()
  const reviewed = { ...policy, reviewers: ['sponsor'], rules: [...policy.rules,
    { id: 'small', seed: 'stump', class: 'money', do: 'review', max_per_day: { amount: 0.005, currency: 'USD' } },
    { id: 'stop', class: 'money', do: 'blocked' }] }
  await adopt(reviewed)
  const iat = Math.floor(Date.now() / 1000), jti = crypto.randomUUID()
  const agent = await token(scope, { iat, jti, exp: iat + 300 })
  const run = (args, who = agent) => app.mcp(who, tool, args)
  const plan = async who => (await run(source, who)).result.structuredContent.collect
  const first = await plan()
  const pause = (action, scope) => person(app, 'stump.calendar.pause', { action, scope,
    ...(scope === 'account' ? { account_id: source.account_id } : {}) })
  for (const level of ['account', 'all']) {
    await pause('pause', level)
    assert.equal(await plan(), null)
    assert.equal((await run(first)).error.code, 'conflict')
    await pause('resume', level)
  }
  await adopt(reviewed, { paused: true })
  assert.equal((await run(first)).error.code, 'agents_paused')
  await adopt(reviewed)
  assert.equal(edge.reads.length, 0)
  const done = await run(await plan())
  assert.equal(done.result._meta['com.runeditrun/decision'].disposition, 'review')
  assert.equal(edge.reads.length, 1)
  const audit = (await app.json('owner', '/agents/api/audit?class=money')).body.rows
  assert.ok(audit.some(row => row.review?.id && row.resource.id === source.entry_id))
  assert.equal((await run(await plan())).error.code, 'policy_blocked')
  const { privateKey, kid, installationId } = context.signer
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: app.origin, aud: app.origin, installation_id: installationId, business: context.business,
    token_id: jti, token_exp: iat + 300, iat, exp: iat + 300,
  })
  assert.equal((await app.json('business', '/api/rer/agent-access/revoke', { revocation })).status, 200)
  await app.restart()
  assert.equal((await run(source)).status, 401)
  const fresh = await token(scope)
  assert.equal((await run(await plan(fresh), fresh)).error.code, 'policy_blocked')
  await adopt(heldPolicy(), { revision: 2 })
  async function hold(who) {
    const answer = await run(await plan(who), who)
    const approval = answer.result._meta['com.runeditrun/approval'] ?? answer.result.structuredContent.approval
    const path = '/agents/api/approvals/' + approval.id
    const { state, revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    assert.equal(state, 'pending')
    return () => app.json('owner', path + '/approve', { revision, summary_sha256 })
  }
  const change = await hold(fresh)
  await person(app, 'stump.ledger.correct', { action: 'correct', entry_id: source.entry_id, campaign: 'edited', note: 'Campaign correction' })
  assert.equal((await change()).body.approval.state, 'refused')
  assert.equal(edge.reads.length, 1)
  assert.equal((await (await hold(fresh))()).body.approval.state, 'executed')
  assert.equal(edge.reads.length, 2)
  const withdraw = await hold(fresh)
  await adopt(heldPolicy(), { revision: 2, revoked: { consents: [context.consent], agents: [] } })
  assert.equal((await run(source, fresh)).status, 401)
  const withdrawn = (await withdraw()).body.approval
  assert.deepEqual([withdrawn.state, withdrawn.code], ['refused', 'approval_authority_lost'])
  const replacement = await token(scope, { consent: 'new-consent' })
  const stop = await hold(replacement)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await run(source, replacement)).status, 401)
  assert.equal((await stop()).body.approval.code, 'sponsor_unavailable')
  assert.equal(edge.reads.length, 2)
  assert.deepEqual(edge.unexpected, [])
})

test('a month of posts is read after one yes: the owner sees the whole price, each post is read once, and a pause part-way stops the rest', async t => {
  const edge = providers()
  const { app, token, adopt } = await paired(t, edge.edge)
  await adopt(heldPolicy())
  const agent = await token(scope)
  const first = await published(app, 'x'), { account_id } = first
  for (const text of ['Fresh soup today: leek and potato.', 'The Mill Lane branch opens at eight tomorrow.']) {
    const draft = await person(app, 'stump.drafts.write', { action: 'create', format: 'post', person_id: (await app.owner()).id, account_id, network: 'x', text })
    assert.equal((await person(app, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id })).item.state, 'posted')
  }
  const member = await published(app, 'linkedin')
  const { items } = await person(app, 'stump.ledger.search', { action: 'search', account_id, state: 'posted' })
  const posts = [...items.map(item => ({ entry_id: item.id, account_id })), { entry_id: member.entry_id, account_id: member.account_id }]
  const ask = async args => {
    const answer = await app.mcp(agent, tool, args), path = '/agents/api/approvals/' + answer.result._meta['com.runeditrun/approval'].id
    const { summary, revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return { summary, yes: () => app.json('owner', path + '/approve', { revision, summary_sha256 }) }
  }
  const args = { action: 'collect_many', posts, idempotency_key: crypto.randomUUID() }
  const { summary, yes } = await ask(args)
  assert.equal(Number(summary.amount.value), 0.015)
  assert.ok(items.every(item => summary.items.some(line => line.startsWith(`"${item.text.slice(0, 20)}`))), 'whoever pays for the reading sees which posts it is about')
  assert.equal(edge.reads.length, 0)
  assert.equal((await yes()).body.approval.state, 'executed')
  assert.equal(edge.reads.length, 3)
  const done = (await app.mcp(agent, tool, args)).result.structuredContent
  assert.deepEqual(done.read.map(row => [row.entry_id, row.observation.metrics.impressions]), items.map(item => [item.id, 302]))
  assert.deepEqual(done.skipped.map(row => [row.entry_id, row.reason]), [[member.entry_id, 'missing_scope']])
  assert.equal(edge.reads.length, 3, 'asking again for the answer reads nothing again')
  const again = await ask({ ...args, idempotency_key: crypto.randomUUID() })
  edge.onX = () => person(app, 'stump.calendar.pause', { action: 'pause', scope: 'all' })
  await again.yes()
  assert.equal(edge.reads.length, 4, 'nothing is read, or paid for, after the pause')
  assert.deepEqual(edge.unexpected, [])
})

test('read-only recovery and return keep both histories, the original ledger, Pause and replay evidence', async t => {
  const edge = providers()
  edge.linkedin = analytics
  const { app, token, adopt } = await paired(t, edge.edge)
  await adopt(autonomousPolicy())
  const agent = await token(scope)
  const sources = [await published(app, 'x'), await published(app, 'linkedin')]
  const run = async args => (await app.mcp(agent, tool, args)).result.structuredContent
  const requests = []
  for (const source of sources) {
    const args = { ...(await run(source)).collect, idempotency_key: crypto.randomUUID() }
    const result = await run(args)
    assert.ok(result.observation.metrics)
    requests.push({ args, result })
  }
  await person(app, 'stump.calendar.pause', { action: 'pause', scope: 'all' })
  const retained = async () => ({
    pause: (await person(app, 'stump.calendar.pause', { action: 'state' })).paused,
    ledger: await person(app, 'stump.ledger.search', { action: 'search', state: 'posted' }),
    audit: (await app.json('owner', '/agents/api/audit')).body.rows.filter(row => row.tool === tool && row.outcome === 'done'),
  })
  const before = await retained()
  assert.equal(before.pause[0].scope, 'all')
  if (process.env.STUMP_V41) {
    await app.restart(process.env.STUMP_V41)
    assert.deepEqual(await retained(), before)
    assert.ok((await app.action('owner', tool, sources[0])).status >= 400)
  }
  await app.restart()
  assert.deepEqual(await retained(), before)
  for (const { args, result } of requests) {
    const source = sources.find(item => item.entry_id === args.entry_id)
    const history = await run(source)
    assert.equal(history.blocked_by, 'publishing_paused')
    assert.deepEqual(history.observations, [result.observation])
    assert.deepEqual(await run(args), result)
  }
  assert.equal(edge.reads.length, 7)
  assert.deepEqual(edge.unexpected, [])
})

test('concurrent calls consume one selection and an in-flight Pause fences the next member request', async t => {
  const edge = providers()
  edge.linkedin = analytics
  const { app, adopt, token } = await paired(t, edge.edge)
  await adopt(autonomousPolicy())
  const bearer = await token(scope)
  const post = await published(app, 'x')
  const { collect } = await person(app, tool, post)
  const race = await Promise.all([app.action('owner', tool, collect), app.action('owner', tool, collect)])
  assert.equal(race.filter(response => response.status === 200).length, 1)
  assert.equal((await person(app, tool, post)).observations.length, 1)
  assert.equal(edge.reads.length, 1)
  const member = await published(app, 'linkedin')
  const read = async args => (await app.mcp(bearer, tool, args)).result.structuredContent
  const ready = await read(member)
  edge.onRead = () => person(app, 'stump.calendar.pause', { action: 'pause', scope: 'account', account_id: member.account_id })
  const result = await read(ready.collect)
  assert.equal(result.observation.status, 'stale')
  assert.equal(result.observation.metrics, null)
  assert.equal((await read(member)).blocked_by, 'publishing_paused')
  assert.equal(edge.reads.length, 2)
  assert.deepEqual(edge.unexpected, [])
})
