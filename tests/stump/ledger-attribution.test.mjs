import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

test('reopening a published post counts its tagged redirects by revision and reads only that post’s Vane visits', async t => {
  const net = testNetwork(), vane = 'https://analytics.example.test', stats_key = 'synthetic-site-stats-key'
  let reads = 0, content, refuse = false
  const app = await stump({ edge(request) {
    const url = new URL(request.url)
    if (url.origin !== vane) return net.handle(request)
    reads++
    const filters = url.searchParams.getAll('filter')
    assert.equal(url.pathname, '/api/v1/stats')
    assert.equal(url.searchParams.get('site_id'), 'calendar')
    assert.deepEqual(filters, ['utm_content:is:' + content])
    assert.equal(request.headers.get('authorization'), 'Bearer ' + stats_key)
    if (refuse) return Response.json({ error: 'unavailable' }, { status: 403 })
    assert.equal(url.searchParams.get('period'), 'all')
    return Response.json({ site_id: 'calendar', from: '2026-01-01', to: '2026-12-20', time_zone: 'UTC',
      imported: false, filters, results: { visits: 1 } })
  } })
  t.after(() => app.stop())
  await app.owner()
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }], spend: { none: true } }
  await app.json('owner', '/agents/api/policy', { document }, 'PUT')
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Calendar manager' })).body
  async function act(name, action, args) {
    const answer = await app.mcp(token, 'stump.' + name, { action, ...args })
    assert.equal(answer.error, null, name + ' ' + action + ' ' + answer.error?.code)
    return answer.result.structuredContent
  }
  const account = async args => {
    const result = await app.action('owner', 'stump.accounts.connect', args)
    assert.equal(result.status, 200)
    return result.body.result
  }
  const { connection_id } = await account({ action: 'start', network: 'bluesky', owner: 'company', handle: net.company.handle })
  const { account: { id: account_id } } = await account({ action: 'complete', connection_id, app_password: APP_PASSWORD })
  await act('links.manage', 'set_rules', { own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const { id: item_id, utm_content } = await act('drafts.write', 'create', { format: 'post', network: 'bluesky', account_id, text: 'Export your calendar.' })
  content = utm_content
  assert.match(content, /^[a-z]{16}$/)
  assert.notEqual(content, item_id)
  const destination = 'https://fern.example/?utm_source=bluesky&utm_medium=social&utm_content=' + content
  const { code, short_url } = await act('links.manage', 'shorten', { destination })
  // The short link carries its tags on the destination. More tags on the link itself would only use up the post.
  const own = 'https://go.fern.example/s/' + code
  assert.equal((await act('links.manage', 'preview', { text: own, route: 'published', source: 'bluesky', campaign: 'launch', content })).links[0].tagged, own)
  await act('drafts.revise', 'save', { item_id, text: 'Export your calendar with event notes. ' + short_url })
  assert.equal((await act('items.schedule', 'publish', { item_id, account_id })).outcome, 'posted')
  const { items: [entry] } = await act('ledger.search', 'search', { account_id })
  assert.equal(entry.item_id, item_id)
  const reopen = async () => (await act('ledger.search', 'get', { entry_id: entry.id })).traffic
  const click = async agent => assert.equal((await app.request('visitor', '/s/' + code, { headers: { 'user-agent': agent } })).status, 302)
  await click('Mozilla/5.0')
  await click('Slackbot/1.0')
  await click('Mozilla/5.0')
  await act('links.manage', 'change_destination', { short_code: code, destination: destination.replace(content, 'different-item') })
  await click('Mozilla/5.0')
  const local = await reopen()
  assert.deepEqual([local?.clicks, local?.preview_hits, local?.visits, reads], [2, 1, null, 0])
  await act('stack.connect', 'connect', { seed: 'vane', origin: vane, site_id: 'calendar', secret: 'synthetic-annotations-key', stats_key })
  assert.equal((await reopen()).visits, 1)
  refuse = true
  const offline = await reopen()
  assert.deepEqual([offline.clicks, offline.visits, reads], [2, null, 2])
  await act('stack.connect', 'disconnect', { seed: 'vane' })
  assert.deepEqual(await reopen(), local)
  assert.equal(reads, 2)
})

test('approved creatives retain public labels and a pasted short link has one result across posting weeks', async t => {
  const net = testNetwork(), origin = 'https://stats.example.test', campaign = 'calendar'
  const from = '2026-12-14', to = '2026-12-21', reads = []
  let clock = Date.parse('2026-12-13T23:59Z'), visited
  const app = await stump({ clock: () => clock, edge(request) {
    const url = new URL(request.url)
    if (url.hostname === 'api.sendgrid.com') return null // Use the installation test's local invitation sink.
    if (url.origin !== origin) return net.handle(request)
    const filters = url.searchParams.getAll('filter')
    assert.equal(url.pathname, '/api/v1/stats')
    assert.deepEqual(Object.fromEntries(url.searchParams), { site_id: 'calendar', metrics: 'visits', imported: 'off',
      from, to, filter: filters[0] })
    reads.push(filters[0])
    return Response.json({ site_id: 'calendar', from, to, time_zone: 'UTC', imported: false, filters,
      results: { visits: Number(filters[0] === 'utm_content:is:' + visited) } })
  } })
  t.after(() => app.stop())
  const owner = await app.owner(), email = app.email('poster')
  async function person(name, args, role = 'owner') {
    const answer = await app.action(role, 'stump.' + name, args)
    assert.equal(answer.status, 200, answer.body.code)
    return answer.body.result
  }
  await person('team.manage', { action: 'invite', email, role: 'poster', display_name: 'Writer', connection: 'employee' })
  assert.equal(await app.signIn('poster', email), 303)
  const writer = (await app.json('poster', '/app/api/me')).body.person
  const { connection_id } = await person('accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: net.company.handle })
  const { account: { id: account_id } } = await person('accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })
  await person('links.manage', { action: 'set_rules', own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'publish', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Campaign manager' })).body
  async function act(name, args) {
    const answer = await app.mcp(token, 'stump.' + name, args)
    assert.equal(answer.error, null, name + ' ' + answer.error?.code)
    return answer.result.structuredContent
  }
  const draft = (text, person_id = owner.id) => act('drafts.write', { action: 'create', format: 'post', campaign, text, account_id, person_id })
  async function publish(item, text) {
    const args = { action: 'publish', item_id: item.id, account_id, expected_revision: item.revision, idempotency_key: 'publish-' + item.id }
    const before = net.records.size
    const { result } = await app.mcp(token, 'stump.items.schedule', args)
    const path = '/agents/api/approvals/' + (result.structuredContent?.approval ?? result._meta['com.runeditrun/approval']).id
    const { revision, summary_sha256, summary } = (await app.json('owner', path)).body.approval
    assert.ok(summary.items[0].includes(text))
    assert.equal(net.records.size, before)
    assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state, 'executed')
    const sent = await act('items.schedule', args)
    assert.equal(sent.outcome, 'posted')
    assert.equal(net.records.size, before + 1)
    assert.equal(net.records.get(sent.item.network_id).value.text, text)
    const { items: [receipt] } = await act('ledger.search', { action: 'search', q: item.utm_content })
    assert.deepEqual([receipt.utm_content, receipt.text, receipt.approved_by[0].id], [item.utm_content, text, owner.id])
    return receipt
  }
  const a = await draft('Dates https://fern.example/a')
  const b = await draft('Export https://fern.example/b')
  for (const item of [a, b]) {
    assert.match(item.utm_content, /^[a-z]{16}$/)
    assert.notEqual(item.utm_content, item.id)
  }
  assert.notEqual(a.utm_content, b.utm_content)
  const preview = await act('drafts.preview', { action: 'item', item_id: a.id })
  assert.equal(preview.tagged_text, a.text + '?utm_source=bluesky&utm_medium=social&utm_campaign=calendar&utm_content=' + a.utm_content)
  await publish(a, preview.tagged_text)
  const { text: destination } = await act('links.manage', { action: 'preview', route: 'published', source: 'bluesky',
    campaign, content: b.utm_content, text: 'https://fern.example/b' })
  assert.equal(new URL(destination).searchParams.get('utm_content'), b.utm_content)
  const { short_url, code } = await act('links.manage', { action: 'shorten', destination })
  const edited = await act('drafts.revise', { action: 'save', item_id: b.id, expected_revision: b.revision, text: 'Export with notes. ' + short_url })
  assert.equal(edited.utm_content, b.utm_content)
  const current = await act('drafts.revise', { action: 'get', item_id: b.id })
  assert.deepEqual([current.utm_content, current.revision], [b.utm_content, 2])
  const original = await publish(edited, edited.text)
  const csv = await act('ledger.search', { action: 'export_csv', q: b.utm_content })
  assert.ok(csv.csv.includes(',' + b.utm_content + ',published,posted,network,'))
  const query = { action: 'campaign', campaign, limit: 1 }
  const next = page => ({ offset: page.next_offset, continuation: page.next_continuation })
  const firstWeek = { ...query, period: 'week', date: '2026-12-13' }
  const before = await person('results.read', firstWeek)
  const entire = await person('results.read', query)
  async function stale(args, role = 'owner') {
    const { status, body } = await app.action(role, 'stump.results.read', args)
    assert.equal(status, 400)
    assert.deepEqual([body.code, body.field, body.result], ['invalid_arguments', 'continuation', undefined])
    assert.match(body.reason, /restart/)
  }
  await stale({ ...firstWeek, ...next(before), date: '2026-12-12' })
  await stale({ ...firstWeek, ...next(before), period: 'month' })
  clock += 120_000
  const repeat = await draft('How to transfer your entire archive into another planner. ' + short_url, writer.id)
  assert.equal(new Set([a, b, repeat].map(item => item.utm_content)).size, 3)
  const later = await publish(repeat, repeat.text)
  await stale({ ...query, ...next(entire) })
  // No selected post or group changed in the first week, but another
  // week's publication now shares the label.
  await stale({ ...firstWeek, ...next(before) })
  const reused = await person('results.read', firstWeek)
  await person('links.manage', { action: 'change_destination', short_code: code, destination: destination.replace('/b?', '/updated?') })
  await stale({ ...firstWeek, ...next(reused) })
  // The only visitor follows the repeat. Afterwards the destination and the ledger copy change.
  const visit = await app.request('visitor', new URL(later.text.split(' ').at(-1)).pathname, { headers: { 'user-agent': 'Mozilla/5.0' } })
  visited = new URL(visit.headers.get('location')).searchParams.get('utm_content')
  assert.equal(visited, b.utm_content)
  await person('links.manage', { action: 'change_destination', short_code: code, destination: destination.replace(visited, 'unrelated') })
  await person('ledger.correct', { action: 'correct', entry_id: later.id, note: 'Copy edit', text: preview.tagged_text })
  const published = await act('drafts.preview', { action: 'item', item_id: repeat.id })
  assert.equal(published.sent_text, repeat.text)
  await person('stack.connect', { action: 'connect', seed: 'vane', origin, site_id: 'calendar', secret: crypto.randomUUID(), stats_key: crypto.randomUUID() })
  const all = { action: 'campaign', campaign, vane_from: from, vane_to: to }
  const report = args => act('results.read', { ...all, ...args })
  const first = await report({ limit: 1 }), second = await report({ limit: 1, offset: first.next_offset })
  assert.deepEqual([first.next_offset, second.next_offset], [1, null])
  const groups = [...first.items, ...second.items]
  assert.deepEqual(reads.splice(0).sort(), [a, b].map(item => 'utm_content:is:' + item.utm_content).sort())
  const shared = groups.find(group => group.utm_content === visited)
  assert.deepEqual([shared.shared, shared.clicks, shared.visits], [true, 1, 1])
  assert.deepEqual(shared.sources.map(source => source.entry_id), [original.id, later.id])
  assert.deepEqual([first.totals.visits + second.totals.visits, groups.find(group => group.utm_content === a.utm_content).visits], [1, 0])
  const scoped = await person('results.read', all, 'poster')
  assert.deepEqual([scoped.coverage.total_entries, scoped.items[0].sources[0].entry_id], [1, later.id])
  for (const hidden of [original.id, original.url, original.network_id, owner.id]) assert.ok(!JSON.stringify(scoped).includes(hidden))
  for (const page of [scoped, await report({ period: 'week', date: '2026-12-13' }), await report({ period: 'week', date: from })]) {
    const tag = page.items.find(group => group.utm_content === visited)
    assert.deepEqual([tag.status, tag.shared, tag.visits, tag.clicks, tag.preview_hits, tag.sources.length], ['ambiguous', true, null, null, null, 1])
  }
  for (const receipt of [original, later]) {
    const { traffic } = await act('ledger.search', { action: 'get', entry_id: receipt.id })
    assert.deepEqual([traffic.status, traffic.shared, traffic.visits, traffic.clicks], ['ambiguous', true, null, null])
  }
  assert.deepEqual(reads, ['utm_content:is:' + a.utm_content])
  const start = await person('results.read', { ...all, limit: 1 })
  const follow = { ...all, limit: 1, ...next(start) }
  const count = reads.length
  for (const changed of [{ campaign: 'other' }, { account_id }, { limit: 2 }, { offset: 0 }, { offset: 2 },
    { vane_from: '2026-12-13' }, { vane_to: '2026-12-22' }, { continuation: '0'.repeat(64) }, next(first)]) {
    await stale({ ...follow, ...changed })
  }
  await stale(follow, 'poster')
  assert.equal(reads.length, count)
  const end = await person('results.read', follow)
  assert.deepEqual([end.selection_id, end.next_continuation, end.next_offset], [start.selection_id, null, null])
  assert.deepEqual([...start.items, ...end.items], groups)
  assert.equal((await app.action('owner', 'stump.results.read', { ...follow, continuation: '' })).body.code, 'invalid_arguments')
})
