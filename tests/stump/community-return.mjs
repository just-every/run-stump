// Pass the path of the built public .44–.46 or #984 (.47 candidate, still versioned .46). Keep the older Worker
// isolated from requests and jobs once the forward migration is applied.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { unstable_splitSqlQuery } from 'wrangler'
import { answer, studio } from './community-studio.mjs'

test('public hold, forward review, isolated reversal and retained return', async t => {
  const parent = resolve(process.argv[2])
  const version = JSON.parse(await readFile(resolve(parent, 'package.json'))).version
  assert.ok(['0.1.44', '0.1.45', '0.1.46'].includes(version))
  const delegated = version !== '0.1.44'
  let native
  const { app, act, agent, editorial, write, run, review, inspect, decide, delivery } = await studio(t, parent)
  const item = await write(answer)
  const before = await run(item.id)
  assert.deepEqual([before.passed, before.claims.length, Object.values(before.mentions).flat().length], [false, 0, 0])
  assert.deepEqual(before.flags.filter(flag => flag.blocking).map(flag => flag.rule), ['self_promotion'])
  async function apply(file) {
    const migration = await readFile('migrations/core/' + file, 'utf8')
    await app.db.batch(unstable_splitSqlQuery(migration).map(statement => app.db.prepare(statement)))
  }
  if (delegated) {
    assert.equal(before.answer_review.status, 'unreviewed')
    const unavailable = await editorial(decide(await inspect(item.id)))
    assert.ok(unavailable.error || unavailable.rpcError)
    assert.equal((await run(item.id)).passed, false)
    const saved = await write('Put the cleanup checklist beside the door.')
    const decision = await review(saved)
    assert.equal(decision.passed, true)
    native = { item: saved.id, id: decision.answer_review_id }
  } else {
    assert.equal(before.answer_review, undefined)
    await apply('0771_stump_answer_reviews.sql')
  }
  await apply('0772_stump_answer_reviewer.sql')
  await app.restart(process.cwd())
  assert.equal((await run(item.id)).passed, false)
  const approved = delegated ? (await editorial(decide(await inspect(item.id)))).result.structuredContent : await review(item)
  assert.equal(approved.passed, true)
  const args = { ...delivery(item, approved), idempotency_key: crypto.randomUUID() }
  const result = await agent('handoffs.prepare', args)
  const handoff = result.result.structuredContent
  assert.deepEqual([handoff.state, handoff.checked_revision], ['open', 1])
  const withdrawal = decide(await inspect(item.id), 'withdrawn', 'Check the room assignment first.')
  if (delegated) assert.equal((await editorial(withdrawal)).result.structuredContent.decision, 'withdrawn')
  else await act('drafts.check', withdrawal)
  const get = () => act('handoffs.manage', { action: 'get', handoff_id: handoff.id })
  assert.equal((await get()).state, 'held')
  await act('calendar.pause', { action: 'pause', scope: 'all' })
  const snapshot = async () => Promise.all(['stump_answer_reviews', 'stump_item_history', 'stump_handoffs',
    'stump_handoff_history', 'stump_ledger', 'agent_door_calls', 'agent_door_audit', 'agent_door_usage', 'agent_door_approvals',
    'bs_settings', 'agent_door_state', 'agent_door_access_revocations', 'agent_door_agents'].map(async table =>
    (await app.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results))
  const retained = await snapshot()
  const reviews = retained[0].filter(row => row.item_id === item.id)
  assert.deepEqual(reviews.map(row => row.decision), ['noncommercial', 'withdrawn'])
  if (delegated) assert.deepEqual(reviews.map(row => row.agent_id), ['editor-agent', 'editor-agent'])
  assert.deepEqual([retained[2].length, retained[4].length], [1, 0])
  await app.restart(parent)
  assert.deepEqual(await snapshot(), retained)
  await app.restart(process.cwd())
  assert.deepEqual(await snapshot(), retained)
  assert.equal((await act('calendar.pause', { action: 'state' })).paused[0].scope, 'all')
  assert.equal((await run(item.id)).answer_review.status, 'withdrawn')
  if (native) {
    const decisions = await inspect(native.item)
    assert.deepEqual([decisions.status, decisions.decision.id, decisions.decision.agent_id], ['noncommercial', native.id, null])
  }
  assert.equal((await get()).checked_revision, null)
  assert.equal((await act('handoffs.manage', { action: 'queue' })).total, 1)
})
