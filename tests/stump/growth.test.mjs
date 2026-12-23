import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, FEED, PDS, RELEASE, serveTestNetwork, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1',
  rules: [{ id: 'authorized', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }], spend: { none: true } }

// The test network a manager runs (docs/test-network.md), reached the way a local runtime reaches it:
// every outbound request goes to STUMP_NETWORK_EDGE with its origin in a header.
test('an agent publishes a release to its own account through the test network, reads it back, answers a reply, hands off a reserved post and settles a lost answer once', async t => {
  const network = await serveTestNetwork()
  t.after(() => network.close())
  const app = await stump({ bindings: { AUTH_LOCAL: 'true', STUMP_NETWORK_EDGE: network.origin },
    // Miniflare hands every outbound request here; only the loopback edge is served, by the network itself.
    edge: async request => {
      if (!request.url.startsWith(network.origin + '/')) return null
      // Node computes the length of the forwarded bytes. Miniflare may combine
      // the Worker's length and its own into an invalid comma-separated header.
      const headers = new Headers(request.headers)
      headers.delete('content-length')
      return fetch(request.url, { method: request.method, headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer() })
    } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const control = async (path, body) => (await fetch(network.origin + path, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json()
  const person = async (tool, args) => {
    const answer = await app.action('owner', tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }

  const started = await person('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  assert.equal(started.needs, 'app_password')
  const { account } = await person('stump.accounts.connect', { action: 'complete', connection_id: started.connection_id, app_password: APP_PASSWORD })
  assert.deepEqual([account.handle, account.state], [network.company.handle, 'connected'])
  await person('stump.stack.connect', { action: 'connect_feed', feed_url: FEED })
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const grant = await app.json('owner', '/app/api/agent-credentials', { name: 'Release agent' })
  async function act(tool, action, args = {}) {
    const answer = await app.mcp(grant.body.token, 'stump.' + tool, { action, ...args })
    assert.ok(answer.result && !answer.result.isError, JSON.stringify(answer.error))
    return answer.result.structuredContent
  }
  const refused = async (tool, args) => (await app.mcp(grant.body.token, 'stump.' + tool, args)).error?.code

  // An eligible source becomes a checked variant scheduled on the company's own account; the due tick publishes it.
  const { items: [release] } = await act('stack.connect', 'list_releases')
  assert.equal(release.url, RELEASE)
  const draft = await act('drafts.write', 'create', { format: 'post', account_id: account.id, network: 'bluesky', release_id: release.id,
    text: `${release.notes} ${RELEASE}`, campaign: 'release-1' })
  assert.equal(draft.sources[0].release_id, release.id)
  assert.equal((await act('drafts.check', 'run', { item_id: draft.id })).passed, true)
  const at = Date.now() + 60_000
  assert.equal((await act('items.schedule', 'schedule', { item_id: draft.id, account_id: account.id, at: new Date(at).toISOString(), expected_revision: draft.revision })).item.state, 'scheduled')
  await app.scheduled(at)

  // Stump's ledger and the network agree on author, destination and revision, read independently.
  const { items: [entry], total } = await act('ledger.search', 'search', { campaign: 'release-1', state: 'posted' })
  assert.equal(total, 1)
  const [record] = (await control('/_test/records')).items
  assert.deepEqual([entry.network_id, entry.url, entry.text, entry.revision, entry.account_id, entry.confirmation],
    [record.uri, record.url, record.text, draft.revision, account.id, 'network'])
  assert.equal(record.author.did, network.company.did)
  assert.ok(record.text.includes(RELEASE))

  // A reader replies; the inbox finds it once on the same post, and the answer goes back into that thread.
  const reader = await control('/_test/posts', { author: 'reader.stump-test.example', text: 'Does the export keep notes on recurring events?', reply_to: record.uri })
  const recent = await act('inbox.read', 'poll', { account_id: account.id })
  assert.deepEqual([recent.entries, recent.not_read, recent.added], [[{ entry_id: entry.id, added: 1 }], [], 1])
  await act('inbox.read', 'poll', { account_id: account.id, entry_id: entry.id })
  const replies = (await act('inbox.read', 'list', { account_id: account.id })).items.filter(item => item.network_id === reader.uri)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].company_post.ledger_id, entry.id)
  const answer = await act('inbox.reply', 'reply', { account_id: account.id, inbox_item_id: replies[0].id, text: 'Yes, every occurrence keeps its notes.' })
  assert.equal(answer.state, 'posted')
  const followup = (await control('/_test/records')).items.find(row => row.reply_to === reader.uri)
  assert.equal((await act('ledger.search', 'get', { entry_id: answer.ledger_id })).network_id, followup.uri)

  // A thread that keeps posting for its members: the agent hands off only that post, and the member's own post is verified back.
  const thread = await control('/_test/posts', { author: 'host.stump-test.example', text: 'Weekly thread: what did you ship?' })
  const venue = await person('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Weekly ship thread', url: thread.url, status: 'ready' })
  const sourced = value => ({ value, source_url: 'https://rules.stump-test.example/weekly', read_at: '2026-12-01' })
  await person('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: sourced('members_only'), ai_text: sourced('allowed') } })
  const member = 'member.stump-test.example'
  await person('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle: member })
  const product = await person('stump.brand.manage', { action: 'product_create', name: 'Test calendar' })
  const handoff = await act('handoffs.prepare', 'prepare', { venue_id: venue.id, person_id: owner.id, product_id: product.id, format: 'reply',
    thread_url: thread.url, due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire', text: 'We shipped calendar export notes this week.' })
  assert.deepEqual([handoff.state, handoff.delivery.rule, handoff.delivery.target_url], ['open', 'posting', thread.url])
  const posted = await control('/_test/posts', { author: member, text: handoff.draft_text, reply_to: thread.uri })
  const verified = await act('handoffs.check_link', 'record', { handoff_id: handoff.id, url: posted.url })
  assert.deepEqual([verified.state, verified.confirmation], ['posted', 'network'])
  const handed = await act('ledger.search', 'get', { entry_id: verified.ledger_id })
  assert.deepEqual([handed.route, handed.network_id, handed.venue_id], ['handed_off', posted.uri, venue.id])

  // The network keeps a post and loses its answer, and the readback cannot see it yet: the item holds, and a retry is refused.
  const second = await act('drafts.write', 'create', { format: 'post', account_id: account.id, network: 'bluesky', text: 'Calendar export notes now include attendees.' })
  await control('/_test/faults', { create: 'lose_ack', read: 'missing' })
  assert.equal((await act('items.schedule', 'publish', { item_id: second.id })).outcome, 'uncertain')
  const held = await act('drafts.revise', 'get', { item_id: second.id })
  assert.deepEqual([held.state, held.hold.owner_id], ['uncertain', owner.id])
  const settle = { action: 'resolve', item_id: second.id, decision: 'posted' }
  assert.equal(await refused('items.schedule', { ...settle, decision: 'retry' }), 'outcome_unconfirmed')
  assert.equal(await refused('items.schedule', settle), 'not_found_at_network')
  // Once the network shows it, the original attempt settles as the one post.
  await control('/_test/faults', { read: null })
  const settled = (await act('items.schedule', 'resolve', { item_id: second.id, decision: 'posted' })).item
  const posts = (await control('/_test/records')).items.filter(row => row.text === second.text)
  assert.equal(posts.length, 1)
  assert.deepEqual([settled.state, settled.network_id], ['posted', posts[0].uri])
  assert.equal((await act('ledger.search', 'search', { state: 'posted', network: 'bluesky' })).total, 4)
  assert.equal((await control('/_test')).unserved, 0, JSON.stringify((await control('/_test/log')).items.filter(call => !call.served)))
  assert.ok((await control('/_test/log')).items.some(call => call.origin === PDS && call.path.endsWith('getRecord')))

  // Nothing ran the scheduler for three days: a post it missed holds for a person instead of going out late, and goes out once at its new time.
  const missed = await act('drafts.write', 'create', { format: 'post', account_id: account.id, network: 'bluesky', text: 'Today only: calendar questions answered live.' })
  const sentWords = async () => (await control('/_test/records')).items.filter(row => row.text === missed.text).length
  const due = Date.now() + 60_000, back = due + 3 * 86_400_000
  await act('items.schedule', 'schedule', { item_id: missed.id, account_id: account.id, at: new Date(due).toISOString() })
  await app.scheduled(back)
  const late = await act('drafts.revise', 'get', { item_id: missed.id })
  assert.deepEqual([late.state, late.hold.kind, late.hold.owner_id, await sentWords()], ['held', 'overdue', owner.id, 0])
  await act('items.schedule', 'schedule', { item_id: missed.id, account_id: account.id, at: new Date(back + 60_000).toISOString() })
  await app.scheduled(back + 60_000)
  assert.deepEqual([(await act('drafts.revise', 'get', { item_id: missed.id })).state, await sentWords()], ['posted', 1])
})

test('a Bluesky finding survives a handle change and matches only the actual inbox reply and its published tag', async t => {
  const net = testNetwork()
  let handle = 'buyer.stump-test.example'
  const app = await stump({ edge(request) {
    const url = new URL(request.url)
    if (url.origin !== 'https://api.bsky.app' || url.pathname !== '/xrpc/app.bsky.feed.searchPosts') return net.handle(request)
    const posts = [...net.records.values()].filter(row => row.author.did !== net.company.did).map(row => ({
      uri: row.uri, cid: row.cid, author: { ...row.author, handle }, record: row.value, indexedAt: row.value.createdAt,
    }))
    // A mismatched author cannot supply the identity of an otherwise valid post.
    const mismatch = { ...posts[1], author: { ...posts[1].author, did: net.company.did } }
    return Response.json({ posts: [mismatch, ...posts] })
  } })
  t.after(() => app.stop())
  await app.owner()
  const connect = async args => (await app.action('owner', 'stump.accounts.connect', args)).body.result
  const { connection_id } = await connect({ action: 'start', network: 'bluesky', owner: 'company', handle: net.company.handle })
  const { account: { id: account_id } } = await connect({ action: 'complete', connection_id, app_password: APP_PASSWORD })
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Listening agent' })).body
  async function act(tool, action, args) {
    const res = await app.mcp(token, 'stump.' + tool, { action, ...args })
    assert.equal(res.error, null, JSON.stringify(res.error))
    return res.result.structuredContent
  }
  await act('links.manage', 'set_rules', { own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const { id: item_id } = await act('drafts.write', 'create', { format: 'post', account_id, text: 'Calendar exports are available.' })
  assert.equal((await act('items.schedule', 'publish', { item_id, account_id })).outcome, 'posted')
  const { items: [source] } = await act('ledger.search', 'search', { account_id })
  const text = 'How much would buying 20 calendar seats cost?'
  const ask = async reply_to => (await net.handle(new Request('http://127.0.0.1/_test/posts', {
    method: 'POST', body: JSON.stringify({ author: handle, text, reply_to }),
  }))).json()
  const standalone = await ask(), direct = await ask(source.network_id)
  const { id: watch_id } = await act('watches.manage', 'create', { name: 'Buyers', terms: { any: ['buying'] }, sources: [{ kind: 'bluesky' }] })
  const findings = () => act('findings.work', 'list', { watch_id })
  const original = (await findings()).items.find(item => item.thread_url === source.url)
  assert.equal(original.network_id, direct.uri)
  handle = 'renamed.stump-test.example'
  assert.equal((await act('watches.manage', 'poll', { watch_id })).added, 0)
  const refreshed = await findings()
  assert.equal(refreshed.total, 2)
  assert.equal(refreshed.items.find(item => item.id === original.id).url, original.url)

  const lookup = network_id => act('inbox.read', 'list', { account_id, network_id })
  assert.equal((await lookup(original.network_id)).total, 0)
  assert.equal((await act('inbox.read', 'poll', { account_id, entry_id: source.id })).added, 1)
  assert.equal((await lookup(standalone.uri)).total, 0)
  const { items: [question] } = await lookup(original.network_id)
  assert.equal(question.company_post.ledger_id, source.id)
  await act('inbox.reply', 'reply', { account_id, inbox_item_id: question.id, text: 'See team pricing at https://fern.example/pricing' })
  const { items: [answered] } = await lookup(original.network_id)
  assert.equal(answered.may_reply, false)
  const entry = await act('ledger.search', 'get', { entry_id: answered.reply.ledger_id })
  const posted = net.records.get(entry.network_id).value
  assert.equal(posted.reply.parent.uri, direct.uri)
  assert.equal(entry.utm_content, new URL(posted.text.split(' ').at(-1)).searchParams.get('utm_content'))
  assert.equal(entry.traffic.status, 'needs_stats_key')

  // The other question comes from someone who never engaged: Bluesky keeps that reply for a person, who answers it by hand.
  const owner = await app.owner()
  const venue = await act('venues.manage', 'create', { kind: 'forum', name: 'Bluesky', url: 'https://bsky.app', status: 'ready' })
  const rule = value => ({ value, source_url: 'https://rules.stump-test.example/bluesky', read_at: '2026-12-01' })
  await act('venues.rules', 'set', { venue_id: venue.id, rules: { posting: rule('api'), ai_text: rule('allowed') } })
  await act('venues.members', 'add', { venue_id: venue.id, person_id: owner.id, handle: 'member.stump-test.example' })
  const product_id = (await act('brand.manage', 'product_create', { name: 'Calendar' })).id
  const routes = new Map((await findings()).items.map(item => [item.network_id, item.routes]))
  assert.deepEqual([routes.get(direct.uri)[0], routes.get(standalone.uri)], ['publish', ['handoff_draft', 'handoff_brief', 'dismiss']])
  const wrote = net.records.size
  const reply = await act('drafts.write', 'create', { format: 'reply', account_id, venue_id: venue.id, product_id, reply_to: { url: standalone.url }, text: 'Count the people who edit, then add one spare seat.' })
  const held = (await act('items.schedule', 'publish', { item_id: reply.id, account_id })).item
  assert.deepEqual([held.state, held.hold.code, net.records.size], ['held', 'reply_not_engaged', wrote])
  const hand = { venue_id: venue.id, person_id: owner.id, product_id, due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire' }
  const handoff = await act('handoffs.prepare', 'prepare', { ...hand, item_id: reply.id })
  assert.deepEqual([handoff.state, handoff.draft_text, handoff.delivery.step, handoff.delivery.source_url, handoff.delivery.target_url],
    ['open', reply.text, 'Post the checked reply by hand', 'https://docs.bsky.app/docs/starter-templates/bots', standalone.url])
  // Someone who did engage is still answered by the account, with no person's step.
  const own = await app.mcp(token, 'stump.handoffs.prepare', { action: 'prepare', ...hand, format: 'reply', thread_url: question.url, text: 'Pricing is on the page.' })
  assert.equal(own.error.code, 'route_publish')
  // The account's access running out does not turn them into a stranger.
  await app.db.prepare("UPDATE stump_accounts SET state='expired' WHERE id=?").bind(account_id).run()
  const waiting = await app.mcp(token, 'stump.handoffs.prepare', { action: 'prepare', ...hand, format: 'reply', thread_url: question.url, text: 'Pricing is on the page.' })
  assert.deepEqual([waiting.error.code, waiting.error.account_id], ['account_not_connected', account_id])
  await app.db.prepare("UPDATE stump_accounts SET state='connected' WHERE id=?").bind(account_id).run()
  const byHand = await (await net.handle(new Request('http://127.0.0.1/_test/posts', { method: 'POST',
    body: JSON.stringify({ author: 'member.stump-test.example', text: handoff.draft_text, reply_to: standalone.uri }) }))).json()
  const proof = await act('handoffs.check_link', 'record', { handoff_id: handoff.id, url: byHand.url })
  assert.deepEqual([proof.state, proof.confirmation], ['posted', 'network'])
  const again = await app.mcp(token, 'stump.items.schedule', { action: 'publish', item_id: reply.id, account_id })
  assert.deepEqual([again.error.code, net.records.size], ['delivery_reserved', wrote + 1])
})
