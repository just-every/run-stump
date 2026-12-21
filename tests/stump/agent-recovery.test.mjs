import assert from 'node:assert/strict'
import { test } from 'node:test'
import surface from '../../agent-surface.json' with { type: 'json' }
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { resolveArgs } from '../../src/modules/agent-door/conformance/protocol.mjs'
import prepare from '../agent/fixtures.mjs'
import network from '../agent/network.mjs'
import { stump } from './instance.mjs'

test('the declared Bluesky journeys verify lost answers and cancel only the unsent remainder', async t => {
  const fixtures = new Map()
  let attempts = 0
  const app = await stump({ edge(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith('createRecord')) attempts++
    return network.fetch(request, { fixture: fixtures.get(url.origin) })
  } })
  t.after(() => app.stop())
  await app.owner()
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Recovery agent' })).body
  const request = (url, init) => {
    const { origin, pathname } = new URL(url)
    assert.equal(origin, app.origin)
    const { cookie, ...headers } = init.headers
    return app.request('owner', pathname, { ...init, headers })
  }
  const policy = async document => assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  for (const phase of ['autonomous', 'held', 'blocked:live']) {
    const { values } = await prepare({ phase, origin: app.origin, request, fixtures })
    const document = phase === 'held' ? heldPolicy() : autonomousPolicy()
    if (phase === 'blocked:live') document.rules.push({ id: 'block-live', class: 'live', do: 'blocked' })
    await policy(document)
    const outputs = new Map()
    for (const id of ['verify-bsky-attempt', 'verify-bsky-thread', 'cancel-bsky-remainder']) {
      const step = surface.journey.find(entry => entry.id === id)
      const args = { ...resolveArgs(step.args, outputs, { fixtures: values }), idempotency_key: crypto.randomUUID() }
      const call = () => app.mcp(token, step.tool, args)
      const { result, error } = await call()
      const classes = result._meta['com.runeditrun/decision'].classes
      if (result.isError || result.resultType === 'input_required') {
        assert.deepEqual(classes.map(({ class: name, facts }) => ({ class: name, facts })), step.expect.map(item => ({ class: item.class, facts: {} })))
        assert.equal(result._meta['com.runeditrun/receipt'], undefined)
        const { rows } = (await app.json('owner', '/agents/api/audit')).body
        assert.deepEqual(rows.find(row => row.id === result._meta['com.runeditrun/decision'].id).classes, step.expect)
      } else assert.deepEqual(classes.map(({ class: name, facts }) => ({ class: name, facts })), step.expect)
      if (phase === 'blocked:live' && id === 'cancel-bsky-remainder') {
        assert.equal(error.code, 'policy_blocked')
        assert.equal((await app.action('owner', step.tool, { action: 'get', item_id: args.item_id })).body.result.state, 'partly_posted')
        await policy(autonomousPolicy())
      } else if (phase === 'held' && id === 'cancel-bsky-remainder') {
        const path = '/agents/api/approvals/' + result._meta['com.runeditrun/approval'].id
        const { revision, summary_sha256, summary } = (await app.json('owner', path)).body.approval
        const { item } = outputs.get('verify-bsky-thread')
        assert.deepEqual(summary.items, item.parts.slice(1))
        assert.equal((await app.action('owner', step.tool, { action: 'get', item_id: item.id })).body.result.state, 'partly_posted')
        assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state, 'executed')
      } else assert.equal(error, null)
      const completed = await call()
      assert.equal(completed.error, null)
      outputs.set(id, completed.result.structuredContent)
    }
    assert.equal(outputs.get('verify-bsky-attempt').item.state, 'posted')
    const { item } = outputs.get('verify-bsky-thread')
    assert.deepEqual([item.state, item.posted_parts.length], ['partly_posted', 1])
    const cancelled = outputs.get('cancel-bsky-remainder')
    assert.equal(cancelled.state, 'cancelled')
    assert.deepEqual(cancelled.posted_parts, item.posted_parts)
  }
  assert.equal(attempts, 6)
})
