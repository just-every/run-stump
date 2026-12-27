// Run against the built, unmodified public .73. Both Workers use the
// same disposable installation. No migrations, policy edits in product or providers.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { workshop, policy, prepare, manage, revise, words } from './saved-handoff.mjs'

test('public .73 copies, old approvals and completed retries on upgrade and isolated rollback', async t => {
  const parent = resolve(process.argv[2])
  assert.equal(JSON.parse(await readFile(resolve(parent, 'package.json'))).version, '0.1.73')
  const { app, act, agent, adopt, write, save, request, internalOnly } = await workshop(t, { checkout: parent, restartable: true })
  const legacy = item => {
    const { expected_revision, ...args } = request(item)
    return args
  }
  const jobs = async () => (await act(manage, { action: 'queue' }, 'member')).items
  const read = item => act(revise, { action: 'get', item_id: item.id })
  const saved = await save(await write('I work at Synthetic Woodworks. This is an early draft.'))
  const blocked = legacy(saved)
  assert.equal((await agent(prepare, blocked)).error.code, 'policy_blocked')
  assert.equal((await jobs()).length, 0)
  // The venue's original text form creates an independent item, even for the exact same words.
  const { item_id, ...newCopy } = legacy(saved)
  const pasted = await act(prepare, { ...newCopy, text: words })
  assert.notEqual(pasted.item_id, saved.id)
  assert.equal(pasted.checked_revision, 1)
  assert.equal((await read(saved)).revision, 2)
  const replayed = await write('I work at Synthetic Woodworks. Our painted trucks have wooden wheels.')
  const waiting = await write('I work at Synthetic Woodworks. Our workshop is open on Saturdays.')
  await adopt({ ...policy, rules: policy.rules.map(rule => rule.class === 'gated'
    ? { ...rule, do: 'approval', approver: ['role:owner'], wait: 'PT1H' } : rule) })
  async function ask(args) {
    const held = await agent(prepare, args)
    const path = '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
    const { revision, summary_sha256, state } = (await app.json('owner', path)).body.approval
    assert.equal(state, 'pending')
    return async () => (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  }
  const completed = legacy(replayed), pending = legacy(waiting)
  assert.equal((await (await ask(completed))()).state, 'executed')
  const before = (await jobs()).find(job => job.item_id === replayed.id)
  assert.ok(before)
  const approve = await ask(pending)
  assert.equal((await jobs()).length, 2)

  await app.restart(process.cwd())
  const refused = await approve()
  assert.deepEqual([refused.state, refused.code], ['refused', 'approval_evidence_changed'])
  const old = await agent(prepare, completed)
  assert.equal(old.error, null)
  assert.equal(old.result.structuredContent.id, before.id)
  assert.ok(old.result._meta['com.runeditrun/decision'].classes.some(fact => fact.class === 'gated'))
  assert.equal((await jobs()).length, 2)
  await adopt(policy)
  assert.equal((await agent(prepare, completed)).error.code, 'policy_blocked')
  assert.equal((await agent(prepare, request(replayed))).error.code, 'delivery_reserved')
  assert.equal((await jobs()).length, 2)
  // An outright block wrote no completed receipt. Replaying it can now prepare a job.
  const retried = await agent(prepare, blocked)
  assert.equal(retried.error, null)
  const job = retried.result.structuredContent
  assert.deepEqual([job.item_id, job.item_revision, job.checked_revision], [saved.id, 2, 2])
  assert.equal((await agent(prepare, blocked)).result.structuredContent.id, job.id)
  const fresh = (await agent(prepare, request(waiting))).result.structuredContent
  assert.equal(fresh.item_id, waiting.id)
  assert.equal((await jobs()).length, 4)
  const snapshot = async () => Promise.all(['stump_items', 'stump_item_revisions', 'stump_item_history', 'stump_handoffs', 'stump_handoff_history']
    .map(async table => (await app.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
  const stored = await snapshot()
  // Roll back with jobs and writers stopped. Do not use the old code to work a pinned job.
  await app.restart(parent)
  assert.deepEqual(await snapshot(), stored)
  assert.equal((await read(saved)).revision, 2)
  await app.restart(process.cwd())
  assert.deepEqual(await snapshot(), stored)
  assert.equal((await read(saved)).handoff.id, job.id)
  assert.equal((await read({ id: pasted.item_id })).revision, 1)
  assert.equal((await jobs()).length, 4)
  await internalOnly()
})
