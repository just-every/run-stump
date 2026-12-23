import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, RELEASE, RULES, serveTestNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'sends', class: 'external', do: 'autonomous' }, { id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

test('an agent new to Stump finds a venue, reads its rules, publishes a checked post and reads its counted click', async t => {
  const network = await serveTestNetwork()
  t.after(() => network.close())
  const app = await stump({ bindings: { AUTH_LOCAL: 'true', STUMP_NETWORK_EDGE: network.origin }, edge: async request => {
    if (!request.url.startsWith(network.origin + '/')) return null
    const headers = new Headers(request.headers)
    headers.delete('content-length')
    return fetch(request.url, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer() })
  } })
  t.after(() => app.stop())
  await app.owner()
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'New marketer' })).body
  const call = (tool, action, args = {}) => app.mcp(token, 'stump.' + tool, { action, ...args })
  async function act(tool, action, args) {
    const answer = await call(tool, action, args)
    assert.ok(answer.result && !answer.result.isError, JSON.stringify(answer.error ?? answer.rpcError))
    return answer.result.structuredContent
  }
  const words = answer => JSON.parse(answer.result.content[0].text)

  // Signing in at the network stays a person's step, and the agent is told where they do it.
  const handle = network.company.handle
  const started = await act('accounts.connect', 'start', { network: 'bluesky', owner: 'company', handle })
  assert.ok(started.next.includes(app.origin + '/app/settings/accounts'))
  assert.equal((await call('accounts.connect', 'complete', { connection_id: started.connection_id, app_password: APP_PASSWORD })).error.code, 'person_only')
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'complete', connection_id: started.connection_id, app_password: APP_PASSWORD })).status, 200)
  const [account] = (await act('accounts.connect', 'list')).items
  assert.equal(account.state, 'connected')

  // Listening shows where people ask; the agent adds that place.
  await fetch(network.origin + '/_test/posts', { method: 'POST', body: JSON.stringify({ author: 'reader.stump-test.example', text: 'Which shared calendar keeps notes when you export it?' }) })
  const watch = await act('watches.manage', 'create', { name: 'Shared calendars', terms: { any: ['shared calendar'] }, sources: [{ kind: 'bluesky' }] })
  assert.equal((await act('findings.work', 'list', { watch_id: watch.id, view: 'compact' })).total, 1)
  const [me] = (await act('team.manage', 'list')).items
  const product = await act('brand.manage', 'product_create', { name: 'Test Calendar', urls: ['https://stump-test.example/calendar'] })
  await act('brand.manage', 'claim_create', { product_id: product.id, kind: 'allowed', owner_id: me.id, text: 'Exports from Test Calendar include the notes on each event', proof: { url: RELEASE }, review_on: '2099-01-01' })
  const venue = await act('venues.manage', 'propose', { url: 'https://bsky.app', name: 'Bluesky' })
  const draft = await act('drafts.write', 'create', { format: 'post', account_id: account.id, venue_id: venue.id, product_id: product.id, campaign: 'export',
    text: 'Exports from Test Calendar include the notes on each event. https://stump-test.example/calendar' })

  // Unread rules hold the post for reading, not for a member, and the way out is named.
  const unread = await call('items.schedule', 'publish', { item_id: draft.id, account_id: account.id })
  assert.equal(unread.error.code, 'item_flagged')
  assert.equal(unread.error.flags[0].unrecorded, true)
  assert.match(words(unread).next, /check_page/)
  // Where policy asks first, the person sees the address the agent wants read, and nothing is fetched.
  const ask = { id: 'ask', class: 'external', counterparty: 'public', do: 'approval', approver: ['person:' + me.id], wait: 'PT1H' }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { ...policy, rules: [ask, ...policy.rules] } }, 'PUT')).status, 200)
  const asked = await call('venues.rules', 'check_page', { venue_id: venue.id, source_url: RULES })
  const { approval } = (await app.json('owner', '/agents/api/approvals/' + asked.result._meta['com.runeditrun/approval'].id)).body
  assert.deepEqual(approval.summary.items, ['Read ' + RULES])
  assert.ok(!(await (await fetch(network.origin + '/_test/log')).text()).includes('/rules'))
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const read = await act('venues.rules', 'check_page', { venue_id: venue.id, source_url: RULES })
  assert.match(read.page.text, /A company may post from its own account/)
  assert.deepEqual([read.page.recorded, read.pages], [false, []])
  assert.deepEqual((await act('venues.rules', 'routes', { venue_id: venue.id })).routes, ['handoff_draft', 'handoff_brief'], 'reading a page records no rule')
  const rule = value => ({ value, source_url: RULES, read_at: read.page.read_at })
  await act('venues.rules', 'set', { venue_id: venue.id, rules: { posting: rule('api'), ai_text: rule('allowed'), self_promotion: rule('allowed'), links: rule('allowed') } })

  // The check says a direct link cannot be counted while that can still change.
  const check = () => act('drafts.check', 'run', { item_id: draft.id })
  assert.equal((await check()).link_results.status, 'untagged')
  await act('links.manage', 'set_rules', { own_domains: ['stump-test.example'], mediums: { published: 'social', handoff: 'community' } })
  const direct = (await check()).link_results
  assert.equal(direct.status, 'not_counted')
  // On a Stump that only its own computer can open, a short link would be dead for the public, and every answer that offers one says so.
  assert.match(direct.warning, /opens only on the computer Stump runs on/)
  const short = await act('links.manage', 'shorten', { destination: direct.shorten[0].destination })
  assert.equal(short.warning, direct.warning)
  const saved = await act('drafts.revise', 'save', { item_id: draft.id, expected_revision: draft.revision, text: draft.text.replace(direct.shorten[0].original, short.short_url) })
  const checked = await check()
  assert.deepEqual([checked.passed, checked.link_results.status, checked.link_results.by], [true, 'counted', ['short_link']])

  const sent = await act('items.schedule', 'publish', { item_id: draft.id, account_id: account.id, expected_revision: saved.revision })
  assert.equal(sent.outcome, 'posted')
  const visit = await app.request('reader', new URL(short.short_url).pathname)
  assert.equal(visit.headers.get('location'), direct.shorten[0].destination)
  const { items: [found] } = await act('ledger.search', 'search', { campaign: 'export', state: 'posted' })
  const entry = await act('ledger.search', 'get', { entry_id: found.id })
  assert.deepEqual([entry.network_id, entry.confirmation, entry.venue_id, entry.traffic.clicks], [sent.item.network_id, 'network', venue.id, 1])

  // The same short link in another post would blur both counts, and the check says so.
  const again = await act('drafts.write', 'create', { format: 'post', account_id: account.id, text: 'Meeting notes now travel with an exported calendar. ' + short.short_url })
  const blurred = (await act('drafts.check', 'run', { item_id: again.id })).link_results
  assert.deepEqual([blurred.status, blurred.by], ['not_counted', []])

  // A venue whose rules do keep posting for its members still says so.
  await act('venues.rules', 'set', { venue_id: venue.id, rules: { posting: rule('members_only') } })
  const reserved = await act('drafts.write', 'create', { format: 'post', account_id: account.id, venue_id: venue.id, text: 'A second, different note about sharing calendars.' })
  assert.equal(reserved.state, 'held')
  assert.equal(reserved.flags[0].unrecorded, undefined)
})
