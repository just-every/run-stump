import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, autonomousPolicy, policyEnvelope, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

const ideas = 'stump.ideas.manage', drafts = 'stump.drafts.revise'
const list = { action: 'list' }

async function paired(t, edge = null, clock = null) {
  const trust = testTrust(), keys = await claimKeys(), installationId = crypto.randomUUID()
  const app = await stump({ edge, clock, restartable: true, signedOwner: { keys, installationId },
    bindings: { OWNER_EMAIL: trust.email, RER_BUSINESS_TRUST: JSON.stringify(trust) } })
  t.after(() => app.stop())
  await app.owner()
  const settings = testDocument({ owner_id: 'business-owner' })
  const sync = async document => app.json('business', '/api/rer/business-settings', { settings: await signSettings(document) })
  assert.equal((await sync(settings)).status, 200)
  const context = { origin: app.origin, signer: { ...keys, issuer: app.origin, installationId },
    person: { sub: settings.owner_id, email: trust.email }, agentId: 'planning-agent',
    consent: 'planning-consent', business: settings.business, surface }
  let seq = 0
  async function adopt(document, options = {}) {
    const { policy } = await policyEnvelope(context, document, { revision: 1, seq: ++seq, ...options })
    assert.equal((await app.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  const token = (scope, claims) => accessToken(context, { scope, ...claims })
  return { app, context, token, adopt, sync, settings }
}

async function names(app, bearer) {
  const { status, result } = await app.mcp(bearer)
  assert.equal(status, 200)
  assert.deepEqual([result.cacheScope, result.ttlMs], ['private', 0])
  return result.tools.map(tool => tool.name).sort()
}

test('MCP discovery and calls follow each Business bearer, including narrower and withdrawn consent across restart', async t => {
  const { app, context, token, adopt } = await paired(t)
  const policy = autonomousPolicy()
  await adopt(policy)
  const both = await token('stump:ideas stump:drafts')
  const planner = await token('stump:ideas'), writer = await token('stump:drafts')
  const draftTools = surface.tools.filter(tool => tool.scope === 'stump:drafts').map(tool => tool.name).sort()
  assert.deepEqual(await names(app, both), [...draftTools, ideas])
  for (const [bearer, expected, allowed, denied, scope] of [
    [planner, [ideas], ideas, drafts, 'stump:drafts'],
    [writer, draftTools, drafts, ideas, 'stump:ideas'],
  ]) {
    assert.deepEqual(await names(app, bearer), expected)
    assert.ok((await app.mcp(bearer, allowed, list)).result.structuredContent.items)
    const { status, rpcError } = await app.mcp(bearer, denied, list)
    assert.deepEqual([status, rpcError.data.code, rpcError.data.scope], [403, 'insufficient_scope', scope])
  }
  assert.deepEqual(await names(app, await token('')), [])

  // Keep the same bearer. Unanswered policy classes hide even in-scope tools.
  await adopt({ ...policy, rules: [{ id: 'read', class: 'standard', do: 'autonomous' }] }, { revision: 2 })
  assert.deepEqual(await names(app, both), ['stump.drafts.check', 'stump.drafts.preview', ideas])
  assert.equal((await app.mcp(both, drafts, list)).error.code, 'policy_unset')
  await adopt(policy, { revision: 3, paused: true })
  assert.deepEqual(await names(app, planner), [])
  assert.equal((await app.mcp(planner, ideas, list)).error.code, 'agents_paused')
  await adopt(policy, { revision: 3, revoked: { agents: [], consents: [context.consent] } })
  await app.restart()
  for (const [bearer, tool] of [[both, ideas], [planner, ideas], [writer, drafts]]) {
    assert.equal((await app.mcp(bearer)).status, 401)
    assert.equal((await app.mcp(bearer, tool, list)).status, 401)
  }
  assert.equal((await app.mcp(writer, ideas, list)).status, 403)
  const fresh = await token('stump:ideas', { consent: 'fresh-consent' })
  assert.deepEqual(await names(app, fresh), [ideas])
  assert.ok((await app.mcp(fresh, ideas, list)).result.structuredContent.items)
})

const ask = { ...autonomousPolicy(), rules: [{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }

async function hold(app, bearer, title) {
  const { result, error } = await app.mcp(bearer, ideas, { action: 'create', title, person_confirmed: true })
  const approval = result?.structuredContent?.approval ?? result?._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, error?.code)
  const path = '/agents/api/approvals/' + approval.id
  const { state, revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  assert.equal(state, 'pending')
  const choice = { revision, summary_sha256 }
  const attempt = await app.request('agent', path + '/approve', { method: 'POST', headers: { authorization: 'Bearer ' + bearer }, body: JSON.stringify(choice) })
  assert.equal(attempt.status, 403)
  assert.equal((await attempt.json()).code, 'person_session_required')
  return () => app.json('owner', path + '/approve', choice)
}

const titles = async app => (await app.action('owner', ideas, list)).body.result.items.map(item => item.title).sort()

test('a held idea can outlive its Business token, but consent withdrawal and Business Stop prevent execution', async t => {
  const { app, context, token, adopt, sync, settings } = await paired(t)
  await adopt(ask)
  const scope = 'stump:ideas'
  // Present a 900-second bearer near the end of its life, using the real Worker clock.
  const exp = Math.floor(Date.now() / 1000) + 6
  const ending = await token(scope, { iat: exp - 900, exp })
  const afterExpiry = await hold(app, ending, 'After expiry')
  const iat = Math.floor(Date.now() / 1000), jti = crypto.randomUUID()
  const retired = await token('stump:ideas stump:drafts', { jti, iat, exp: iat + 900 })
  const afterRetirement = await hold(app, retired, 'After retirement')
  const { privateKey, kid, installationId } = context.signer
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: app.origin, aud: app.origin, installation_id: installationId, business: context.business,
    token_id: jti, token_exp: iat + 900, iat, exp: iat + 300,
  })
  assert.equal((await app.json('business', '/api/rer/agent-access/revoke', { revocation })).status, 200)
  assert.equal((await app.mcp(retired)).status, 401)
  assert.equal((await app.mcp(retired, ideas, list)).status, 401)
  const narrower = await token('stump:drafts')
  assert.ok(!(await names(app, narrower)).includes(ideas))
  assert.equal((await app.mcp(narrower, ideas, list)).status, 403)
  assert.deepEqual(await titles(app), [])
  assert.equal((await afterRetirement()).body.approval.state, 'executed')
  await wait(Math.max(0, exp * 1000 - Date.now() + 100))
  assert.equal((await app.mcp(ending)).status, 401)
  assert.equal((await app.mcp(ending, ideas, list)).status, 401)
  assert.equal((await afterExpiry()).body.approval.state, 'executed')

  const live = await token(scope)
  const afterWithdrawal = await hold(app, live, 'Withdrawn')
  await adopt(ask, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await app.mcp(live)).status, 401)
  const expired = await afterWithdrawal()
  assert.deepEqual([expired.status, expired.body.code], [409, 'approval_expired'])

  const fresh = await token(scope, { consent: 'new-consent' })
  const afterStop = await hold(app, fresh, 'Stopped')
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await app.mcp(fresh)).status, 401)
  assert.equal((await app.mcp(await token(scope, { consent: 'another-consent' }), ideas, list)).status, 401)
  const stopped = (await afterStop()).body.approval
  assert.deepEqual([stopped.state, stopped.code], ['refused', 'sponsor_unavailable'])
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 3 }))).status, 404)
  assert.deepEqual(await titles(app), ['After expiry', 'After retirement'])
})

test('local revocation ends a held call and a fresh credential needs its own decision', async t => {
  const app = await stump({ restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const issue = async () => (await app.json('owner', '/app/api/agent-credentials', { name: 'Planner' })).body
  const local = await issue()
  assert.deepEqual(await names(app, local.token), [])
  assert.equal((await app.json('owner', '/agents/api/policy', { document: ask }, 'PUT')).status, 200)
  assert.ok((await names(app, local.token)).includes(ideas))
  const approve = await hold(app, local.token, 'Original')
  assert.equal((await app.json('owner', '/app/api/agent-credentials/' + local.client_id + '/revoke', {})).body.revoked, true)
  await app.restart()
  assert.equal((await app.mcp(local.token)).status, 401)
  assert.equal((await app.mcp(local.token, ideas, list)).status, 401)
  const refused = (await approve()).body.approval
  assert.deepEqual([refused.state, refused.code], ['refused', 'sponsor_unavailable'])
  const next = await issue()
  const decide = await hold(app, next.token, 'Replacement')
  assert.deepEqual(await titles(app), [])
  assert.equal((await decide()).body.approval.state, 'executed')
  assert.deepEqual(await titles(app), ['Replacement'])
})

test('watch deliveries keep their originating consent through agent Pause, withdrawal and Business Stop', async t => {
  const secret = crypto.randomUUID()
  const feed = watchEdge({ webhookSecret: secret })
  const { app, context, token, adopt, sync, settings } = await paired(t, feed.edge)
  const policy = autonomousPolicy()
  await adopt(policy)
  const tool = 'stump.watches.manage'
  const person = async args => {
    const response = await app.action('owner', tool, args)
    assert.equal(response.status, 200)
    return response.body.result
  }
  const { id: watch_id } = await person({ action: 'create', name: 'Consent', terms: { all: ['pulsar'] },
    sources: [{ kind: 'hn' }], alerts: { immediate_min_relevance: 0, webhook: { url: 'https://receiver.example.test/hook', secret } } })
  let id = 900
  const burst = async consent => {
    for (let i = 0; i < 11; i++) feed.addHn({ id: ++id, title: 'Pulsar news', author: 'writer' + id })
    const response = await app.mcp(await token('stump:watches', { consent }), tool, { action: 'poll', watch_id })
    assert.equal(response.error, null)
    const poll = response.result.structuredContent
    assert.deepEqual([poll.alerts_queued, poll.alerts_sent], [11, 10])
  }
  await burst(context.consent)
  await adopt(policy, { paused: true })
  await app.scheduled(Date.now())
  assert.equal(feed.state.webhooks.length, 10)
  await adopt(policy)
  await burst(context.consent)
  const revoked = { agents: [], consents: [context.consent] }
  await adopt(policy, { revoked })
  await app.restart()
  await app.scheduled(Date.now())
  assert.equal(feed.state.webhooks.length, 20)
  await burst('replacement-consent')
  const blocked = { ...policy, rules: [{ id: 'read', class: 'standard', do: 'autonomous' }] }
  await adopt(blocked, { revision: 2, revoked })
  await app.scheduled(Date.now())
  assert.equal(feed.state.webhooks.length, 30)
  await adopt(policy, { revision: 3, revoked })
  await burst('replacement-consent')
  // Changing the agent's sponsor cannot transfer a pending alert.
  const sponsor = await app.db.prepare('SELECT sponsor FROM agent_door_agents WHERE id=?').bind(context.agentId).first('sponsor')
  await app.db.prepare("UPDATE agent_door_agents SET sponsor='other' WHERE id=?").bind(context.agentId).run()
  await app.scheduled(Date.now())
  assert.equal(feed.state.webhooks.length, 40)
  await app.db.prepare('UPDATE agent_door_agents SET sponsor=? WHERE id=?').bind(sponsor, context.agentId).run()
  await burst('replacement-consent')
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.scheduled(Date.now())
  assert.equal(feed.state.webhooks.length, 50)
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM stump_watch_deliveries WHERE state='rejected' AND attempts=0").first('n'), 5)
})

test('a saved Business destination follows signed sequence, expiry, consent and Stop', async t => {
  let now
  const secret = crypto.randomUUID(), url = 'https://receiver.example.test/hook'
  const feed = watchEdge({ webhookSecret: secret })
  const { app, context, token, adopt, sync, settings } = await paired(t, feed.edge, () => now)
  const policy = autonomousPolicy(), tool = 'stump.watches.manage'
  const exp = Math.floor(Date.now() / 1000) + 60
  await adopt(policy, { exp })
  const bearer = await token('stump:watches')
  const created = await app.mcp(bearer, tool, { action: 'create', name: 'Polaris', terms: { all: ['polaris'] },
    sources: [{ kind: 'hn' }], alerts: { immediate_min_relevance: 0, webhook: { url, secret } } })
  assert.equal(created.error?.code, undefined)
  const watch_id = created.result.structuredContent.id
  const status = async (authority, block = null) => {
    const response = await app.action('owner', tool, { action: 'get', watch_id })
    assert.equal(response.status, 200)
    const channel = response.body.result.alerts.webhook
    assert.deepEqual([channel.authority, channel.requires_confirmation, channel.blocked_by], [authority, authority !== 'current', block])
  }
  const renew = { action: 'update', watch_id, alerts: { webhook: { url } } }
  await status('current')
  now = exp * 1000
  await status('stale')
  assert.equal((await app.mcp(bearer, tool, renew)).error?.code, 'policy_unavailable')
  feed.addHn({ id: 4000, author: 'writer', title: 'Polaris news' })
  const poll = (await app.action('owner', tool, { action: 'poll', watch_id })).body.result
  assert.deepEqual([poll.added, poll.alerts_queued, poll.alerts_sent], [1, 0, 0])
  await adopt(policy, { paused: true })
  await status('stale', 'agent_pause')
  await adopt(policy)
  await status('stale') // A newer signed sequence still needs the address.
  assert.equal((await app.mcp(bearer, tool, renew)).result.structuredContent.alerts.webhook.authority, 'current')
  const revoked = { agents: [], consents: [context.consent] }
  await adopt(policy, { revoked })
  assert.equal((await app.mcp(bearer, tool, renew)).status, 401)
  await status('stale')
  const replacement = await token('stump:watches', { consent: 'replacement' })
  const read = await app.mcp(replacement, tool, { action: 'get', watch_id })
  assert.equal(read.result.structuredContent.alerts.webhook.requires_confirmation, true)
  assert.equal((await app.mcp(replacement, tool, renew)).result.structuredContent.alerts.webhook.authority, 'current')
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await status('stale', 'business_stop')
  assert.equal((await app.action('owner', tool, renew)).status, 403)
  assert.equal((await app.mcp(replacement, tool, renew)).status, 401)
  await status('stale', 'business_stop')
  assert.equal(feed.state.webhooks.length, 0)
})

test('a finding page carries no authority through Pause, withdrawal or Business Stop', async t => {
  const { app, context, token, adopt, sync, settings } = await paired(t)
  const policy = autonomousPolicy(), tool = 'stump.findings.work'
  await adopt(policy)
  const created = await app.action('owner', 'stump.watches.manage', { action: 'create', name: 'Watch pages' })
  const watch_id = created.body.result.id
  await app.db.prepare(`INSERT INTO stump_findings(id,watch_id,source,url,url_key,relevance,created_at)
    VALUES('first',?,'hn','https://news.ycombinator.com/item?id=1','hn:1',20,1),
          ('second',?,'hn','https://news.ycombinator.com/item?id=2','hn:2',10,1)`).bind(watch_id, watch_id).run()
  const reader = await token('stump:findings')
  const first = { action: 'list', watch_id, limit: 1 }
  const page = (await app.mcp(reader, tool, first)).result.structuredContent
  assert.deepEqual(page.items.map(item => item.id), ['first'])
  const definition = (await app.mcp(reader)).result.tools.find(entry => entry.name === tool)
  assert.equal(definition.inputSchema.properties.offset.type, 'integer')
  assert.match(definition.description, /next_offset/)
  assert.equal(page.next_offset, 1)
  const next = { ...first, offset: page.next_offset }
  assert.equal((await app.mcp(reader, tool, next)).result.structuredContent.items[0].id, 'second')
  assert.equal((await app.mcp(await token('stump:watches'), tool, next)).status, 403)
  await adopt(policy, { paused: true })
  assert.deepEqual(await names(app, reader), [])
  assert.equal((await app.mcp(reader, tool, next)).error.code, 'agents_paused')
  await adopt(policy, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await app.mcp(reader, tool, next)).status, 401)
  const fresh = await token('stump:findings', { consent: 'fresh-reader' })
  assert.equal((await app.mcp(fresh, tool, first)).result.structuredContent.total, 2)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await app.mcp(fresh, tool, next)).status, 401)
  assert.equal((await app.mcp(await token('stump:findings', { consent: 'another-reader' }), tool, next)).status, 401)
})
