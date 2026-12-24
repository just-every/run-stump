// A person who closed the browser hears by mail, once, of the posts that need them; the network and the mail provider are fakes at the edge.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const OWNER = 'synthetic-stump-owner@example.com', NOTICES = 'stump.calendar.notices', SCHEDULE = 'stump.items.schedule'

/** Stump with one company Bluesky account and a clock; `net.create` says how the network takes a post, `net.mail` how the provider takes a mail. */
async function started(t, options = {}) {
  const network = testNetwork(), net = { create: null, mail: null, revoked: false }
  let now = Math.floor(Date.now() / HOUR) * HOUR
  const app = await stump({ ...options, clock: () => now, edge: async request => {
    const url = new URL(request.url)
    if (url.hostname === 'api.sendgrid.com') return net.mail === null ? null : new Response('{}', { status: net.mail })
    if (net.revoked && request.method === 'POST' && url.pathname.startsWith('/xrpc/com.atproto.')) return Response.json({ error: 'ExpiredToken', message: 'Token has been revoked' }, { status: 401 })
    if (url.pathname.endsWith('repo.createRecord')) network.faults.create = net.create
    return network.handle(request)
  } })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args, who = 'owner') => {
    const answer = await app.action(who, tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const connect = async () => {
    const { connection_id } = await act('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
    return (await act('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account
  }
  let written = 0
  const subjects = ['tutors', 'studios', 'clinics', 'libraries', 'pools', 'gyms', 'theatres', 'museums', 'gardens', 'kitchens', 'garages', 'galleries']
  const draft = async account => (await act('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text: `Private wording number ${written}: ${subjects[written++]} open early.` })).id
  const schedule = async (account, at) => {
    const item_id = await draft(account)
    await act(SCHEDULE, { action: 'schedule', item_id, account_id: account.id, at: new Date(at).toISOString(), time_zone: 'Europe/Berlin' })
    return item_id
  }
  const tick = async (forward = MINUTE) => { now += forward; await app.scheduled(now) }
  const told = (email = OWNER) => app.sentTo(email).filter(message => message.subject.startsWith('Stump: ')).map(message => ({ subject: message.subject, text: message.content[0].value, html: message.content[1].value }))
  return { app, network, net, act, connect, draft, schedule, tick, told, now: () => now, skip: forward => { now += forward } }
}

test('failed, unconfirmed and held posts reach the people who can act in one mail each time, once, and a refused mail goes again', async t => {
  const { app, network, net, act, connect, draft, schedule, tick, told, now, skip } = await started(t)
  const account = await connect(), editor = app.email('editor'), viewer = app.email('viewer')
  for (const [email, role] of [[editor, 'editor'], [viewer, 'viewer']]) {
    await act('stump.team.manage', { action: 'invite', email, display_name: `Synthetic ${role}`, role, connection: 'employee' })
    assert.equal(await app.signIn(role, email), 303)
  }
  assert.equal((await act(NOTICES, { action: 'set_mail', on: false }, 'editor')).state, 'off_for_you')

  // Three posts fail together: one mail names all three, says what still goes out, and quotes none of them.
  net.create = 'reject'
  for (let index = 0; index < 3; index++) await schedule(account, now() + HOUR)
  const later = await schedule(account, now() + 5 * HOUR)
  await tick(HOUR); await tick(); await tick()
  assert.equal(told().length, 1)
  const [first] = told()
  assert.match(first.subject, /^Stump: 3 things need you/)
  assert.equal(first.text.match(/Not posted: @\S+ on Bluesky, due /g).length, 3)
  assert.match(first.text, /What to press: Open the post/)
  assert.match(first.text, /1 other post goes out in the next 24 hours/)
  assert.match(first.text, /\(Europe\/Berlin\)/)
  assert.doesNotMatch(first.text + first.html, /Private wording|rejected this record/)
  assert.deepEqual([told(editor).length, told(viewer).length], [0, 0])
  const list = await act(NOTICES, { action: 'list' })
  assert.deepEqual([list.total, list.mail.state, ...list.items.map(item => item.told)], [3, 'on', 'sent', 'sent', 'sent'])
  // Signed in, the network's own words are there too.
  assert.match(list.items[0].reason, /rejected this record/)
  assert.equal((await act(NOTICES, { action: 'list' }, 'viewer')).total, 0)

  // The network keeps the post and loses its answer: told once it stays unconfirmed. The provider refuses the mail first, and nothing counts as told.
  net.create = 'lose_ack'; network.faults.read = 'missing'; net.mail = 400
  await tick(4 * HOUR); await tick()
  assert.equal((await act(NOTICES, { action: 'list' })).total, 3, 'not yet called unconfirmed')
  await tick(5 * MINUTE)
  const refused = await act(NOTICES, { action: 'list' })
  assert.deepEqual([refused.mail.state, refused.items.find(item => item.subject_id === later).told, told().length], ['refused', 'not_told', 1])
  net.mail = null
  await tick(5 * MINUTE); await tick()
  assert.equal(told().length, 2)
  assert.match(told()[1].text, /may or may not be out/)

  // The provider's answer is lost: the mail may have arrived, so it is never sent again, and the list says so.
  net.create = 'reject'; net.mail = 503
  const lost = await schedule(account, now() + HOUR)
  await tick(HOUR)
  net.mail = null
  await tick(HOUR); await tick(HOUR)
  assert.equal((await act(NOTICES, { action: 'list' })).items.find(item => item.subject_id === lost).told, 'unconfirmed')
  assert.equal(told().length, 2)
  // A Worker that ended before the provider answered leaves its claim, which no later run sends again.
  await app.db.prepare("UPDATE stump_notices SET state='sending'").run()
  await tick(HOUR)
  assert.equal(told().length, 2)
  // Someone who turns the mail on again hears of what is still open.
  await act(NOTICES, { action: 'set_mail', on: true }, 'editor')
  await tick()
  assert.equal(told(editor).length, 1)

  // Nobody is mailed while everything is paused, or about one paused account. What is still open is told once it goes on.
  const pause = (action, more = { scope: 'all' }) => act('stump.calendar.pause', { action, ...more })
  for (const covers of [{ scope: 'all' }, { scope: 'account', account_id: account.id }]) {
    const before = told().length, failing = await schedule(account, now() + HOUR), entry = async () => { const { items, mail } = await act(NOTICES, { action: 'list' }); return [items.find(item => item.subject_id === failing)?.mail_from ?? null, mail.state] }
    net.create = 'reject'; net.mail = 400
    await tick(HOUR)
    net.mail = null
    await pause('pause', covers)
    await tick(HOUR); await tick(HOUR)
    assert.deepEqual([told().length, await entry()], [before, [null, covers.scope === 'all' ? 'paused' : 'refused']])
    await pause('resume', covers)
    await tick(); await tick(HOUR)
    assert.equal(told().length, before + 1)
  }

  // A send whose Worker ended is told once, when the scheduler settles it as not confirmed.
  const before = told().length, cut = await schedule(account, now() + DAY)
  await app.db.prepare("UPDATE stump_items SET state='posting',updated_at=? WHERE id=?").bind(now(), cut).run()
  await app.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,reason,at) VALUES('cut-off',?,'scheduled','posting','scheduled time',?)").bind(cut, now()).run()
  await tick(20 * MINUTE)
  assert.equal(told().length, before)
  await tick(11 * MINUTE); await tick(HOUR); await tick(HOUR)
  assert.equal(told().length, before + 1)
  assert.match(told().at(-1).text, /cut off while it sent this post to Bluesky/)

  // A post out of another tool's queue is told like any other.
  const at = new Date(now() + 3 * HOUR).toISOString(), text = 'Private wording from the old queue.'
  const { plan_id } = await act('stump.data.import', { action: 'import_plan', source: 'posts', file: { name: 'posts.json', text: JSON.stringify({ format: 'stump-posts', from: 'Metricool', time_zone: 'UTC',
    accounts: [{ id: 'blue', network: 'bluesky', handle: network.company.handle }], posts: [{ id: 'q1', account: 'blue', status: 'scheduled', text, at }] }) } })
  let moved; do moved = await act('stump.data.import', { action: 'import_apply', plan_id }); while (!moved.done)
  const { items: [queued] } = await act('stump.drafts.revise', { action: 'list', state: 'paused', q: 'the old queue' })
  assert.equal(queued.account_id, account.id)
  await act('stump.calendar.plan', { action: 'release_import', item_ids: [queued.id], confirm_source_cleared: true })
  net.create = 'reject'
  await tick(3 * HOUR); await tick(HOUR)
  assert.equal(told().length, before + 2)
  assert.match(told().at(-1).subject, /^Stump: Not posted: @\S+ on Bluesky, due /)
  assert.doesNotMatch(told().at(-1).text, /Private wording/)

  // An answer to settle a post puts nothing out, so it is no mail to publish. A request that ends before its post is due is told a day before it ends.
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'all', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P2D' }] } }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Settler' })).body, asks = async args => {
    const answer = await app.mcp(token, SCHEDULE, args); assert.ok(answer.result?._meta?.['com.runeditrun/approval'], JSON.stringify(answer.error)); return answer.result._meta['com.runeditrun/approval'].id }
  const settles = await asks({ action: 'resolve', item_id: cut, decision: 'posted' }), far = await draft(account), asked = now()
  const ends = await asks({ action: 'schedule', item_id: far, account_id: account.id, at: new Date(now() + 10 * DAY).toISOString() })
  const listed = (await act(NOTICES, { action: 'list' })).items
  assert.ok(!listed.some(item => item.subject_id === settles))
  assert.equal(listed.find(item => item.subject_id === ends).mail_from, new Date(asked + DAY).toISOString())
  const until = told().length
  await tick(DAY + MINUTE)
  assert.equal(told().length, until + 1)
  assert.match(told().at(-1).text, /The request ends .*: without a yes by then the post does not go out\./)

  // What is open stays in the list however old it is, as it does on Today.
  await app.db.prepare("UPDATE stump_item_history SET at=? WHERE item_id=? AND to_state='failed'").bind(now() - 40 * DAY, queued.id).run()
  assert.ok((await act(NOTICES, { action: 'list' })).items.some(item => item.subject_id === queued.id))

  // A Bluesky thread cut off mid-way keeps its place; Compose and Today offer the look that the mail names.
  const thread = await act('stump.drafts.write', { action: 'create', format: 'thread', network: 'bluesky', account_id: account.id, parts: ['One.', 'Two.'] })
  await app.db.prepare("UPDATE stump_items SET state='posting',hold=json_object('kind','bluesky_thread'),updated_at=? WHERE id=?").bind(now(), thread.id).run()
  await app.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,reason,at) VALUES('cut-thread',?,'scheduled','posting','scheduled time',?)").bind(thread.id, now()).run()
  skip(31 * MINUTE)
  const row = (await act(NOTICES, { action: 'list' })).items.find(item => item.subject_id === thread.id)
  assert.deepEqual([row.kind, row.press.startsWith('Open the post and press Look for it on Bluesky')], ['uncertain', true])
})

test('an account to connect again is one mail however many posts wait, a yes is asked for a day ahead, and without mail every door says nobody is told', async t => {
  const { app, net, act, connect, draft, schedule, tick, told, now } = await started(t, { restartable: true })
  const account = await connect()
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'public', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P7D' }] } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Writer' })).body
  const waiting = await draft(account), due = now() + 3 * DAY
  const asked = await app.mcp(agent.token, SCHEDULE, { action: 'schedule', item_id: waiting, account_id: account.id, at: new Date(due).toISOString() })
  const approval = asked.result?._meta?.['com.runeditrun/approval']
  assert.ok(approval, JSON.stringify(asked.error ?? asked.result))
  const further = await draft(account)
  await app.mcp(agent.token, SCHEDULE, { action: 'schedule', item_id: further, account_id: account.id, at: new Date(due + DAY).toISOString() })
  await tick(HOUR); await tick(DAY)
  assert.equal(told().length, 0, 'a yes that is not needed yet is no mail')
  // An agent that reads the list sees that a mail is still to come, and when.
  const early = await act(NOTICES, { action: 'list' })
  assert.deepEqual(early.items.map(item => [item.told, item.mail_from]).sort(), [['not_told', new Date(due - DAY).toISOString()], ['not_told', new Date(due).toISOString()]])
  await tick(DAY - HOUR)
  await tick(); await tick(HOUR)
  assert.equal(told().length, 1)
  assert.match(told()[0].text, /1 more request to post waits for your yes, the next due /)
  await act('stump.drafts.revise', { action: 'discard', item_id: further })
  assert.match(told()[0].subject, /Waiting for a yes: a post for @\S+ on Bluesky, due /)
  assert.ok(told()[0].text.includes(`${app.origin}/agents/approvals/${approval.id}`))

  net.revoked = true
  const lost = []
  for (let index = 0; index < 5; index++) lost.push(await schedule(account, now() + HOUR + index * HOUR))
  const ended = now() + HOUR
  for (let index = 0; index < 8; index++) await tick(HOUR)
  assert.equal(told().length, 2)
  // Which account, since when, the times of the five and nothing of their words.
  assert.match(told()[1].text, /Nothing has gone out there since \w+ \d+ \w+, \d\d:\d\d \(Europe\/Berlin\)\. 5 posts are held and do not go out by themselves, planned for (?:\w+ \d+ \w+, \d\d:\d\d(?:; )?){5} \(Europe\/Berlin\)/)
  assert.doesNotMatch(told()[1].text + told()[1].html, /Private wording/)
  assert.ok(told()[1].text.includes(`${app.origin}/app/settings/accounts?reconnect=${account.id}`))

  const range = async () => {
    const day = new Date(now()).toISOString().slice(0, 10), next = new Date(now() + DAY).toISOString().slice(0, 10)
    return (await app.mcp(agent.token, 'stump.calendar.plan', { action: 'range', from: day, to: next })).result.structuredContent
  }
  assert.equal((await range()).needs_you.mail, 'on')
  // The calendar an agent reads each day names the account, since when, the posts it holds and where a person signs in again.
  const [named] = (await range()).needs_you.sign_in_ended
  assert.deepEqual([named.account_id, named.since, named.posts.map(post => [post.item_id, post.held]), named.reconnect_url],
    [account.id, new Date(ended).toISOString(), lost.map(id => [id, true]), `${app.origin}/app/settings/accounts?reconnect=${account.id}`])
  await app.restart(undefined, { MAIL_PROVIDER: 'none', MAIL_API_KEY: undefined, MAIL_FROM: undefined })
  const { needs_you } = await range()
  assert.deepEqual([needs_you.total, needs_you.mail], [2, 'not_set_up'])
  assert.match(needs_you.note, /^Nobody is told by mail/)
  const list = (await app.mcp(agent.token, NOTICES, { action: 'list' })).result.structuredContent
  assert.deepEqual(list.items.map(item => item.kind).sort(), ['approval', 'reconnect'])
  // Connecting the account again sends nothing by itself, so its held posts stay in the list until they have a new time.
  net.revoked = false
  await connect()
  const after = (await act(NOTICES, { action: 'list' })).items.find(item => item.kind === 'reconnected')
  assert.deepEqual([after.subject_id, after.posts_held, after.told, after.mail_from], [account.id, 5, 'not_told', null])
  // Whether a person is told is theirs to decide, not their agent's.
  assert.ok((await app.mcp(agent.token, NOTICES, { action: 'set_mail', on: false })).error)

  // A sign-in that ends while no post waits on it is told too, once, and only while it is news.
  await app.restart()
  for (const item_id of lost) await act('stump.drafts.revise', { action: 'discard', item_id })
  const end = at => app.db.prepare("UPDATE stump_accounts SET state='expired',state_reason='Its access was revoked at the network.',connected_at=?,updated_at=? WHERE id=?").bind(at - HOUR, at, account.id).run()
  const before = told().length
  await end(now() - 4 * DAY); await tick(HOUR)
  assert.deepEqual([told().length, (await act(NOTICES, { action: 'list' })).items.find(item => item.kind === 'reconnect').mail_from], [before, null])
  await end(now()); await tick(HOUR); await tick(HOUR)
  assert.equal(told().length, before + 1)
  assert.match(told().at(-1).text, /No planned post waits on it\./)
})
