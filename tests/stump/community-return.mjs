// Pass the path of the built public .44 parent. Keep the older Worker
// isolated from requests and jobs once the forward migration is applied.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { unstable_splitSqlQuery } from 'wrangler'
import { answer, studio } from './community-studio.mjs'

test('public .44 hold, forward review, isolated .44 reversal and retained return', async t => {
  const parent = resolve(process.argv[2])
  assert.equal(JSON.parse(await readFile(resolve(parent, 'package.json'))).version, '0.1.44')
  const { app, act, agent, write, run, review, inspect, decide, delivery } = await studio(t, parent)
  const item = await write(answer)
  const before = await run(item.id)
  assert.deepEqual([before.passed, before.claims.length, Object.values(before.mentions).flat().length], [false, 0, 0])
  assert.deepEqual(before.flags.filter(flag => flag.blocking).map(flag => flag.rule), ['self_promotion'])
  assert.equal(before.answer_review, undefined)
  const migration = await readFile('migrations/core/0771_stump_answer_reviews.sql', 'utf8')
  await app.db.batch(unstable_splitSqlQuery(migration).map(statement => app.db.prepare(statement)))
  await app.restart(process.cwd())
  assert.equal((await run(item.id)).passed, false)
  const approved = await review(item)
  assert.equal(approved.passed, true)
  const args = { ...delivery(item, approved), idempotency_key: crypto.randomUUID() }
  const result = await agent('handoffs.prepare', args)
  const handoff = result.result.structuredContent
  assert.deepEqual([handoff.state, handoff.checked_revision], ['open', 1])
  await act('drafts.check', decide(await inspect(item.id), 'withdrawn', 'Check the room assignment first.'))
  const get = () => act('handoffs.manage', { action: 'get', handoff_id: handoff.id })
  assert.equal((await get()).state, 'held')
  await act('calendar.pause', { action: 'pause', scope: 'all' })
  const snapshot = async () => Promise.all(['stump_answer_reviews', 'stump_item_history', 'stump_handoffs',
    'stump_handoff_history', 'stump_ledger', 'agent_door_calls'].map(async table =>
    (await app.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results))
  const retained = await snapshot()
  assert.deepEqual(retained[0].map(row => row.decision), ['noncommercial', 'withdrawn'])
  assert.deepEqual([retained[2].length, retained[4].length], [1, 0])
  await app.restart(parent)
  assert.deepEqual(await snapshot(), retained)
  await app.restart(process.cwd())
  assert.deepEqual(await snapshot(), retained)
  assert.equal((await act('calendar.pause', { action: 'state' })).paused[0].scope, 'all')
  assert.equal((await run(item.id)).answer_review.status, 'withdrawn')
  assert.equal((await get()).checked_revision, null)
  assert.equal((await act('handoffs.manage', { action: 'queue' })).total, 1)
})
