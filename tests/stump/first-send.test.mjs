// The owner's first yes to what agents send to the public: held once per kind, answered once or for good, taken back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { autonomousPolicy, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const SCHEDULE = 'stump.items.schedule', REPLY = 'stump.inbox.reply'
const any = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

/** A person's own actions on this app, its company Bluesky account, and what an approval's page posts. */
async function company(app, network) {
  const person = async (tool, args) => {
    const answer = await app.action('owner', tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const { connection_id } = await person('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const { account } = await person('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })
  const draft = text => person('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text })
  const read = async approval => (await app.json('owner', '/agents/api/approvals/' + approval.id)).body.approval
  async function answer(approval, yes) {
    const { revision, summary_sha256 } = await read(approval)
    return app.json('owner', `/agents/api/approvals/${approval.id}/approve`, { revision, summary_sha256, yes })
  }
  const standing = async () => (await app.json('owner', '/agents/api/standing')).body.standing
  const records = () => [...network.records.values()].filter(row => row.author.did === network.company.did).map(row => row.value.text)
  return { person, account, draft, read, answer, standing, records }
}
const pending = answer => {
  const approval = answer.result?._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, JSON.stringify(answer.error ?? answer.result))
  return approval
}

test('an agent\'s first post waits for the owner, a lasting yes lets later ones go, and a take-back asks again and holds what was scheduled on it', async t => {
  const network = testNetwork()
  const app = await stump({ edge: request => network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const { person, account, draft, read, answer, standing, records } = await company(app, network)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: any }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Writer' })).body
  const call = (tool, args) => app.mcp(agent.token, tool, args)
  const send = (item, action = 'publish', more = {}) => call(SCHEDULE, { action, item_id: item.id, account_id: account.id, ...more })
  const notice = async () => (await call()).result.tools.find(tool => tool.name === SCHEDULE)._meta['com.runeditrun/standing']

  // Every tool that sends says in its own description when a send waits for the owner and when it does not; no other tool does.
  const saying = (await call()).result.tools.filter(tool => /first post, reply or comment waits for the owner's yes.*rule that names external.*lasting yes/.test(tool.description)).map(tool => tool.name)
  assert.deepEqual(saying.sort(), ['stump.calendar.plan', 'stump.inbox.reply', SCHEDULE])

  // Saving and reading ask nobody. The first post shows its exact words and where they go.
  const written = await call('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text: 'Exports keep the notes on every booking.' })
  assert.equal(written.error, null)
  const first = written.result.structuredContent
  const key = crypto.randomUUID(), held = await send(first, 'publish', { idempotency_key: key })
  const asked = pending(held), shown = await read(asked)
  assert.equal(shown.standing.surface, 'stump.post')
  assert.equal(shown.summary.text, first.text)
  assert.ok(shown.summary.recipients[0].includes(network.company.handle))
  assert.deepEqual(records(), [])

  // Once is for that post alone.
  assert.equal((await answer(asked, 'once')).body.approval.state, 'executed')
  assert.deepEqual([records(), await standing()], [[first.text], []])
  assert.equal((await send(first, 'publish', { idempotency_key: key })).result.structuredContent.outcome, 'posted')
  const second = await draft('Waiting lists now fill a cancelled visit.')
  const again = pending(await send(second))
  assert.equal(records().length, 1)

  // A lasting yes sends this one and lets the next go without asking.
  assert.equal((await answer(again, 'standing')).body.approval.state, 'executed')
  const [yes] = await standing()
  assert.deepEqual([yes.surface, yes.in_force, yes.revoked_at], ['stump.post', true, null])
  assert.deepEqual((await notice()).map(kind => [kind.surface, kind.yes]).sort(), [['stump.comment', 'needed'], ['stump.post', 'standing'], ['stump.reply', 'needed']])
  const third = await draft('Tutors can share a term calendar with parents.')
  assert.equal((await send(third)).result.structuredContent.outcome, 'posted')
  assert.equal(records().length, 3)

  // Two posts scheduled on it: one goes out while it stands, the other is held once it is taken back.
  const early = Date.now() + 60_000, late = early + 600_000
  const [fourth, fifth] = [await draft('Reminders go out in the visitor\'s own time zone.'), await draft('Studios can close a single room for repairs.')]
  for (const [item, at] of [[fourth, early], [fifth, late]]) {
    const { error, result } = await send(item, 'schedule', { at: new Date(at).toISOString() })
    assert.equal(error, null, JSON.stringify(error))
    assert.equal(result.structuredContent.item.scheduled_by.standing, yes.id)
  }
  await app.scheduled(early)
  assert.equal(records().length, 4)
  assert.equal((await app.json('stranger', `/agents/api/standing/${yes.id}/take-back`, {})).status, 401)
  assert.equal((await app.json('owner', `/agents/api/standing/${yes.id}/take-back`, {})).status, 200)
  assert.ok((await standing())[0].revoked_at)
  await app.scheduled(late)
  const stopped = await person('stump.drafts.revise', { action: 'get', item_id: fifth.id })
  assert.deepEqual([stopped.state, stopped.hold.code, records().length], ['held', 'standing_withdrawn', 4])
  const sixth = await draft('Front desks can print the day on one page.')
  pending(await send(sixth))

  // The owner's own answer for sends outside the company is that yes: nothing is held.
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { ...any, rules: [...any.rules, { id: 'sends', class: 'external', do: 'autonomous' }] } }, 'PUT')).status, 200)
  assert.equal((await send(await draft('Two clinics can now share one waiting list.'))).result.structuredContent.outcome, 'posted')
})

test('the owner reads every word before the yes, and the approval then says what became of the post', async t => {
  const network = testNetwork()
  const app = await stump({ edge: request => network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const { person, account, draft, read, answer, records } = await company(app, network)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: any }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Writer' })).body
  const send = (item, action = 'publish', more = {}) => app.mcp(agent.token, SCHEDULE, { action, item_id: item.id, account_id: account.id, ...more })

  const parts = ['Recurring bookings are here. Set the pattern once and every later visit books itself, holidays and closing days included, with no copying.',
    'Visitors see the whole series before they confirm. Moving one visit leaves the others where they are, and the front desk sees each change at once.']
  const thread = await person('stump.drafts.write', { action: 'create', format: 'thread', network: 'bluesky', account_id: account.id, parts })
  const at = new Date(Date.now() + 86_400_000).toISOString()
  const planned = pending(await send(thread, 'schedule', { at })), shown = await read(planned)
  assert.equal(shown.summary.text, parts.join('\n\n'))
  assert.ok(shown.summary.items[0].endsWith(`, ${at.slice(11, 19)} (UTC)`) && shown.summary.recipients[0].includes(network.company.handle), JSON.stringify(shown.summary))
  assert.match((await answer(planned, 'once')).body.approval.links[0].name, /^Scheduled on bluesky for /)

  // The network refuses the first; the approval says so and leads to the post in Stump. The next goes out, and it leads there.
  const refused = await draft('Rooms can now be booked by the half hour.'), asked = pending(await send(refused))
  network.faults.create = 'reject'
  const { approval } = (await answer(asked, 'once')).body
  assert.equal(approval.state, 'executed')
  assert.match(approval.links[0].name, /^Not posted\. bluesky refused it: ./)
  assert.equal(approval.links[0].url, `${app.origin}/app/compose?item=${refused.id}`)
  assert.deepEqual(records(), [])
  const sent = await draft('Rooms can be named after what they hold.')
  const after = (await answer(pending(await send(sent)), 'once')).body.approval
  const { url } = await person('stump.drafts.revise', { action: 'get', item_id: sent.id })
  assert.deepEqual(after.links, [{ url, name: 'Posted on bluesky' }])
})

test('a yes to posts does not cover a reply, and a reply shows its words and whom it answers', async t => {
  const network = testNetwork()
  const app = await stump({ edge: request => network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const { person, account, draft, read, answer, standing } = await company(app, network)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: any }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Writer' })).body
  const item = await draft('Recurring visits can skip public holidays.')
  await answer(pending(await app.mcp(agent.token, SCHEDULE, { action: 'publish', item_id: item.id, account_id: account.id })), 'standing')
  const { items: [entry] } = await person('stump.ledger.search', { action: 'search', state: 'posted' })
  await network.handle(new Request('https://stump-test.example/_test/posts', { method: 'POST',
    body: JSON.stringify({ author: 'reader.stump-test.example', text: 'Does it skip school holidays too?', reply_to: entry.network_id }) }))
  await person('stump.inbox.read', { action: 'poll', account_id: account.id, entry_id: entry.id })
  const [asked] = (await person('stump.inbox.read', { action: 'list', account_id: account.id })).items
  assert.ok(asked, 'the reader\'s reply arrived')
  const text = 'It does, once you add the school calendar.'
  const approval = pending(await app.mcp(agent.token, REPLY, { action: 'reply', inbox_item_id: asked.id, account_id: account.id, text })), shown = await read(approval)
  assert.deepEqual([shown.standing.surface, shown.summary.text, shown.summary.recipients[0]], ['stump.reply', text, '@reader.stump-test.example'])
  assert.equal((await answer(approval, 'once')).body.approval.state, 'executed')
  assert.deepEqual((await standing()).map(row => row.surface), ['stump.post'])
})

test('a paired agent\'s held first post carries the request for the owner\'s Today, the Business reads it there, and Stop ends a lasting yes', async t => {
  const network = testNetwork()
  const { app, context, token, adopt } = await paired(t, request => network.handle(request))
  await adopt(autonomousPolicy())
  const { account, draft, answer, standing } = await company(app, network), bearer = await token('stump:items')
  const send = item => app.mcp(bearer, SCHEDULE, { action: 'publish', item_id: item.id, account_id: account.id })
  const held = await send(await draft('Gyms can cap a class at any size.')), approval = pending(held)
  const request = held.result._meta['com.runeditrun/business-request']
  assert.deepEqual([request.tool, request.arguments.id, request.arguments.owner, request.arguments.tool],
    ['native_approval.reference', approval.id, context.person.sub, SCHEDULE])
  assert.ok(!JSON.stringify(request).includes('Gyms'), 'the request holds no words of the post')

  const { privateKey, kid, installationId } = context.signer
  async function pull(path, type, claims) {
    const iat = Math.floor(Date.now() / 1000)
    const signed = await signJws(privateKey, kid, type, { v: 1, iss: app.origin, aud: app.origin, sub: installationId, jti: crypto.randomUUID(), iat, exp: iat + 60, ...claims })
    return app.request('business', path, { method: 'POST', headers: { 'rer-business-today': 'v1' }, body: JSON.stringify({ pull: signed }) })
  }
  const { business, owner, actor, decision } = request.arguments
  const seen = await pull('/api/rer/native-approval-read', 'rer-native-approval-read+jwt', { business, manager: actor, owner, approval: approval.id, decision })
  const body = await seen.json()
  assert.deepEqual([seen.status, body.state, body.standing], [200, 'pending', true], JSON.stringify(body))
  assert.ok(JSON.stringify(body.ask).includes('Gyms can cap a class at any size.'))
  assert.equal((await app.json('business', '/api/rer/native-approval-read', { pull: 'unsigned' })).status, 401)

  assert.equal((await answer(approval, 'standing')).body.approval.state, 'executed')
  const listed = await (await pull('/api/rer/standing-approvals-read', 'rer-standing-approvals-read+jwt', { business, owner })).json()
  assert.deepEqual(listed.standing.map(row => [row.surface, row.in_force]), [['stump.post', true]])
  assert.equal((await send(await draft('Pools can split lanes between two clubs.'))).result.structuredContent.outcome, 'posted')
  await adopt(autonomousPolicy(), { revision: 2, paused: true })
  assert.equal((await standing())[0].in_force, false)
  assert.equal((await send(await draft('Libraries can lend a room by the hour.'))).error.code, 'agents_paused')
})
