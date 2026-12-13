import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicationEdge, RELEASE, replyText } from './growth-edge.mjs'
import { stump } from './instance.mjs'

const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1',
  rules: [{ id: 'authorized', class: '*', do: 'autonomous' }], spend: { none: true } }

test('an agent takes a changelog release through verified Bluesky publication and follows up in the same thread', async t => {
  const network = await publicationEdge()
  const app = await stump({ edge: network.edge, bindings: network.bindings })
  t.after(() => app.stop())
  const owner = await app.owner()
  const account = await network.account(app, owner)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const grant = await app.json('owner', '/app/api/agent-credentials', { name: 'Meadowline publishing' })
  assert.equal(grant.status, 201)
  async function act(tool, action, args = {}) {
    const response = await app.mcp(grant.body.token, 'stump.' + tool, { action, ...args })
    assert.ok(response.result && !response.result.isError, JSON.stringify(response.error))
    return response.result.structuredContent
  }
  const connected = await app.action('owner', 'stump.stack.connect', { action: 'connect_feed', feed_url: network.feedUrl })
  assert.equal(connected.status, 200, JSON.stringify(connected.body))
  const { items: [release] } = await act('stack.connect', 'list_releases')
  assert.equal(release.url, RELEASE)
  const draft = await act('drafts.write', 'create', { format: 'post', account_id: account, network: 'bluesky', release_id: release.id,
    text: release.notes, campaign: 'workshop-patterns' })
  assert.equal(draft.sources[0].release_id, release.id)
  await act('drafts.check', 'run', { item_id: draft.id })
  const pause = paused => app.json('owner', '/agents/api/pause', { paused })
  assert.equal((await pause(true)).status, 200)
  const blocked = await app.mcp(grant.body.token, 'stump.items.schedule', { action: 'publish', item_id: draft.id })
  assert.ok(blocked.result.isError)
  assert.equal(network.writes.length, 0)
  assert.equal((await pause(false)).status, 200)
  const published = await act('items.schedule', 'publish', { item_id: draft.id })
  assert.equal(published.outcome, 'posted')
  assert.equal(network.writes.length, 1)
  const [uri] = network.writes
  assert.ok(network.reads.includes(uri))
  const original = await act('ledger.search', 'search', { campaign: 'workshop-patterns', state: 'posted' })
  assert.equal(original.total, 1)
  assert.equal(original.items[0].network_id, uri)
  assert.equal(original.items[0].text, network.records.get(uri).value.text)
  assert.ok(original.items[0].text.includes(RELEASE))

  const incoming = network.receiveReply(uri)
  await act('inbox.read', 'poll', { account_id: account, entry_id: original.items[0].id })
  await act('inbox.read', 'poll', { account_id: account, entry_id: original.items[0].id })
  const { items } = await act('inbox.read', 'list', { account_id: account })
  const replies = items.filter(item => item.network_id === incoming)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].text, replyText)
  assert.equal(replies[0].company_post.network_id, uri)
  assert.equal(replies[0].company_post.ledger_id, original.items[0].id)
  const answer = await act('inbox.reply', 'reply', { account_id: account, inbox_item_id: replies[0].id, text: 'Yes. Choose a two-week repeat and select Saturday.' })
  assert.equal(answer.state, 'posted')
  assert.equal(network.writes.length, 2)
  const followup = await act('ledger.search', 'get', { entry_id: answer.ledger_id })
  assert.equal(followup.network_id, network.writes[1])
  assert.equal(network.records.get(followup.network_id).value.reply.parent.uri, incoming)
  assert.equal(followup.confirmation, 'network')
  assert.equal(network.unhandled(), 0)
})
