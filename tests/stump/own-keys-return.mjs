// Run from a built checkout with the path of a built public v0.1.58 checkout. The same storage goes from v0.1.58 to this
// build, back again, and forward once more. Bluesky stands in at the network edge only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { unstable_splitSqlQuery } from 'wrangler'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const old = resolve(process.argv[2]), DRAFT = 'stump.drafts.write', SCHEDULE = 'stump.items.schedule', IDEAS = 'stump.ideas.manage'
assert.equal(JSON.parse(await readFile(resolve(old, 'package.json'), 'utf8')).version, '0.1.58', 'the last release without own keys')
const careful = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
  { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P30D' }, { id: 'work', class: 'standard', do: 'autonomous' }] }
const done = answer => { assert.equal(answer.error, null, JSON.stringify(answer.error ?? answer.rpcError)); assert.equal(answer.status, 200); return answer.result.structuredContent }
const asked = answer => { const approval = answer.result?._meta?.['com.runeditrun/approval']; assert.ok(approval, JSON.stringify(answer.error ?? answer.rpcError)); return approval.id }
async function update(app) {
  for (const name of ['0776_business_open', '0777_stump_inbox_waiting', '0778_stump_notices']) {
    await app.db.batch(unstable_splitSqlQuery(await readFile(`migrations/core/${name}.sql`, 'utf8')).map(sql => app.db.prepare(sql)))
  }
  await app.restart(process.cwd())
}
const approve = async (app, id, more = {}) => {
  const path = '/agents/api/approvals/' + id, { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  return (await app.json('owner', path + '/approve', { revision, summary_sha256, ...more })).body
}

test('people, roles, credentials and a waiting request of v0.1.58 survive the update; v0.1.58 admits no key and sends nothing for one, and the return takes keys up again', async t => {
  const network = testNetwork()
  const app = await stump({ checkout: old, restartable: true, edge: request => new URL(request.url).hostname === 'api.sendgrid.com' ? null : network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const answer = await app.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  const { connection_id } = await act('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const account_id = (await act('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  const email = app.email('editor')
  await act('stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Editor', role: 'editor', connection: 'employee' })
  assert.equal(await app.signIn('editor', email), 303)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: careful }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body
  const write = async (bearer, text) => done(await app.mcp(bearer, DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id, text })).id
  const ask = async (bearer, item_id, more = { action: 'publish' }) => asked(await app.mcp(bearer, SCHEDULE, { item_id, account_id, ...more }))
  const waiting = await ask(token, await write(token, 'The shop is closed on Monday.'))
  const kept = async () => Promise.all(['stump_people', 'oa_operators', 'stump_agent_credentials', 'agent_door_approvals', 'agent_door_state', 'stump_items'].map(async name =>
    (await app.db.prepare(`SELECT * FROM ${name} ORDER BY 1`).all()).results))
  const before = await kept(), posted = () => [...network.records.values()].map(row => row.value.text)

  await update(app)
  assert.deepEqual(await kept(), before)
  assert.equal((await app.json('editor', '/app/api/me')).body.person.role, 'editor')
  assert.equal((await approve(app, waiting, { yes: 'once' })).approval.state, 'executed')
  assert.deepEqual(posted(), ['The shop is closed on Monday.'])
  // Mail reaches this owner, so they sign in with a mailed link before making a key.
  const owner = 'synthetic-stump-owner@example.com'
  assert.ok((await app.request('owner', '/auth/magic-link', { method: 'POST', body: JSON.stringify({ email: owner }) })).status < 400)
  assert.equal(await app.signIn('owner', owner), 303)
  const key = (await app.json('owner', '/agents/api/keys', { name: 'Desk worker', access: 'work', days: 30 })).body.key
  const later = await write(key.token, 'Two places left in the workshop.'), open = await write(key.token, 'Open late on Thursday.'), at = Date.now() + 600_000
  assert.equal((await approve(app, await ask(key.token, later, { action: 'schedule', at: new Date(at).toISOString() }), { yes: 'once' })).approval.state, 'executed')
  const left = await ask(key.token, open)

  // The way back: the files of v0.1.58 on the same store. Its credentials go on; the key opens nothing and nothing goes out for it.
  await app.restart(old)
  assert.equal((await app.mcp(key.token)).status, 401)
  await write(token, 'The van has a new roof rack.')
  assert.notEqual((await approve(app, left, { yes: 'once' })).approval.state, 'executed')
  await app.scheduled(at)
  assert.equal(posted().length, 1)
  assert.equal((await act('stump.drafts.revise', { action: 'get', item_id: later })).hold.code, 'agent_unproven')

  await app.restart(process.cwd())
  done(await app.mcp(key.token, 'stump.desk.read', { action: 'drafts', idempotency_key: undefined }))
  assert.equal((await app.json('owner', `/agents/api/agents/${encodeURIComponent(key.agent)}/revoke`, {})).status, 200)
  assert.equal((await app.mcp(key.token)).status, 401)
})

test('a tool paired on v0.1.58 keeps its Business grant and what waits; its owner signs in once more before deciding', async t => {
  const { app, context, token, adopt } = await paired(t, null, null, old)
  await adopt({ ...autonomousPolicy(), rules: [heldPolicy().rules[0]] })
  const bearer = await token('stump:ideas'), idea = title => app.mcp(bearer, IDEAS, { action: 'create', title })
  const first = asked(await idea('Ask a customer for a story')), second = asked(await idea('Write up the pilot'))
  const list = async () => (await app.action('owner', IDEAS, { action: 'list' })).body.result.items.length
  await update(app)
  assert.ok(asked(await idea('Thank a customer')), 'the grant goes on, under the same policy')
  assert.equal(await list(), 0)
  assert.equal((await approve(app, first)).code, 'person_proof_required')
  const email = context.person.email
  assert.ok((await app.request('owner', '/auth/magic-link', { method: 'POST', body: JSON.stringify({ email }) })).status < 400)
  assert.equal(await app.signIn('owner', email), 303)
  assert.equal((await approve(app, first)).approval.state, 'executed')
  await app.restart(old)
  assert.equal((await approve(app, second)).approval.state, 'executed')
  assert.equal(await list(), 2)
  await app.restart(process.cwd())
  await adopt(autonomousPolicy(), { revision: 2 })
  done(await idea('Plan the next one'))
})

test('a waiting yes, a scheduled post and a queue of v0.1.58 go through the update and back; trouble is told once, and never on the way back', async t => {
  let now = Date.parse('2027-02-01T08:00:00Z'), reject = false
  const HOUR = 3_600_000, network = testNetwork(), OWNER = 'synthetic-stump-owner@example.com', PLAN = 'stump.calendar.plan'
  const app = await stump({ checkout: old, restartable: true, clock: () => now, edge: request => {
    if (new URL(request.url).hostname === 'api.sendgrid.com') return null
    if (reject && request.url.endsWith('com.atproto.repo.createRecord')) network.faults.create = 'reject'
    return network.handle(request)
  } })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const answer = await app.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  const { connection_id } = await act('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const account_id = (await act('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  assert.equal((await app.json('owner', '/agents/api/policy', { document: careful }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body
  const slots = ['09:00', '15:00'], everyDay = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
  await act(PLAN, { action: 'set_slots', account_id, time_zone: 'UTC', slots: [{ days: everyDay, times: slots }] })
  const write = async text => (await act(DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id, text })).id
  const item = id => act('stump.drafts.revise', { action: 'get', item_id: id })
  const ask = async (tool, item_id, more) => asked(await app.mcp(token, tool, { item_id, account_id, ...more }))
  const told = () => app.sentTo(OWNER).filter(message => message.subject.startsWith('Stump: ')).length, posted = () => [...network.records.values()].map(row => row.value.text)
  const until = async end => { while (now < end) { now += HOUR / 2; await app.scheduled(now) } }

  // On v0.1.58: one post the network refused, one with a time, two in the queue, and two requests that wait for the owner.
  const failed = await write('The north gate is shut.')
  await act(SCHEDULE, { action: 'schedule', item_id: failed, account_id, at: new Date(now + HOUR / 2).toISOString() })
  reject = true; await until(now + HOUR / 2); reject = false
  assert.equal((await item(failed)).state, 'failed')
  const timed = await write('The south gate opens at noon.'), queue = [await write('First of the queue.'), await write('Second of the queue.')]
  await act(SCHEDULE, { action: 'schedule', item_id: timed, account_id, at: '2027-02-01T12:00:00Z' })
  for (const item_id of queue) await act(PLAN, { action: 'queue', item_id, account_id })
  const publish = await write('A yes given after the update.'), next = await write('Third of the queue.')
  const waits = [await ask(SCHEDULE, publish, { action: 'publish' }), await ask(PLAN, next, { action: 'queue' })]
  const times = () => Promise.all([timed, ...queue].map(async id => (await item(id)).scheduled_at)), planned = await times()
  assert.equal(told(), 0)

  await update(app)
  assert.deepEqual(await times(), planned)
  assert.equal((await approve(app, waits[0], { yes: 'once' })).approval.state, 'executed')
  // The approval of a queue now names the slots, so an older request does nothing and is asked again.
  assert.equal((await approve(app, waits[1], { yes: 'once' })).approval.code, 'approval_evidence_changed')
  assert.equal((await item(next)).state, 'draft')
  assert.equal((await approve(app, await ask(PLAN, next, { action: 'queue' }), { yes: 'once' })).approval.state, 'executed')
  await until(Date.parse('2027-02-01T12:00:00Z'))
  assert.deepEqual(posted().toSorted(), ['A yes given after the update.', 'First of the queue.', 'The south gate opens at noon.'].toSorted())
  assert.equal(told(), 1, 'the first run tells what was open, once')

  // Back on v0.1.58 the queue goes on, and nobody is mailed. A request for the queue made since is asked again there; any other goes on.
  const more = [await write('A yes given on the way back.'), await write('Fourth of the queue.')], open = [await ask(SCHEDULE, more[0], { action: 'publish' }), await ask(PLAN, more[1], { action: 'queue' })]
  await app.restart(old)
  assert.equal((await approve(app, open[0], { yes: 'once' })).approval.state, 'executed')
  assert.equal((await approve(app, open[1], { yes: 'once' })).approval.code, 'approval_evidence_changed')
  reject = true; await until(Date.parse('2027-02-01T15:00:00Z')); reject = false
  assert.equal((await item(queue[1])).state, 'failed')
  assert.equal(told(), 1)

  // Forward once more: what failed meanwhile is told once, what was told is not told again, and the rest goes out.
  await app.restart(process.cwd())
  await until(Date.parse('2027-02-02T10:00:00Z'))
  assert.equal(told(), 2)
  assert.deepEqual([posted().length, posted().filter(text => text === 'Third of the queue.').length], [5, 1])
})
