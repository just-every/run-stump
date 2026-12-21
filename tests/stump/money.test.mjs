import assert from 'node:assert/strict'
import { test } from 'node:test'
import { heldPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { person, providers, published, scope, tool } from './engagement-edge.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const usd = amount => ({ amount, currency: 'USD' })
const facts = measure => ({ measure, currency: 'usd', counterparty: 'x' })
const money = classes => classes.find(item => item.class === 'money').facts
const decision = 'com.runeditrun/decision', receipt = 'com.runeditrun/receipt'
const blocked = { id: 'stop', class: '*', do: 'blocked' }

test('policy and the X price input reject fractions of a millionth without replacing the previous values', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const path = '/agents/api/policy'
  const put = rules => app.json('owner', path, { document: { ...heldPolicy(), rules: [blocked, ...rules] } }, 'PUT')
  const limits = [0, 0.000001, 0.000249, 0.004999, 0.005, 0.005001, 0.015, 0.2, 1, 1.000001].map((amount, i) =>
    ({ id: 'limit-' + i, class: 'money', do: 'blocked', max: usd(amount) }))
  assert.equal((await put(limits)).status, 200)
  const before = await app.json('owner', path)
  assert.deepEqual(before.body.document.rules, [blocked, ...limits])
  const prices = { post: 0.015, post_with_url: 0.2, read: 0.000249, owned_read: 0.001 }
  const set = read => app.action('owner', 'stump.setup.apps', { action: 'set_prices', network: 'x', prices: { ...prices, read } })
  assert.deepEqual((await set(prices.read)).body.result.app.prices, prices)
  for (const [cls, key, amount] of [
    ['money', 'max', 1e-7], ['money', 'max_per_day', 0.0049999], ['commitment', 'max', 0.0050001],
    ['*', 'max', 0.0050000000001], ['money', 'max', 0.1 + 0.2], ['money', 'max', 9007199254.740992],
  ]) {
    const result = await put([{ id: 'limit', class: cls, do: 'blocked', [key]: usd(amount) }])
    assert.deepEqual([result.status, result.body.code, result.body.path], [400, 'policy_document_invalid', '$.rules[1].' + key + '.amount'])
    assert.equal((await set(amount)).status, 400)
  }
  assert.equal((await put([{ id: 'count', class: 'external', do: 'blocked', max: 0.2 }])).status, 400)
  assert.deepEqual(await app.json('owner', path), before)
  assert.deepEqual((await person(app, 'stump.setup.apps', { action: 'list' })).items.find(row => row.network === 'x').prices, prices)
})

test('a pending X read, its receipt and its one usage record keep major USD units across Worker changes', async t => {
  const edge = providers()
  const prior = process.env.STUMP_PRECISION_BASE || process.cwd()
  const { app, token, adopt, context } = await paired(t, edge.edge, null, prior)
  const source = await published(app, 'x')
  const policy = heldPolicy()
  policy.rules.push({ id: 'exact', class: 'money', do: 'approval', approver: ['sponsor'], wait: 'PT1H', max: usd(0.005) })
  await adopt(policy)
  const bearer = await token(scope)
  const args = { ...(await app.mcp(bearer, tool, source)).result.structuredContent.collect, idempotency_key: crypto.randomUUID() }
  const call = () => app.mcp(bearer, tool, args)
  const held = (await call()).result._meta
  assert.deepEqual(money(held[decision].classes), {})
  assert.equal(held[receipt], undefined)
  const path = '/agents/api/approvals/' + held['com.runeditrun/approval'].id
  const read = async () => (await app.json('owner', path)).body.approval
  const pending = await read()
  assert.deepEqual(money(pending.classes), facts(0.005))
  assert.deepEqual(pending.summary.amount, { value: 0.005, currency: 'USD' })
  await app.restart(process.cwd())
  const invalid = structuredClone(policy)
  invalid.rules.at(-1).max.amount = 0.0050001
  const proposal = await policyEnvelope(context, invalid, { revision: 2, seq: 2 })
  const rejected = await app.json('business', '/api/rer/agent-policy', { policy: proposal.policy })
  assert.deepEqual([rejected.status, rejected.body.code], [400, 'policy_document_invalid'])
  const change = await app.mcp(await token('stump:setup'), 'stump.setup.apps', { action: 'set_prices', network: 'x',
    prices: { post: 0.015, post_with_url: 0.2, read: 0.0050000000001, owned_read: 0.001 } })
  assert.equal(change.error.code, 'invalid_arguments')
  assert.equal(change.result._meta['com.runeditrun/approval'], undefined)
  assert.deepEqual(await read(), pending)
  const { revision, summary_sha256 } = pending
  assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state, 'executed')
  const done = (await call()).result
  assert.equal(done.structuredContent.observation.estimated_charge_usd, 0.005)
  assert.equal(done._meta[receipt].approval_id, pending.id)
  assert.deepEqual(money(done._meta[receipt].decision.classes), facts(0.005))
  const retained = async () => ({
    approval: await read(), audit: (await app.json('owner', '/agents/api/audit?class=money')).body,
    usage: (await app.db.prepare(`SELECT classes FROM agent_door_usage WHERE EXISTS
      (SELECT 1 FROM json_each(classes) WHERE json_extract(value,'$.class')='money')`).all()).results,
  })
  const before = await retained()
  assert.equal(before.audit.differs_from_policy, 0)
  assert.deepEqual(before.audit.rows.map(row => row.outcome), ['pending', 'done', 'replayed'])
  for (const row of before.audit.rows) assert.deepEqual(money(row.classes), facts(0.005))
  assert.deepEqual(before.usage.map(row => money(JSON.parse(row.classes))), [facts(0.005)])
  for (const build of [prior, process.cwd()]) {
    await app.restart(build)
    assert.deepEqual(await retained(), before)
  }
  assert.deepEqual((await call()).result._meta[receipt], done._meta[receipt])
  assert.equal(edge.reads.length, 1)
  assert.deepEqual(edge.unexpected, [])
})

test('daily USD limits add exact prices and refuse ambiguous retained usage without altering it', async t => {
  const edge = providers()
  const now = Date.now()
  const { app, token, adopt } = await paired(t, edge.edge, () => now)
  const source = await published(app, 'x')
  const policy = heldPolicy()
  policy.rules = [blocked, policy.rules[1],
    { id: 'small', seed: 'stump', class: 'money', do: 'review', max_per_day: usd(0.3) }]
  await adopt(policy)
  const bearer = await token(scope)
  const collect = async read => {
    await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x',
      prices: { post: 0.015, post_with_url: 0.2, read, owned_read: 0.001 } })
    const plan = await app.mcp(bearer, tool, source)
    return app.mcp(bearer, tool, plan.result.structuredContent.collect)
  }
  // Retained reservations from other calls, including one in another currency.
  const retain = (id, measure, currency) => app.db.prepare(`INSERT INTO agent_door_usage
    (decision_id,at,seed,agent,classes) VALUES (?,?,'stump','prior',?)`)
    .bind(id, now, JSON.stringify([{ class: 'money', facts: { ...facts(measure), currency } }])).run()
  await retain('euro', 1, 'EUR')
  await retain('prior', 0.1, 'Usd')
  const exact = await collect(0.2)
  assert.deepEqual(money(exact.result._meta[decision].classes), facts(0.2))
  assert.equal(exact.result._meta[decision].disposition, 'review')
  await app.restart()
  const over = await collect(0.000001)
  assert.equal(over.error.code, 'policy_blocked')
  const evidence = await app.db.prepare('SELECT evidence FROM agent_door_audit WHERE id=?')
    .bind(over.result._meta[decision].id).first('evidence')
  assert.equal(JSON.parse(evidence).usage['small:money'], 0.3)
  assert.equal((await app.json('owner', '/agents/api/audit')).body.differs_from_policy, 0)

  // Two invalid amounts can sum to an exact price. Neither may be repaired.
  await retain('low', 0.0050004, 'usd')
  await retain('high', 0.0099996, 'usd')
  const records = async () => (await app.db.prepare("SELECT * FROM agent_door_usage WHERE decision_id IN ('low','high') ORDER BY decision_id").all()).results
  const before = await records()
  await app.restart()
  const ambiguous = await collect(0.000001)
  assert.equal(ambiguous.error.code, 'policy_unset')
  assert.equal(ambiguous.result._meta[receipt], undefined)
  assert.deepEqual(await records(), before)
  assert.equal(edge.reads.length, 1)
  assert.deepEqual(edge.unexpected, [])
})

for (const [prior, read, cap, expected] of [
  [4500000000.000006, 0.000072, 4500000000.000077, 'blocked'],
  [4500000000.000016, 0.000011, 4500000000.000027, 'review'],
]) test(`daily USD comparison at ${cap} is ${expected} across a restart`, async t => {
  const edge = providers(), now = Date.now()
  const { app, token, adopt } = await paired(t, edge.edge, () => now)
  const source = await published(app, 'x')
  const policy = heldPolicy()
  policy.rules = [blocked, policy.rules[1], { id: 'daily', seed: 'stump', class: 'money', do: 'review', max_per_day: usd(cap) }]
  await adopt(policy)
  await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x',
    prices: { post: 0.015, post_with_url: 0.2, read, owned_read: 0.001 } })
  const retained = JSON.stringify([{ class: 'money', facts: facts(prior) }])
  await app.db.prepare(`INSERT INTO agent_door_usage (decision_id,at,seed,agent,classes)
    VALUES ('prior',?,'stump','prior',?)`).bind(now, retained).run()
  await app.restart()
  const bearer = await token(scope)
  const plan = (await app.mcp(bearer, tool, source)).result.structuredContent
  assert.equal(plan.post_read_usd, read)
  const result = await app.mcp(bearer, tool, plan.collect)
  const meta = result.result._meta
  assert.equal(meta[decision].disposition, expected)
  if (expected === 'blocked') {
    assert.equal(result.error.code, 'policy_blocked')
    assert.equal(meta[receipt], undefined)
    assert.equal(edge.reads.length, 0)
  } else {
    assert.equal(result.result.structuredContent.observation.estimated_charge_usd, read)
    assert.ok(meta['com.runeditrun/review'].id)
    assert.deepEqual(money(meta[decision].classes), facts(read))
    assert.equal(edge.reads.length, 1)
  }
  const evidence = await app.db.prepare('SELECT evidence FROM agent_door_audit WHERE id=?').bind(meta[decision].id).first('evidence')
  assert.equal(JSON.parse(evidence).usage['daily:money'], prior)
  assert.equal(await app.db.prepare("SELECT classes FROM agent_door_usage WHERE decision_id='prior'").first('classes'), retained)
  assert.equal((await app.json('owner', '/agents/api/audit')).body.differs_from_policy, 0)
  assert.deepEqual(edge.unexpected, [])
})

for (const origin of ['price table', 'approval facts']) test(`an ambiguous amount in the ${origin} stops a retained X approval before the read`, async t => {
  const edge = providers(), prior = process.env.STUMP_PRECISION_BASE || process.cwd()
  const { app, token, adopt } = await paired(t, edge.edge, null, prior)
  const source = await published(app, 'x')
  await adopt(heldPolicy())
  const prices = { post: 0.015, post_with_url: 0.2, read: 0.015, owned_read: 0.001 }
  await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x', prices })
  const bearer = await token(scope)
  const plan = (await app.mcp(bearer, tool, source)).result.structuredContent
  const held = (await app.mcp(bearer, tool, plan.collect)).result._meta
  const path = '/agents/api/approvals/' + held['com.runeditrun/approval'].id
  const read = async () => (await app.json('owner', path)).body.approval
  const pending = await read()
  assert.deepEqual(money(pending.classes), facts(0.015))
  assert.deepEqual(pending.summary.amount, { value: 0.015, currency: 'USD' })
  // Keep the revision fixed so only the ambiguous amount can stop the read.
  const ambiguous = 0.0150000000001
  if (origin === 'price table') {
    await app.db.prepare("UPDATE stump_network_apps SET prices=? WHERE network='x'").bind(JSON.stringify({ ...prices, read: ambiguous })).run()
  } else {
    const index = pending.classes.findIndex(item => item.class === 'money')
    await app.db.prepare('UPDATE agent_door_approvals SET saved=json_set(saved,?,?) WHERE id=?')
      .bind(`$.classes[${index}].facts.measure`, ambiguous, pending.id).run()
  }
  const retained = await read()
  assert.deepEqual(money(retained.classes), facts(origin === 'price table' ? 0.015 : ambiguous))
  const table = () => app.db.prepare("SELECT prices FROM stump_network_apps WHERE network='x'").first('prices')
  const before = await table()
  await app.restart(process.cwd())
  assert.deepEqual(await read(), retained)
  if (origin === 'price table') {
    const rejected = await app.action('owner', tool, source)
    assert.deepEqual([rejected.status, rejected.body.code, rejected.body.field], [409, 'conflict', 'read'])
  }
  const { revision, summary_sha256 } = pending
  const refused = (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  assert.equal(refused.state, 'refused')
  assert.deepEqual(refused.classes, retained.classes)
  assert.equal(edge.reads.length, 0)
  assert.equal(await app.db.prepare(`SELECT count(*) AS n FROM agent_door_usage, json_each(classes)
    WHERE json_extract(value,'$.class')='money'`).first('n'), 0)
  for (const build of [prior, process.cwd()]) {
    await app.restart(build)
    assert.deepEqual(await read(), refused)
    assert.equal(await table(), before)
  }
  assert.deepEqual(edge.unexpected, [])
})
