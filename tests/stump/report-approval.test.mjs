import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'
import { paired } from './paired.mjs'

const tool = 'stump.results.read'
const query = { action: 'report', period: 'week', date: '2024-03-31' }
const ask = { ...autonomousPolicy(), rules: [heldPolicy().rules[0]] }
const decision = 'com.runeditrun/decision', receipt = 'com.runeditrun/receipt'
const approval = 'com.runeditrun/approval'

async function post(app, count) {
  const owner = await app.owner(), at = Date.parse('2024-03-28T12:00:00Z')
  await app.db.batch(Array.from({ length: count }, () => app.db.prepare(`INSERT INTO stump_ledger
    (id,network,person_id,by_label,campaign,route,state,posted_at,created_at,updated_at)
    VALUES (?,'x',?,?,'private campaign','published','posted',?,?,?)`)
    .bind(crypto.randomUUID(), owner.id, owner.display_name, at, at, at)))
}

function withheld(answer, code) {
  const { result } = answer
  assert.equal(answer.status, 200)
  if (code) assert.equal(answer.error?.code, code)
  else assert.equal(result.resultType, 'input_required')
  assert.equal(result.structuredContent, undefined)
  assert.equal(result._meta[receipt], undefined)
  assert.doesNotMatch(JSON.stringify(answer), /"measure"|"totals"|private campaign|approval_id|businessAuthority/)
  for (const item of result._meta[decision]?.classes ?? []) assert.deepEqual(item.facts, {})
}

async function decide(app, pending, action) {
  const path = '/agents/api/approvals/' + pending.result._meta[approval].id
  const { revision, summary_sha256, classes } = (await app.json('owner', path)).body.approval
  assert.ok(classes[0].facts.measure > 0)
  return (await app.json('owner', path + '/' + action, { revision, summary_sha256 })).body.approval
}

test('held report keeps private facts, returns fresh data with the original receipt and respects later refusal', async t => {
  const { app, token, adopt, sync, settings } = await paired(t)
  await post(app, 3)
  await adopt(ask)
  const bearer = await token('stump:results')
  const call = (pending, who = bearer) => app.mcp(who, tool, query, pending?.result.requestState)
  const rejected = await call()
  withheld(rejected)
  assert.equal((await decide(app, rejected, 'reject')).state, 'rejected')
  withheld(await call(rejected), 'approval_rejected')
  const first = await call()
  withheld(first)
  assert.equal(first.result._meta[decision].classes[0].class, 'standard')
  await app.restart()
  withheld(await call(first))
  const executed = await decide(app, first, 'approve')
  assert.equal(executed.state, 'executed')
  assert.equal(executed.classes[0].facts.measure, 3)
  const saved = JSON.parse(await app.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(executed.id).first('result'))
  const original = (await call(first)).result
  assert.equal(original.structuredContent.totals.posts, 3)
  assert.equal(original._meta[receipt].id, saved.receipt.id)
  assert.equal(original._meta[receipt].approval_id, executed.id)
  assert.equal(original._meta[receipt].decision_id, executed.decision_id)
  assert.equal(original._meta[receipt].decision.classes[0].facts.measure, 3)
  const later = (await call(first, await token('stump:results'))).result
  assert.deepEqual(later.structuredContent, original.structuredContent)
  assert.deepEqual(later._meta[receipt], original._meta[receipt])
  // The yes covered the report the owner's request named. Seven posts are another report, which needs its own yes.
  await post(app, 4)
  withheld(await call(first, await token('stump:results')), 'approval_evidence_changed')
  const second = await call()
  withheld(second)
  withheld(await call(second))
  await adopt(ask, { paused: true })
  for (const pending of [undefined, first, second]) withheld(await call(pending), 'agents_paused')
  await adopt(ask)
  withheld(await call(first), 'approval_authority_lost')
  withheld(await call(second), 'approval_authority_lost')
  await adopt({ ...ask, rules: [{ id: 'deny', class: '*', do: 'blocked' }] }, { revision: 2 })
  withheld(await call(), 'policy_blocked')
  const rows = (await app.json('owner', '/agents/api/audit')).body.rows
  for (const measure of [3, 7]) assert.ok(rows.some(row => row.outcome === 'pending' && row.classes[0].facts.measure === measure))
  // Under Pause nothing of the tool runs, so the record names the call and holds no count.
  const paused = rows.filter(row => row.code === 'agents_paused')
  assert.equal(paused.length, 3)
  for (const row of paused) { assert.equal(row.tool, tool); assert.doesNotMatch(JSON.stringify(row), /"measure"/) }
  const usage = (await app.db.prepare('SELECT classes FROM agent_door_usage').all()).results
  assert.deepEqual(usage.map(row => JSON.parse(row.classes)[0].facts.measure), [3])
  const events = (await app.db.prepare("SELECT event FROM agent_door_events WHERE json_extract(event,'$.type') LIKE 'approval.%'").all()).results
  assert.ok(events.length >= 5)
  for (const row of events) assert.deepEqual(JSON.parse(row.event).classes, [{ class: 'standard' }])
  await adopt(ask, { revision: 3 })
  const stop = await call()
  withheld(stop)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  for (const pending of [undefined, first, stop]) {
    const denied = await call(pending)
    assert.equal(denied.status, 401)
    assert.doesNotMatch(JSON.stringify(denied), /measure|receipt|private campaign|totals/)
  }
  assert.equal((await decide(app, stop, 'approve')).code, 'sponsor_unavailable')
})

test('a native continuation refusal after approval exposes neither cached campaign evidence nor a receipt', async t => {
  const { app, token, adopt } = await paired(t)
  await post(app, 3)
  const bearer = await token('stump:results')
  const start = { action: 'campaign', campaign: 'private campaign', limit: 1 }
  await adopt(autonomousPolicy())
  const page = (await app.mcp(bearer, tool, start)).result.structuredContent
  assert.equal(page.next_offset, 1)
  const args = { ...start, offset: page.next_offset, continuation: page.next_continuation }
  await adopt(ask, { revision: 2 })
  const held = await app.mcp(bearer, tool, args)
  withheld(held)
  assert.equal((await decide(app, held, 'approve')).state, 'executed')
  const retry = () => app.mcp(bearer, tool, args, held.result.requestState)
  const done = (await retry()).result
  assert.ok(done._meta[receipt].id)
  assert.ok(done.structuredContent.selection_id)
  await post(app, 1)
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await retry()
    withheld(failed, 'invalid_arguments')
    assert.equal(failed.error.field, 'continuation')
    assert.ok(!JSON.stringify(failed).includes(done.structuredContent.selection_id))
    assert.ok(!JSON.stringify(failed).includes(done._meta[receipt].id))
  }
})
