// Run from a built checkout with the path of a built public v0.1.60 checkout. The same storage goes from v0.1.60 to this
// build, back again, and forward once more, with posts held for an ended sign-in. Bluesky stands in at the network edge only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const old = resolve(process.argv[2]), HOUR = 3_600_000, SCHEDULE = 'stump.items.schedule', CONNECT = 'stump.accounts.connect', OWNER = 'synthetic-stump-owner@example.com', NOON = Date.parse('2027-02-02T12:00:00Z')
assert.equal(JSON.parse(await readFile(resolve(old, 'package.json'), 'utf8')).version, '0.1.60')
const careful = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
  { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P30D' }, { id: 'work', class: 'standard', do: 'autonomous' }] }
const done = answer => { assert.equal(answer.error, null, JSON.stringify(answer.error ?? answer.rpcError)); assert.equal(answer.status, 200); return answer.result.structuredContent }
const asked = answer => { const approval = answer.result?._meta?.['com.runeditrun/approval']; assert.ok(approval, JSON.stringify(answer.error ?? answer.rpcError ?? answer.result)); return approval.id }

test('posts an ended sign-in held on v0.1.60 go back after the update, and an open request to put them back ends on the way back', async t => {
  let now = Date.parse('2027-02-01T08:00:00Z'), ended = false
  const network = testNetwork()
  const app = await stump({ checkout: old, restartable: true, clock: () => now, edge: request => new URL(request.url).hostname === 'api.sendgrid.com' ? null : ended && request.url.includes('/xrpc/')
    ? Response.json({ error: 'ExpiredToken', message: 'Token has been revoked' }, { status: 400 }) : network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const answer = await app.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  const press = async id => {
    const path = '/agents/api/approvals/' + id, { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return (await app.json('owner', path + '/approve', { revision, summary_sha256, yes: 'once' })).body
  }
  const { connection_id } = await act(CONNECT, { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const account_id = (await act(CONNECT, { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  assert.equal((await app.json('owner', '/agents/api/policy', { document: careful }, 'PUT')).status, 200)
  assert.ok((await app.request('owner', '/auth/magic-link', { method: 'POST', body: JSON.stringify({ email: OWNER }) })).status < 400)
  assert.equal(await app.signIn('owner', OWNER), 303)
  const agent = (await app.json('owner', '/agents/api/keys', { name: 'Desk worker', access: 'work', days: 30 })).body.key
  const item = async id => { const { state, scheduled_at } = await act('stump.drafts.revise', { action: 'get', item_id: id }); return [state, scheduled_at] }
  const posted = () => [...network.records.values()].map(row => row.value.text).sort()
  const until = async end => { while (now < end) { now += HOUR / 2; await app.scheduled(now) } }
  const write = async text => (await act('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', account_id, text })).id
  const words = ['Garden shears are back on the shelf.', 'Bring your own bucket for apple day.', 'The kiln is booked until Easter.'], ids = []
  for (const [index, text] of words.entries()) {
    ids.push(await write(text))
    await act(SCHEDULE, { action: 'schedule', item_id: ids[index], account_id, at: new Date(NOON + index * HOUR).toISOString() })
  }
  const times = index => new Date(NOON + index * HOUR).toISOString()

  // On v0.1.60 the sign-in ends, the posts wait, and the owner signs in again.
  const first = await write('Is anybody in?')
  ended = true
  await act(SCHEDULE, { action: 'publish', item_id: first, account_id })
  ended = false
  const again = await act(CONNECT, { action: 'reconnect', account_id })
  await act(CONNECT, { action: 'complete', connection_id: again.connection_id, app_password: APP_PASSWORD })
  for (const [index, id] of ids.entries()) assert.deepEqual(await item(id), ['held', times(index)])
  await act('stump.drafts.revise', { action: 'discard', item_id: first })
  const single = asked(await app.mcp(agent.token, SCHEDULE, { action: 'publish', item_id: await write('Doors open at ten.'), account_id }))
  const tables = (await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'stump_%' OR name LIKE 'agent_door_%') ORDER BY name").all()).results.map(row => row.name)
  const kept = async () => Object.fromEntries(await Promise.all(tables.map(async name => [name, (await app.db.prepare(`SELECT * FROM "${name}"`).all()).results])))
  const over = async checkout => { const before = await kept(); await app.restart(checkout); assert.deepEqual(await kept(), before, 'a start changes no record') }

  // The update: nothing goes back by itself, and a request for one post made on v0.1.60 still counts. The first goes back with a yes; a second request stays open.
  await over(process.cwd())
  await until(now + HOUR)
  assert.deepEqual(posted(), [])
  const answered = await press(single)
  assert.equal(answered.approval.state, 'executed', JSON.stringify(answered))
  assert.deepEqual((await act(SCHEDULE, { action: 'put_back_preview', account_id })).goes_back.map(post => post.item_id), ids)
  assert.equal((await press(asked(await app.mcp(agent.token, SCHEDULE, { action: 'put_back', account_id, item_ids: [ids[0]] })))).approval.state, 'executed')
  const open = asked(await app.mcp(agent.token, SCHEDULE, { action: 'put_back', account_id }))

  // The way back: v0.1.60 does not know the request and changes nothing for a yes. What went back stays on the calendar; the others go back one at a time.
  await over(old)
  const refused = await press(open)
  assert.deepEqual([refused.approval?.state, refused.approval?.code], ['refused', 'unknown_action'], JSON.stringify(refused))
  assert.deepEqual([await item(ids[0]), await item(ids[1]), await item(ids[2])], [['scheduled', times(0)], ['held', times(1)], ['held', times(2)]])
  await act(SCHEDULE, { action: 'resume', item_id: ids[1] })
  assert.deepEqual(await item(ids[1]), ['scheduled', times(1)])
  await until(NOON)
  assert.equal(posted().filter(text => text === words[0]).length, 1)
  // Somebody puts the last one up by hand.
  const [row] = network.records.values(), uri = row.uri.replace(/[^/]+$/, '3kbyhand0001')
  network.records.set(uri, { ...row, uri, value: { ...row.value, text: words[2], createdAt: new Date(now).toISOString() } })

  // Forward again: the old request puts nothing back, and the post that is up by hand stays here.
  await over(process.cwd())
  assert.notEqual((await press(open)).approval?.state, 'executed')
  const look = await act(SCHEDULE, { action: 'put_back_preview', account_id })
  assert.deepEqual([look.goes_back, look.left_out.map(post => [post.item_id, post.reason])], [[], [[ids[2], 'out_by_hand']]])
  await until(NOON + 4 * HOUR)
  assert.deepEqual(posted(), [...words, 'Doors open at ten.'].sort(), 'each post is up once')
})
