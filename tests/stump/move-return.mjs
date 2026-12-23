// Run from a built checkout with the path of a built public v0.1.57 checkout. The same storage goes from v0.1.57 to this
// build with posts on the schedule and requests waiting, back again with a move from another tool half done, and forward
// once more. Meta and Bluesky stand in at the network edge only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'
import { APP, INSTAGRAM, jpeg, meta, PAGE } from './local-week/meta.mjs'

test('queued posts and waiting requests survive the update from v0.1.57, the way back to it and the return', async t => {
  const old = resolve(process.argv[2])
  assert.equal(JSON.parse(await readFile(resolve(old, 'package.json'), 'utf8')).version, '0.1.57', 'the release before this one')
  assert.deepEqual(await readdir('migrations/core'), await readdir(resolve(old, 'migrations/core')), 'both use the same store')
  let now = Date.now(), app
  const start = now, hour = count => start + count * 3_600_000, iso = count => new Date(hour(count)).toISOString()
  const bluesky = testNetwork(), network = meta({ now: () => now, picture: url => app.request('meta', new URL(url).pathname) })
  app = await stump({ edge: async request => await network.edge(request) ?? bluesky.handle(request), clock: () => now, checkout: old, restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const owner = (tool, args) => app.action('owner', `stump.${tool}`, args)
  const act = async (tool, args) => { const answer = await owner(tool, args); assert.equal(answer.status, 200, `${tool} ${args.action}: ${JSON.stringify(answer.body)}`); return answer.body.result }
  const until = async count => { while (now < hour(count)) { now = Math.min(hour(count), now + 600_000); await app.scheduled(now) } }
  const item = id => act('drafts.revise', { action: 'get', item_id: id }), states = async (...ids) => (await Promise.all(ids.map(item))).map(row => row.state)
  /** How often these words went out, on any network. */
  const out = text => [...bluesky.records.values()].filter(row => row.value.text === text).length + [...network.posts.values(), ...network.media.values()].filter(row => (row.text ?? row.caption) === text).length
  const write = async (account_id, text) => {
    const { id } = await act('drafts.write', { action: 'create', format: 'post', account_id, text })
    if (account_id !== sky) await act('items.media', { action: 'attach', item_id: id, file: { name: 'van.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'The Harbor van' })
    return id
  }
  const plan = async (account_id, text, count) => { const id = await write(account_id, text); await act('items.schedule', { action: 'schedule', item_id: id, account_id, at: iso(count) }); return id }
  const bring = async (source, file) => {
    const preview = await act('data.import', { action: 'import_plan', source, file: { name: 'move.json', text: JSON.stringify(file) } })
    let moved; do moved = await act('data.import', { action: 'import_apply', plan_id: preview.plan_id }); while (!moved.done)
    return preview.plan_id
  }

  // On v0.1.57 the company has a Page, an Instagram account and a Bluesky account.
  const { connection_id } = await act('accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: bluesky.company.handle })
  const sky = (await act('accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account.id
  await act('setup.apps', { action: 'set', network: 'facebook', client_id: APP.id, client_secret: APP.secret })
  const connect = async name => {
    const started = await act('accounts.connect', { network: name, owner: 'company', action: 'start' }), url = new URL(started.consent_url), callback = new URL(url.searchParams.get('redirect_uri'))
    await app.request('owner', `${callback.pathname}?${new URLSearchParams({ code: randomUUID(), state: url.searchParams.get('state') })}`)
    const { outcome } = (await act('accounts.connect', { action: 'list', connection_id: started.connection_id })).connection
    return outcome.account_id ?? (await act('accounts.connect', { action: 'complete', connection_id: started.connection_id, page_id: PAGE.id })).account.id
  }
  const page = await connect('facebook'), gram = await connect('instagram')
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'rest', class: '*', do: 'autonomous' }, { id: 'out', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body
  const ask = async (tool, args) => { const answer = await app.mcp(token, `stump.${tool}`, args), waits = answer.result?._meta?.['com.runeditrun/approval']; assert.ok(waits, JSON.stringify(answer)); return waits.id }
  const yes = async id => {
    const { revision, summary_sha256 } = (await app.json('owner', `/agents/api/approvals/${id}`)).body.approval
    const answer = (await app.json('owner', `/agents/api/approvals/${id}/approve`, { revision, summary_sha256, yes: 'once' })).body
    return answer.approval ?? answer
  }

  // Posts wait for their time, one moved from Buffer among them, and requests wait for a yes.
  const byPerson = [await plan(sky, 'Open late on Thursday.', 2), await plan(page, 'Frost is due on Tuesday.', 2), await plan(gram, 'The van is ready for the frost.', 2)]
  const asked = [], askedPosts = []
  for (const [account_id, text] of [[sky, 'The shop is closed on Monday.'], [page, 'Book a boiler check for February.'], [gram, 'A new roof rack for the van.']]) {
    const item_id = await write(account_id, text)
    askedPosts.push(item_id); asked.push(await ask('items.schedule', { action: 'schedule', item_id, account_id, at: iso(3) }))
  }
  const buffer = (id, status, text) => ({ id, channelId: 'b1', status, text, dueAt: iso(3), sentAt: null, updatedAt: iso(-1), externalLink: null, author: { name: 'Bo' }, tags: [], notes: [], error: null, assets: [], metrics: null, metadata: null })
  const bufferFile = { format: 'buffer-graphql', answers: [{ data: { channels: [{ id: 'b1', service: 'bluesky', type: 'profile', name: bluesky.company.handle, displayName: 'Harbor', timezone: 'UTC', postingSchedule: [] }] } },
    { data: { posts: { edges: [{ node: buffer('m1', 'scheduled', 'Moved here from Buffer.') }], pageInfo: { hasNextPage: false, endCursor: null } } } }] }
  await bring('buffer', bufferFile)
  const moved = (await act('drafts.revise', { action: 'list', q: 'Moved here from Buffer' })).items[0].id
  await act('calendar.plan', { action: 'record_clearance', item_ids: [moved], confirm_source_cleared: true })
  const release = await ask('calendar.plan', { action: 'release_import', item_ids: [moved], confirm_source_cleared: true, clearance_id: (await item(moved)).hold.clearance.id })
  const shown = await write(sky, 'A draft for the customer to read.'), share = { action: 'create', item_id: shown, revision: 1, expires_at: iso(48) }, sharing = await ask('drafts.share', share)
  await act('calendar.pause', { action: 'pause', scope: 'all' })

  // The update changes files only: nothing in the store changes, and nothing goes out before publishing is resumed.
  const kept = async () => Object.fromEntries(await Promise.all(['stump_items', 'stump_accounts', 'stump_buffer_imports', 'agent_door_approvals'].map(async table => [table, (await app.db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results])))
  const before = await kept()
  await app.restart(process.cwd())
  assert.deepEqual(await kept(), before)
  now += 60_000; await app.scheduled(now)
  assert.equal(out('Open late on Thursday.'), 0)
  await act('calendar.pause', { action: 'resume', scope: 'all' })
  // Requests whose summary reads the same still count. A preview link now shows its words, so its request is asked again and did nothing.
  for (const id of [...asked, release]) assert.equal((await yes(id)).state, 'executed')
  assert.match(JSON.stringify(await yes(sharing)), /approval_evidence_changed/)
  assert.equal((await act('drafts.share', { action: 'list', item_id: shown })).links?.length ?? 0, 0)
  assert.equal((await yes(await ask('drafts.share', share))).state, 'executed')
  await until(4)
  assert.deepEqual(await states(...byPerson, ...askedPosts, moved), Array(7).fill('posted'))
  for (const text of ['Open late on Thursday.', 'Frost is due on Tuesday.', 'The van is ready for the frost.', 'The shop is closed on Monday.', 'Book a boiler check for February.', 'A new roof rack for the van.', 'Moved here from Buffer.']) assert.equal(out(text), 1, text)

  // On this build a move from Metricool is half done: one post released, one still waiting, one draft. Others are planned.
  const line = (id, status, text) => ({ id, account: 'sky', status, text, at: iso(9) })
  const file = { format: 'stump-posts', from: 'Metricool', time_zone: 'UTC', accounts: [{ id: 'sky', network: 'bluesky', handle: bluesky.company.handle }], posts: [line('r1', 'scheduled', 'Released from the other tool.'), line('r2', 'scheduled', 'Still waiting for the other tool.'), line('r3', 'draft', 'A draft in the other tool.')] }
  await bring('posts', file)
  const [released, waiting, draft] = await Promise.all(['Released from the other', 'Still waiting for the other', 'A draft in the other'].map(async q => (await act('drafts.revise', { action: 'list', q })).items[0].id))
  await act('calendar.plan', { action: 'release_import', item_ids: [released], confirm_source_cleared: true })
  const planned = [await plan(sky, 'New hours from March.', 9), await plan(page, 'Pipes freeze first in the loft.', 9), await plan(gram, 'One worn washer, ten minutes.', 9)]
  const reporter = await act('press.contacts', { action: 'create', kind: 'journalist', name: 'Jordan Reed', publication: 'Eastport News', contact_route: { kind: 'email', value: 'synthetic-stump-reporter@example.com', source_url: 'https://example.com/staff', read_at: iso(-24).slice(0, 10) } })
  await act('data.erase', { action: 'erase', subject: { kind: 'journalist', contact_id: reporter.id } })
  const { erasures } = await act('data.erase', { action: 'export' })

  // The way back as the update instructions give it: pause, drop the drafts of a posts file that nobody has confirmed, then the old files.
  await act('calendar.pause', { action: 'pause', scope: 'all' })
  await act('drafts.revise', { action: 'discard', item_id: draft })
  await app.restart(old)
  for (const path of ['/app', '/app/calendar', '/app/ledger', '/app/settings/accounts', '/app/settings/import', '/app/inbox', `/app/compose?item=${released}`]) assert.equal((await app.request('owner', path)).status, 200, path)
  assert.equal((await app.mcp(token)).status, 200)
  assert.equal((await owner('data.erase', { action: 'reapply', erasures })).status, 400, 'v0.1.57 does not take a list this build saved')
  await act('calendar.pause', { action: 'resume', scope: 'all' })
  assert.equal((await owner('items.schedule', { action: 'schedule', item_id: waiting, account_id: sky, at: iso(9) })).body.code, 'held')
  await bring('buffer', bufferFile)
  await until(10)
  assert.deepEqual(await states(released, waiting, draft, ...planned, moved), ['posted', 'paused', 'cancelled', 'posted', 'posted', 'posted', 'posted'])
  assert.deepEqual(['Released from the other tool.', 'Still waiting for the other tool.', 'A draft in the other tool.', 'New hours from March.', 'Pipes freeze first in the loft.', 'One worn washer, ten minutes.'].map(out), [1, 0, 0, 1, 1, 1])

  // Forward again: the move goes on where it stood, and nothing goes out twice.
  await app.restart(process.cwd())
  await act('data.erase', { action: 'reapply', erasures })
  await bring('posts', { ...file, posts: file.posts.map(post => post.id === 'r2' ? { ...post, at: iso(12) } : post) })
  assert.deepEqual(await states(released, waiting, draft), ['posted', 'paused', 'cancelled'])
  await act('calendar.plan', { action: 'release_import', item_ids: [waiting], confirm_source_cleared: true })
  await until(13)
  assert.deepEqual([await states(released, waiting, draft), out('Released from the other tool.'), out('Still waiting for the other tool.'), out('Moved here from Buffer.')], [['posted', 'posted', 'cancelled'], 1, 1, 1])
  assert.equal([...network.media.values()].length, 3)
  assert.equal((await act('accounts.connect', { action: 'list' })).items.find(row => row.id === gram).handle, INSTAGRAM.username)
})
