// Run with the path of a built public v0.1.42 checkout. No old Worker
// receives a request after the forward migrations have been applied.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { unstable_splitSqlQuery } from 'wrangler'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { paired } from './paired.mjs'

test('forward migration closes unbound holds and keeps reviews through an isolated read-only return', async t => {
  const old = resolve(process.argv[2])
  assert.equal(JSON.parse(await readFile(resolve(old, 'package.json'))).version, '0.1.42')
  const { app, token, adopt } = await paired(t, null, null, old)
  const bearer = await token('stump:results stump:ideas')
  await adopt(heldPolicy())
  const report = { action: 'report', period: 'week' }
  const review = (await app.mcp(bearer, 'stump.results.read', report)).result._meta['com.runeditrun/review']
  const readReview = () => app.db.prepare('SELECT * FROM agent_door_reviews WHERE id=?').bind(review.id).first()
  const before = await readReview()
  assert.equal(before.state, 'open')
  assert.equal(before.version, undefined)
  const ask = { ...autonomousPolicy(), rules: [heldPolicy().rules[0]] }
  await adopt(ask, { revision: 2 })
  const ideas = 'stump.ideas.manage'
  const args = { action: 'create', title: 'Must stay closed', idempotency_key: crypto.randomUUID() }
  const hold = (await app.mcp(bearer, ideas, args)).result._meta['com.runeditrun/approval']
  const path = '/agents/api/approvals/' + hold.id
  const { state, revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  assert.equal(state, 'pending')
  const pause = await app.action('owner', 'stump.calendar.pause', { action: 'pause', scope: 'all' })
  assert.equal(pause.status, 200)
  for (const name of ['0768_agent_review_version', '0769_agent_saved_authority', '0770_stump_approval_seals']) {
    const sql = await readFile('migrations/core/' + name + '.sql', 'utf8')
    await app.db.batch(unstable_splitSqlQuery(sql).map(statement => app.db.prepare(statement)))
  }
  await app.restart(process.cwd())
  assert.deepEqual(await readReview(), { ...before, version: 0 })
  const mark = (await app.json('owner', '/agents/api/reviews/' + review.id + '/reviewed', {})).body.review
  assert.deepEqual([mark.state, mark.version], ['reviewed', 1])
  const retained = async () => ({
    review: await readReview(),
    hold: await app.db.prepare('SELECT * FROM agent_door_approvals WHERE id=?').bind(hold.id).first(),
    claim: await app.db.prepare('SELECT * FROM agent_door_calls WHERE key=?').bind(args.idempotency_key).first(),
  })
  const snapshot = await retained()
  assert.equal(snapshot.hold.state, 'refused')
  assert.equal(JSON.parse(snapshot.hold.saved).businessAuthority, undefined)
  assert.equal(JSON.parse(snapshot.claim.outcome).code, 'approval_unbound')
  await app.restart(old)
  assert.deepEqual(await retained(), snapshot)
  await app.restart(process.cwd())
  assert.deepEqual(await retained(), snapshot)
  assert.equal((await app.action('owner', 'stump.calendar.pause', { action: 'state' })).body.result.paused[0].scope, 'all')
  assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.code, 'approval_unbound')
  const refused = await app.mcp(bearer, ideas, args)
  assert.equal(refused.error.code, 'approval_unbound')
  assert.equal(refused.result._meta['com.runeditrun/receipt'], undefined)
  assert.deepEqual((await app.action('owner', ideas, { action: 'list' })).body.result.items, [])
})
