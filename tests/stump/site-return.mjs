// Run from a built checkout with the path of a built public v0.1.59 checkout. The same storage goes from v0.1.59 to this
// build, back again, and forward once more. Bluesky stands in at the network edge only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const old = resolve(process.argv[2]), HOUR = 3_600_000, OWNER = 'synthetic-stump-owner@example.com'
const DRAFT = 'stump.drafts.write', SCHEDULE = 'stump.items.schedule', PLAN = 'stump.calendar.plan', PAUSE = 'stump.calendar.pause'
assert.equal(JSON.parse(await readFile(resolve(old, 'package.json'), 'utf8')).version, '0.1.59')
const careful = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
  { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P30D' }, { id: 'work', class: 'standard', do: 'autonomous' }] }
const done = answer => { assert.equal(answer.error, null, JSON.stringify(answer.error ?? answer.rpcError)); assert.equal(answer.status, 200); return answer.result.structuredContent }
const asked = answer => { const approval = answer.result?._meta?.['com.runeditrun/approval']; assert.ok(approval, JSON.stringify(answer.error ?? answer.rpcError)); return approval.id }

test('keys, waiting requests, a schedule, a queue, Pause and what was told of v0.1.59 go through the update, back and forward unchanged', async t => {
  let now = Date.parse('2027-02-01T08:00:00Z'), reject = false
  const network = testNetwork()
  const app = await stump({ checkout: old, restartable: true, clock: () => now, edge: request => {
    if (new URL(request.url).hostname === 'api.sendgrid.com') return null
    if (reject && request.url.endsWith('com.atproto.repo.createRecord')) network.faults.create = 'reject'
    return network.handle(request)
  } })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const answer = await app.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  const approve = async id => {
    const path = '/agents/api/approvals/' + id, { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return (await app.json('owner', path + '/approve', { revision, summary_sha256, yes: 'once' })).body
  }
  const { connection_id } = await act('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const account_id = (await act('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  assert.equal((await app.json('owner', '/agents/api/policy', { document: careful }, 'PUT')).status, 200)
  assert.ok((await app.request('owner', '/auth/magic-link', { method: 'POST', body: JSON.stringify({ email: OWNER }) })).status < 400)
  assert.equal(await app.signIn('owner', OWNER), 303)
  const key = async (name, access) => (await app.json('owner', '/agents/api/keys', { name, access, days: 30 })).body.key
  const worker = await key('Desk worker', 'work'), stopped = await key('Stopped on v0.1.59', 'look')
  assert.equal((await app.json('owner', `/agents/api/agents/${encodeURIComponent(stopped.agent)}/revoke`, {})).status, 200)
  await act(PLAN, { action: 'set_slots', account_id, time_zone: 'UTC', slots: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], times: ['09:00', '15:00'] }] })
  const write = async text => done(await app.mcp(worker.token, DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id, text })).id
  const item = id => act('stump.drafts.revise', { action: 'get', item_id: id })
  const ask = async (tool, item_id, action) => asked(await app.mcp(worker.token, tool, { item_id, account_id, action }))
  const posted = () => [...network.records.values()].map(row => row.value.text), told = () => app.sentTo(OWNER).filter(message => message.subject.startsWith('Stump: ')).length
  const until = async end => { while (now < end) { now += HOUR / 2; await app.scheduled(now) } }

  // On v0.1.59: a post the network refused and the mail about it, a post with a time, a queue, two waiting requests and Pause.
  const failed = await write('The north gate is shut.')
  await act(SCHEDULE, { action: 'schedule', item_id: failed, account_id, at: new Date(now + HOUR / 2).toISOString() })
  reject = true; await until(now + HOUR / 2); reject = false
  await until(now + HOUR / 2)
  assert.equal((await item(failed)).state, 'failed')
  assert.equal(told(), 1)
  const timed = await write('The south gate opens at noon.'), queued = await write('First of the queue.')
  await act(SCHEDULE, { action: 'schedule', item_id: timed, account_id, at: '2027-02-01T12:00:00Z' })
  await act(PLAN, { action: 'queue', item_id: queued, account_id })
  const requests = [await ask(SCHEDULE, await write('A yes given after the update.'), 'publish'), await ask(PLAN, await write('Second of the queue.'), 'queue'), await ask(SCHEDULE, await write('A yes given on the way back.'), 'publish')]
  await act(PAUSE, { action: 'pause', scope: 'all' })
  const tables = (await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'stump_%' OR name LIKE 'agent_door_%' OR name LIKE 'oa_operators%') ORDER BY name").all()).results.map(row => row.name)
  assert.ok(tables.length > 40)
  const kept = async () => Object.fromEntries(await Promise.all(tables.map(async name => [name, (await app.db.prepare(`SELECT * FROM "${name}"`).all()).results])))
  const paused = async () => (await act(PAUSE, { action: 'state' })).paused
  const over = async checkout => { const before = await kept(); await app.restart(checkout); assert.deepEqual(await kept(), before, 'a start changes no record') }

  // The update: no migration. Pause holds, the stopped key opens nothing, and nothing is told again.
  await over(process.cwd())
  assert.ok(await paused())
  assert.equal((await app.mcp(stopped.token)).status, 401)
  done(await app.mcp(worker.token, 'stump.desk.read', { action: 'drafts', idempotency_key: undefined }))
  await until(now + HOUR)
  assert.deepEqual([posted(), told()], [[], 1])
  await act(PAUSE, { action: 'resume', scope: 'all' })
  assert.equal((await approve(requests[0])).approval.state, 'executed')
  assert.equal((await approve(requests[1])).approval.state, 'executed', 'a yes for the queue asked for on v0.1.59 still counts')
  await until(Date.parse('2027-02-01T12:00:00Z'))
  assert.deepEqual(posted().sort(), ['A yes given after the update.', 'The south gate opens at noon.'])

  // The way back: v0.1.59 on the same store. The same key and what still waits go on.
  await over(old)
  assert.equal((await approve(requests[2])).approval.state, 'executed')
  assert.equal((await app.mcp(stopped.token)).status, 401)
  await until(Date.parse('2027-02-01T15:00:00Z'))
  assert.equal(posted().filter(text => text === 'First of the queue.').length, 1)

  await over(process.cwd())
  await until(Date.parse('2027-02-02T09:00:00Z'))
  assert.deepEqual(posted().sort(), ['A yes given after the update.', 'A yes given on the way back.', 'First of the queue.', 'Second of the queue.', 'The south gate opens at noon.'], 'each post went out once')
  // The refused post on v0.1.59, and after Pause ended the one request that still waited then.
  assert.deepEqual(app.sentTo(OWNER).map(message => message.subject).filter(subject => subject.startsWith('Stump: ')).map(subject => subject.split(':')[1].trim()), ['Not posted', 'Waiting for a yes'])
  assert.equal((await app.json('owner', `/agents/api/agents/${encodeURIComponent(worker.agent)}/revoke`, {})).status, 200)
  assert.equal((await app.mcp(worker.token)).status, 401)
})
