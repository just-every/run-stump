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
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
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
  const { id: item_id } = await act('drafts.write', 'create', { format: 'post', network: 'bluesky', account_id, text: 'Export your calendar.' })
  content = item_id
  const destination = 'https://fern.example/?utm_source=bluesky&utm_medium=social&utm_content=' + content
  const { code, short_url } = await act('links.manage', 'shorten', { destination })
  await act('drafts.revise', 'save', { item_id, text: 'Export your calendar with event notes. ' + short_url })
  assert.equal((await act('items.schedule', 'publish', { item_id, account_id })).outcome, 'posted')
  const { items: [entry] } = await act('ledger.search', 'search', { account_id })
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
