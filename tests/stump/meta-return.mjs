// Run from a built checkout with the path of a built public v0.1.55 checkout. The same storage goes from v0.1.55 to this
// build with posts on the schedule, back again, and forward once more. Meta and Bluesky stand in at the network edge only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { unstable_splitSqlQuery } from 'wrangler'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'
import { APP, jpeg, meta } from './local-week/meta.mjs'

test('scheduled posts survive the update that adds Facebook and Instagram, the way back to v0.1.55 and the return', async t => {
  const old = resolve(process.argv[2])
  assert.match(JSON.parse(await readFile(resolve(old, 'package.json'), 'utf8')).version, /^0\.1\.5[56]$/, 'the last releases without migration 0775')
  let now = Date.now(), app
  const start = now, hour = count => start + count * 3_600_000, iso = count => new Date(hour(count)).toISOString()
  const bluesky = testNetwork(), facebook = meta({ now: () => now, picture: url => app.request('meta', new URL(url).pathname) })
  app = await stump({ edge: async request => await facebook.edge(request) ?? bluesky.handle(request), clock: () => now, checkout: old, restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const answer = await app.action('owner', `stump.${tool}`, args); assert.equal(answer.status, 200, `${tool} ${args.action}: ${JSON.stringify(answer.body)}`); return answer.body.result }
  const until = async count => { while (now < hour(count)) { now = Math.min(hour(count), now + 600_000); await app.scheduled(now) } }
  const item = id => act('drafts.revise', { action: 'get', item_id: id }), states = async (...ids) => (await Promise.all(ids.map(item))).map(row => row.state)
  const sent = text => [...bluesky.records.values()].filter(row => row.value.text === text).length
  const onMeta = () => [...facebook.posts.values()].map(row => row.text).concat([...facebook.media.values()].map(row => row.caption))
  const attach = id => act('items.media', { action: 'attach', item_id: id, file: { name: 'van.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'The Harbor van' })
  const write = async (account_id, text, more = {}) => (await act('drafts.write', { action: 'create', format: 'post', account_id, text, ...more })).id
  const plan = async (account_id, text, count, picture) => { const id = await write(account_id, text); if (picture) await attach(id); await act('items.schedule', { action: 'schedule', item_id: id, account_id, at: iso(count) }); return id }

  // On v0.1.55: a person's post and one an agent scheduled with a yes are waiting for their time, and two requests still wait for a yes.
  const { connection_id } = await act('accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: bluesky.company.handle })
  const sky = (await act('accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'rest', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body
  const ask = async (item_id, count) => { const waits = (await app.mcp(token, 'stump.items.schedule', { action: 'schedule', item_id, account_id: sky, at: iso(count) })).result?._meta?.['com.runeditrun/approval']; assert.ok(waits); return waits.id }
  const read = async id => (await app.json('owner', `/agents/api/approvals/${id}`)).body.approval
  const yes = async id => { const { revision, summary_sha256 } = await read(id); return (await app.json('owner', `/agents/api/approvals/${id}/approve`, { revision, summary_sha256, yes: 'once' })).body.approval }
  const byPerson = await plan(sky, 'Open late on Thursday.', 2), byAgent = await write(sky, 'Two places left in the workshop.')
  assert.equal((await yes(await ask(byAgent, 2))).state, 'executed')
  const plain = await write(sky, 'The shop is closed on Monday.'), pictured = await write(sky, 'The van has a new roof rack.'); await attach(pictured)
  const plainAsked = await ask(plain, 3), picturedAsked = await ask(pictured, 3)
  await act('calendar.pause', { action: 'pause', scope: 'all' })

  // The update: the one migration, then the new files. Nothing in the store changes, and nothing goes out before publishing is resumed.
  const kept = async () => ({ items: (await app.db.prepare('SELECT * FROM stump_items ORDER BY id').all()).results, accounts: (await app.db.prepare('SELECT * FROM stump_accounts ORDER BY id').all()).results,
    asked: (await app.db.prepare('SELECT * FROM agent_door_approvals ORDER BY id').all()).results })
  const before = await kept()
  await app.db.batch(unstable_splitSqlQuery(await readFile('migrations/core/0775_stump_meta.sql', 'utf8')).map(sql => app.db.prepare(sql)))
  await app.restart(process.cwd())
  assert.deepEqual(await kept(), before)
  now += 60_000
  await act('calendar.pause', { action: 'resume', scope: 'all' })
  assert.equal((await yes(plainAsked)).state, 'executed')
  const changed = await yes(picturedAsked)
  assert.notEqual(changed?.state, 'executed', 'a request for a post with a picture now shows the picture, so it is asked again')
  assert.equal((await yes(await ask(pictured, 3))).state, 'executed')
  await until(4)
  assert.deepEqual(await states(byPerson, byAgent, plain, pictured), ['posted', 'posted', 'posted', 'posted'])
  for (const text of ['Open late on Thursday.', 'Two places left in the workshop.', 'The shop is closed on Monday.', 'The van has a new roof rack.']) assert.equal(sent(text), 1, text)

  // On this build the company connects its Page and its Instagram account. One post is out, others wait for their time.
  await act('setup.apps', { action: 'set', network: 'facebook', client_id: APP.id, client_secret: APP.secret })
  const connect = async (network, args) => {
    const started = await act('accounts.connect', { network, owner: 'company', action: 'start', ...args }), url = new URL(started.consent_url), callback = new URL(url.searchParams.get('redirect_uri'))
    await app.request('owner', `${callback.pathname}?${new URLSearchParams({ code: randomUUID(), state: url.searchParams.get('state') })}`)
    const { outcome } = (await act('accounts.connect', { action: 'list', connection_id: started.connection_id })).connection
    return outcome.account_id ?? (await act('accounts.connect', { action: 'complete', connection_id: started.connection_id, page_id: outcome.pages.find(row => row.name === 'Harbor Plumbing').page_id })).account.id
  }
  const page = await connect('facebook'), gram = await connect('instagram')
  const out = await plan(page, 'Frost is due on Tuesday.', 5); await until(6)
  assert.deepEqual([await states(out), onMeta()], [['posted'], ['Frost is due on Tuesday.']])
  const onPage = await plan(page, 'Book a boiler check for February.', 8), onGram = await plan(gram, 'The van is ready for the frost.', 8, true), onSky = await plan(sky, 'New hours from March.', 8)

  // The way back as the update instructions give it: pause, disconnect both, then the old files. Their queue is back in drafts.
  await act('calendar.pause', { action: 'pause', scope: 'all' })
  for (const account_id of [page, gram]) await act('accounts.connect', { action: 'disconnect', account_id })
  assert.deepEqual(await states(onPage, onGram, onSky), ['draft', 'draft', 'paused'])
  await app.restart(old)
  const screens = async () => {
    for (const path of ['/app', '/app/calendar', '/app/ledger', '/app/settings/accounts', '/app/inbox', `/app/compose?item=${onPage}`]) { const page = await app.request('owner', path); assert.equal(page.status, 200, path) }
    await act('accounts.connect', { action: 'list' }); await act('calendar.plan', { action: 'range', from: iso(-24).slice(0, 10), to: iso(48).slice(0, 10) })
    const entry = (await act('ledger.search', { action: 'search', q: 'Frost is due' })).items[0]
    assert.deepEqual([(await act('ledger.search', { action: 'get', entry_id: entry.id })).state, entry.network], ['posted', 'facebook'])
    assert.equal((await app.mcp(token)).status, 200)
  }
  await screens()
  await act('calendar.pause', { action: 'resume', scope: 'all' }); await until(9)
  assert.deepEqual([await states(onPage, onGram, onSky), sent('New hours from March.'), onMeta().length], [['draft', 'draft', 'posted'], 1, 1])

  // Forward again: the same accounts come back with their history, and the drafts go out when they are scheduled again.
  await app.restart(process.cwd())
  assert.deepEqual([await connect('facebook'), await connect('instagram')], [page, gram])
  for (const [id, account_id] of [[onPage, page], [onGram, gram]]) await act('items.schedule', { action: 'schedule', item_id: id, account_id, at: iso(10) })
  await until(11)
  assert.deepEqual([await states(onPage, onGram), onMeta().length], [['posted', 'posted'], 3])

  // Without the disconnect the old files send nothing to Meta either: a post that comes due is held there, and waits for a new time after the return.
  const left = await plan(page, 'Pipes freeze first in the loft.', 13)
  await app.restart(old); await screens(); await until(14)
  const held = await item(left)
  assert.deepEqual([held.state, held.hold.code, onMeta().length], ['held', 'no_publisher', 3])
  await app.restart(process.cwd()); await until(15)
  assert.deepEqual([await states(left), onMeta().length], [['held'], 3], 'nothing late goes out by itself')
  await act('items.schedule', { action: 'publish', item_id: left, account_id: page })
  assert.deepEqual([await states(left), onMeta().length], [['posted'], 4])
})
