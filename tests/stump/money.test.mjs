import assert from 'node:assert/strict'
import { test } from 'node:test'
import { heldPolicy, policyEnvelope, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'
import { person, providers, published, scope, tool } from './engagement-edge.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const usd = amount => ({ amount, currency: 'USD' })
const facts = measure => ({ measure, currency: 'usd', counterparty: 'x' })
const money = classes => classes.find(item => item.class === 'money').facts
const decision = 'com.runeditrun/decision', receipt = 'com.runeditrun/receipt'
const blocked = { id: 'stop', class: '*', do: 'blocked' }

test('policy and the X price input reject fractions of a millionth without replacing the previous values', async t => {
  const prior = process.env.STUMP_PRECISION_BASE || process.cwd()
  const app = await stump({ checkout: prior, restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const path = '/agents/api/policy'
  const put = rules => app.json('owner', path, { document: { ...heldPolicy(), rules: [blocked, ...rules] } }, 'PUT')
  const limits = [0, 0.000001, 0.000249, 0.004999, 0.005, 0.005001, 0.015, 0.2, 1, 1.000001, 8589934591.999999].map((amount, i) =>
    ({ id: 'limit-' + i, class: 'money', do: 'blocked', max: usd(amount) }))
  assert.equal((await put(limits)).status, 200)
  const before = await app.json('owner', path)
  assert.deepEqual(before.body.document.rules, [blocked, ...limits])
  const prices = { post: 0.015, post_with_url: 0.2, read: 0.000249, owned_read: 0.001 }
  const set = read => app.action('owner', 'stump.setup.apps', { action: 'set_prices', network: 'x', prices: { ...prices, read } })
  assert.deepEqual((await set(prices.read)).body.result.app.prices, prices)
  await app.restart(process.cwd())
  assert.deepEqual(await app.json('owner', path), before)
  for (const [cls, key, amount] of [
    ['money', 'max', JSON.rawJSON('0.0050000000000000001')], ['money', 'max_per_day', JSON.rawJSON('1e-400')],
    ['money', 'max', 8589934592], ['money', 'max', 0.0050001],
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
  // Extra digits that JSON.parse alone would round away must fail even
  // when the signed revision names the resulting canonical document.
  const raw = JSON.rawJSON('0.0050000000000000001')
  const { payload } = await policyEnvelope(context, policy, { revision: 2, seq: 2 })
  const proposed = structuredClone(payload)
  proposed.document.rules.at(-1).max.amount = raw
  const signed = await signJws(context.signer.privateKey, context.signer.kid, 'rer-agent-policy+jwt', proposed)
  const invalidRaw = await app.json('business', '/api/rer/agent-policy', { policy: signed })
  assert.deepEqual([invalidRaw.status, invalidRaw.body.code], [400, 'policy_document_invalid'])
  const price = await app.mcp(await token('stump:setup'), 'stump.setup.apps', { action: 'set_prices', network: 'x',
    prices: { post: 0.015, post_with_url: 0.2, read: raw, owned_read: 0.001 } })
  assert.equal(price.error.code, 'invalid_arguments')
  assert.equal(price.result._meta['com.runeditrun/approval'], undefined)
  const page = await (await app.request('owner', '/agents/approvals/' + pending.id)).text()
  assert.match(page, /Policy amount USD 0\.005 \(0\.005 major units\)/)
  assert.match(page, /Amount: USD 0\.005/)
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM agent_door_usage WHERE classes LIKE '%money%'").first('n'), 0)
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
  // Withdraw a second fractional hold, then isolate both builds. During
  // this reversal read only D1, with no requests or jobs on the old Worker.
  const next = (await app.mcp(bearer, tool, source)).result.structuredContent.collect
  const wait = (await app.mcp(bearer, tool, next)).result._meta['com.runeditrun/approval']
  const target = '/agents/api/approvals/' + wait.id
  const second = (await app.json('owner', target)).body.approval
  assert.deepEqual(money(second.classes), facts(0.005))
  await adopt(policy, { revoked: { consents: [context.consent], agents: [] } })
  const closed = (await app.json('owner', target)).body.approval
  assert.deepEqual([closed.state, closed.code], ['refused', 'approval_authority_lost'])
  await person(app, 'stump.calendar.pause', { action: 'pause', scope: 'all' })
  const snapshot = async () => Promise.all([
    'SELECT id,state,saved,result FROM agent_door_approvals ORDER BY id',
    'SELECT decision_id,state,outcome FROM agent_door_calls ORDER BY decision_id',
    'SELECT row,evidence FROM agent_door_audit ORDER BY sequence',
    'SELECT decision_id,classes FROM agent_door_usage ORDER BY decision_id',
    'SELECT operation_id,status,charge_micro FROM stump_post_engagement ORDER BY sequence',
    'SELECT id,usd_micro FROM stump_network_calls ORDER BY id',
    "SELECT prices FROM stump_network_apps WHERE network='x'",
  ].map(async sql => (await app.db.prepare(sql).all()).results))
  const stopped = await snapshot()
  for (const build of [prior, process.cwd()]) {
    await app.restart(build)
    assert.deepEqual(await snapshot(), stopped)
  }
  assert.equal((await person(app, 'stump.calendar.pause', { action: 'state' })).paused[0].scope, 'all')
  assert.deepEqual((await app.json('owner', target + '/approve', {
    revision: second.revision, summary_sha256: second.summary_sha256,
  })).body.approval, closed)
  assert.equal((await app.mcp(bearer, tool, source)).status, 401)
  assert.deepEqual((await retained()).usage, before.usage)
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
  // An invalid record outside this UTC day, seed or currency is not a
  // matching reservation.
  for (const [id, at, seed] of [['past', now - 86400000, 'stump'], ['future', now + 86400000, 'stump'], ['other', now, 'another']]) {
    await app.db.prepare('INSERT INTO agent_door_usage (decision_id,at,seed,agent,classes) VALUES (?,?,?,?,?)')
      .bind(id, at, seed, 'prior', JSON.stringify([{ class: 'money', facts: facts(0.0050001) }])).run()
  }
  await retain('euro', 1, 'EUR')
  await retain('prior', 0.1, 'Usd')
  // A pre-effect refusal releases its own reservation. The audit still
  // identifies the exact amount that was weighed.
  await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x',
    prices: { post: 0.015, post_with_url: 0.2, read: 0.000249, owned_read: 0.000251 } })
  const refused = await app.mcp(await token('stump:inbox'), 'stump.inbox.read',
    { action: 'poll', account_id: source.account_id, entry_id: source.entry_id })
  assert.equal(refused.error.code, 'invalid_arguments')
  const refusedId = refused.result._meta[decision].id
  assert.equal(await app.db.prepare('SELECT 1 FROM agent_door_usage WHERE decision_id=?').bind(refusedId).first(), null)
  const refusal = await app.db.prepare('SELECT row FROM agent_door_audit WHERE id=?').bind(refusedId).first('row')
  assert.deepEqual(money(JSON.parse(refusal).classes), facts(0.05))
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
  const { app, token, adopt, sync, settings } = await paired(t, edge.edge, () => now, process.cwd())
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
  const query = { ...source, idempotency_key: crypto.randomUUID() }
  const plan = (await app.mcp(bearer, tool, query)).result.structuredContent
  assert.equal(plan.post_read_usd, read)
  const args = { ...plan.collect, idempotency_key: crypto.randomUUID() }
  const result = await app.mcp(bearer, tool, args)
  const meta = result.result._meta
  assert.equal(meta[decision].disposition, expected)
  if (expected === 'blocked') {
    assert.equal(result.error.code, 'policy_blocked')
    assert.equal(meta[receipt], undefined)
    assert.equal(edge.reads.length, 0)
  } else {
    assert.equal(result.result.structuredContent.observation.estimated_charge_usd, read)
    assert.ok(meta['com.runeditrun/review'].id)
    const original = async () => app.db.prepare('SELECT decision_id,outcome FROM agent_door_calls WHERE key=?')
      .bind(args.idempotency_key).first()
    const stored = await original()
    assert.equal(stored.decision_id, meta[decision].id)
    assert.deepEqual(JSON.parse(stored.outcome).review, meta['com.runeditrun/review'])
    await app.restart()
    const retry = await app.mcp(bearer, tool, args)
    assert.equal(retry.error?.code, undefined)
    assert.deepEqual(retry.result.structuredContent, result.result.structuredContent)
    assert.deepEqual(retry.result._meta['com.runeditrun/review'], meta['com.runeditrun/review'])
    assert.deepEqual(await original(), stored)
    // History is a read on the same mixed tool. Even the same key gets fresh data.
    const next = (await app.mcp(bearer, tool, query)).result.structuredContent
    assert.deepEqual(next.observations, [result.result.structuredContent.observation])
    assert.equal((await app.mcp(bearer, tool, next.collect)).error.code, 'policy_blocked')
    const charges = await app.db.prepare("SELECT decision_id FROM agent_door_usage WHERE agent!='prior' AND classes LIKE '%money%'").all()
    assert.deepEqual(charges.results, [{ decision_id: meta[decision].id }])
    assert.deepEqual(money(meta[decision].classes), facts(read))
    assert.equal(edge.reads.length, 1)
  }
  const evidence = await app.db.prepare('SELECT evidence FROM agent_door_audit WHERE id=?').bind(meta[decision].id).first('evidence')
  assert.equal(JSON.parse(evidence).usage['daily:money'], prior)
  assert.equal(await app.db.prepare("SELECT classes FROM agent_door_usage WHERE decision_id='prior'").first('classes'), retained)
  assert.equal((await app.json('owner', '/agents/api/audit')).body.differs_from_policy, 0)
  if (expected === 'blocked') {
    // The new reservation would cross 2^33. Then a retained carry puts
    // the prior total itself at 2^33. Neither may fall through a rule.
    const retain = (id, measure) => app.db.prepare(`INSERT INTO agent_door_usage
      (decision_id,at,seed,agent,classes) VALUES (?,?,'stump','prior',?)`)
      .bind(id, now, JSON.stringify([{ class: 'money', facts: facts(measure) }])).run()
    for (const [id, amount, total] of [['near', 4089934591.999993, 8589934591.999999], ['carry', 0.000001, null]]) {
      await retain(id, amount)
      const overflow = await app.mcp(bearer, tool, plan.collect)
      assert.equal(overflow.error.code, 'policy_unset')
      assert.equal(overflow.result._meta[receipt], undefined)
      const evidence = await app.db.prepare('SELECT evidence FROM agent_door_audit WHERE id=?')
        .bind(overflow.result._meta[decision].id).first('evidence')
      assert.equal(JSON.parse(evidence).usage['daily:money'], total)
    }
    assert.equal(edge.reads.length, 0)
  } else {
    assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
    await app.restart()
    assert.equal((await app.mcp(bearer, tool, args)).status, 401)
    assert.equal(edge.reads.length, 1)
  }
  assert.deepEqual(edge.unexpected, [])
})

for (const scenario of ['completed', 'competing charge', 'uncertain']) test(`daily USD approval at the limit (${scenario})`, async t => {
  const edge = providers()
  let now = Date.now()
  const reached = Promise.withResolvers(), release = Promise.withResolvers()
  const network = async request => {
    const response = await edge.edge(request)
    if (scenario === 'uncertain' && edge.reads.length) {
      reached.resolve()
      await release.promise
    }
    return response
  }
  const { app, token, adopt, context } = await paired(t, network, () => now, process.cwd())
  const source = await published(app, 'x')
  const policy = heldPolicy()
  const prior = 4500000000.000016, read = 0.000011, cap = 4500000000.000027
  policy.rules = [blocked, policy.rules[1], { ...policy.rules[0], id: 'daily', seed: 'stump',
    class: 'money', max_per_day: usd(cap) }]
  await adopt(policy)
  await person(app, 'stump.setup.apps', { action: 'set_prices', network: 'x',
    prices: { post: 0.015, post_with_url: 0.2, read, owned_read: 0.001 } })
  const retain = (id, amount) => app.db.prepare(`INSERT INTO agent_door_usage (decision_id,at,seed,agent,classes)
    VALUES (?,?,'stump','prior',?)`).bind(id, now, JSON.stringify([{ class: 'money', facts: facts(amount) }])).run()
  // Start the ten-second grant after migration and setup. D1 also checks wall time.
  if (scenario === 'uncertain') now = Date.now()
  await retain('prior', prior)
  const bearer = await token(scope, scenario === 'uncertain' ? { exp: Math.floor(now / 1000) + 10 } : {})
  const history = async () => (await app.mcp(bearer, tool, source)).result.structuredContent
  const args = { ...(await history()).collect, idempotency_key: crypto.randomUUID() }
  const call = () => app.mcp(bearer, tool, args)
  const held = (await call()).result._meta
  const id = held['com.runeditrun/approval'].id
  const path = '/agents/api/approvals/' + id
  const view = async () => (await app.json('owner', path)).body.approval
  const { revision, summary_sha256, classes } = await view()
  assert.deepEqual(money(classes), facts(read))
  assert.deepEqual(money(held[decision].classes), {})
  assert.equal(held[receipt], undefined)
  const usage = async () => (await app.db.prepare("SELECT * FROM agent_door_usage WHERE classes LIKE '%money%' ORDER BY decision_id").all()).results
  assert.equal((await usage()).length, 1)
  if (scenario === 'competing charge') await retain('competing', 0.000001)
  const before = await usage()
  const approving = app.json('owner', path + '/approve', { revision, summary_sha256 })
  if (scenario === 'uncertain') {
    // The paid request reached the network but has no answer at the request's deadline.
    try {
      await Promise.race([reached.promise, approving.then(() => assert.fail('expected a request in flight'))])
      now += 11000
      assert.equal((await view()).state, 'executing', 'the end of the key that asked does not end the request')
      now += 3600_000
      assert.equal((await view()).state, 'uncertain')
      // The selection is already consumed. A renewed bearer cannot reissue it.
      context.now = () => now
      await adopt(policy)
      const retry = await app.mcp(await token(scope), tool, args)
      assert.equal(retry.result._meta[receipt], undefined)
      assert.equal(retry.error.code, 'revision_conflict')
      assert.equal(edge.reads.length, 1)
    } finally {
      release.resolve()
      await approving
    }
    return
  }
  const answered = (await approving).body, approved = answered.approval
  if (scenario === 'competing charge') {
    // Only the day's limit stands in the way: nothing runs, and the request waits for a yes on another day.
    const again = new Date((Math.floor(now / 86_400_000) + 1) * 86_400_000).toISOString()
    assert.deepEqual([approved.state, approved.returned.code, approved.returned.again_from], ['pending', 'policy_blocked', again], JSON.stringify(answered))
    const retry = await call()
    assert.equal(retry.error.code, 'policy_blocked')
    assert.equal(retry.result._meta[receipt], undefined)
    assert.deepEqual(await usage(), before)
    assert.equal(edge.reads.length, 0)
    return
  }
  assert.equal(approved.state, 'executed')
  const saved = JSON.parse(await app.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(id).first('result'))
  assert.notEqual(saved.execution_id, held[decision].id)
  assert.equal(saved.receipt.decision_id, held[decision].id)
  assert.equal(saved.receipt.approval_id, id)
  const ledger = await usage()
  assert.deepEqual(ledger.filter(row => row.decision_id !== saved.execution_id), before)
  assert.equal(ledger.length, 2)
  assert.deepEqual(money(JSON.parse(ledger.find(row => row.decision_id === saved.execution_id).classes)), facts(read))
  await app.restart()
  const collect = async () => {
    const answer = await call()
    assert.equal(answer.error?.code, undefined)
    const meta = answer.result._meta
    assert.equal(meta[receipt].id, saved.receipt.id)
    assert.equal(meta[receipt].approval_id, id)
    assert.deepEqual(money(meta[receipt].decision.classes), facts(read))
    const evidence = await app.db.prepare('SELECT evidence FROM agent_door_audit WHERE id=?').bind(meta[decision].id).first('evidence')
    assert.equal(JSON.parse(evidence).usage['daily:money'], prior)
    return { receipt: meta[receipt], observation: answer.result.structuredContent.observation }
  }
  const done = await collect()
  assert.equal(done.observation.estimated_charge_usd, read)
  const retained = async () => Promise.all([
    'SELECT * FROM agent_door_approvals ORDER BY id',
    'SELECT * FROM agent_door_calls ORDER BY decision_id',
    'SELECT row,evidence FROM agent_door_audit ORDER BY sequence',
    'SELECT * FROM agent_door_usage ORDER BY decision_id',
    'SELECT * FROM stump_post_engagement ORDER BY sequence',
    'SELECT * FROM stump_network_calls ORDER BY id',
  ].map(async sql => (await app.db.prepare(sql).all()).results))
  const snapshot = await retained()
  assert.deepEqual(snapshot[4].map(row => row.charge_micro), [11])
  assert.deepEqual(snapshot[5].filter(row => row.act === 'read').map(row => row.usd_micro), [11])
  // No requests or jobs on the isolated old build. Compare D1 directly.
  for (const build of [process.env.STUMP_CAP_BASE || process.cwd(), process.cwd()]) {
    await app.restart(build)
    assert.deepEqual(await retained(), snapshot)
  }
  assert.deepEqual(await collect(), done)
  const fresh = await history()
  assert.deepEqual(fresh.observations, [done.observation])
  assert.equal((await app.mcp(bearer, tool, fresh.collect)).error.code, 'policy_blocked')
  assert.equal((await app.mcp(bearer, tool, { ...args, network_id: '42' })).error.code, 'idempotency_conflict')
  assert.equal((await app.json('owner', '/agents/api/audit?class=money')).body.differs_from_policy, 0)
  const other = await app.mcp(await token(scope, { consent: 'other' }), tool, args)
  // A later key of the same agent finds the same paid read and its one receipt.
  assert.deepEqual(other.result._meta[receipt], done.receipt)
  assert.equal(edge.reads.length, 1)
  // A later policy revision does not take the receipt of what already ran away from the agent.
  await adopt(policy, { revision: 2 })
  assert.deepEqual((await call()).result._meta[receipt], done.receipt)
  await adopt(policy, { revision: 2, revoked: { consents: [context.consent], agents: [] } })
  assert.equal((await call()).status, 401)
  assert.deepEqual(await usage(), ledger)
  assert.equal(edge.reads.length, 1)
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
