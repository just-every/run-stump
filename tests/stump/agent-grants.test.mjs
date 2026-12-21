import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { paired } from './paired.mjs'
import { autonomousPolicy, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

const ideas = 'stump.ideas.manage', drafts = 'stump.drafts.revise'
const list = { action: 'list' }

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

test('expiry, retirement, consent withdrawal and Business Stop close held ideas without executing', async t => {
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
  const retiredHold = (await afterRetirement()).body.approval
  assert.deepEqual([retiredHold.state, retiredHold.code], ['refused', 'approval_authority_lost'])
  await wait(Math.max(0, exp * 1000 - Date.now() + 100))
  assert.equal((await app.mcp(ending)).status, 401)
  assert.equal((await app.mcp(ending, ideas, list)).status, 401)
  const timedOut = await afterExpiry()
  assert.deepEqual([timedOut.status, timedOut.body.code], [409, 'approval_expired'])

  const live = await token(scope)
  const afterWithdrawal = await hold(app, live, 'Withdrawn')
  await adopt(ask, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await app.mcp(live)).status, 401)
  const expired = await afterWithdrawal()
  assert.deepEqual([expired.body.approval.state, expired.body.approval.code], ['refused', 'approval_authority_lost'])

  const fresh = await token(scope, { consent: 'new-consent' })
  const afterStop = await hold(app, fresh, 'Stopped')
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await app.mcp(fresh)).status, 401)
  assert.equal((await app.mcp(await token(scope, { consent: 'another-consent' }), ideas, list)).status, 401)
  const stopped = (await afterStop()).body.approval
  assert.deepEqual([stopped.state, stopped.code], ['refused', 'sponsor_unavailable'])
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 3 }))).status, 404)
  assert.deepEqual(await titles(app), [])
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

test('campaign continuations recheck Business authority, keep measurements live and survive a read-only recovery drill', async t => {
  const net = testNetwork(), origin = 'https://stats.example.test', from = '2026-12-01', to = '2026-12-08'
  let goal = 0, reads = 0
  const { app, context, token, adopt, sync, settings } = await paired(t, request => {
    const url = new URL(request.url)
    if (url.origin !== origin) return net.handle(request)
    reads++
    assert.equal(url.pathname, '/api/v1/stats')
    const filters = url.searchParams.getAll('filter')
    assert.match(filters[0], /^utm_content:is:[a-z]{16}$/)
    if (filters.length === 2) {
      assert.equal(filters[1], 'goal:is:signup')
      if (goal === null) return new Response(null, { status: 503 })
    }
    return Response.json({ site_id: 'calendar', from, to, time_zone: 'UTC', imported: false, filters,
      results: { visits: filters.length === 2 ? goal : 2 } })
  })
  const policy = autonomousPolicy()
  await adopt(policy)
  const person = async (name, args) => {
    const response = await app.action('owner', name, args)
    assert.equal(response.status, 200, response.body.code)
    return response.body.result
  }
  const connect = args => person('stump.accounts.connect', args)
  const { connection_id } = await connect({ action: 'start', network: 'bluesky', owner: 'company', handle: net.company.handle })
  const { account: { id: account_id } } = await connect({ action: 'complete', connection_id, app_password: APP_PASSWORD })
  await person('stump.links.manage', { action: 'set_rules', own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const campaign = 'calendar', tags = []
  for (const title of ['Dates', 'Notes', 'Export']) {
    let item = await person('stump.drafts.write', { action: 'create', format: 'post', campaign, account_id, text: title + ' https://fern.example/' + title })
    tags.push(item.utm_content)
    if (title === 'Notes') {
      const destination = 'https://fern.example/notes?utm_source=bluesky&utm_medium=social&utm_content=' + item.utm_content
      const { short_url, code } = await person('stump.links.manage', { action: 'shorten', destination })
      item = await person('stump.drafts.revise', { action: 'save', item_id: item.id, expected_revision: item.revision, text: title + ' ' + short_url })
      await person('stump.links.manage', { action: 'change_destination', short_code: code, destination: destination.replace('/notes?', '/updated?') })
    }
    const sent = await person('stump.items.schedule', { action: 'publish', item_id: item.id, account_id, expected_revision: item.revision })
    assert.equal(sent.outcome, 'posted')
  }
  await person('stump.stack.connect', { action: 'connect', seed: 'vane', origin, site_id: 'calendar',
    secret: crypto.randomUUID(), stats_key: crypto.randomUUID(), signup_goal: 'signup' })
  const tool = 'stump.results.read', query = { action: 'campaign', account_id, campaign, vane_from: from, vane_to: to, limit: 1 }
  const bearer = await token('stump:results')
  assert.deepEqual(await names(app, bearer), [tool])
  const page = async (args, reader = bearer) => {
    const answer = await app.mcp(reader, tool, args)
    assert.equal(answer.error, null, answer.error?.code)
    return answer.result.structuredContent
  }
  const next = result => ({ ...query, offset: result.next_offset, continuation: result.next_continuation })
  const first = await page(query)
  assert.match(first.next_continuation, /^[a-f0-9]{64}$/)
  assert.equal(first.totals.signup_goal_visits, 0)
  goal = null
  const second = await page(next(first))
  assert.deepEqual([second.measurement.status, second.coverage.signup_goal_tags, second.totals.visits, second.totals.signup_goal_visits],
    ['partial', 0, 2, null])
  goal = 1
  const last = await page(next(second))
  assert.deepEqual([last.next_offset, last.next_continuation, last.totals.signup_goal_visits], [null, null, 1])
  const pages = [first, second, last]
  assert.deepEqual(pages.map(p => p.items[0].utm_content), tags.sort())
  assert.ok(pages.every(p => p.selection_id === first.selection_id))
  const repeated = await page(query)
  assert.deepEqual([repeated.selection_id, repeated.totals.signup_goal_visits], [first.selection_id, 1])
  assert.equal(reads, 8)

  const replacement = await token('stump:results', { consent: 'replacement' })
  assert.equal((await app.mcp(replacement, tool, next(first))).error.code, 'invalid_arguments')
  assert.equal((await app.mcp(await token('stump:ideas'), tool, next(first))).status, 403)
  await adopt(policy, { paused: true })
  assert.equal((await app.mcp(bearer, tool, next(first))).error.code, 'agents_paused')
  await adopt(policy, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await app.mcp(bearer, tool, next(first))).status, 401)
  assert.equal(reads, 8)
  const fresh = await page(query, replacement)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  assert.equal((await app.mcp(replacement, tool, next(fresh))).status, 401)
  assert.equal(reads, 10)

  await person('stump.calendar.pause', { action: 'pause', scope: 'all' })
  const paused = async () => assert.deepEqual((await person('stump.calendar.pause', { action: 'state' })).paused.map(row => row.scope), ['all'])
  const retained = async () => Promise.all(['stump_items', 'stump_ledger', 'stump_ledger_versions', 'stump_short_link_versions']
    .map(async table => (await app.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results))
  const snapshot = await retained()
  assert.equal(snapshot[3].length, 2)
  const before = await person(tool, query)
  const legacy = await person(tool, { ...query, offset: 1 })
  if (process.env.STUMP_V38) {
    await app.restart(process.env.STUMP_V38)
    await paused()
    const old = await person(tool, query)
    assert.equal(Object.hasOwn(old, 'selection_id'), false)
    assert.deepEqual(old.items, before.items)
    assert.deepEqual((await person(tool, { ...query, offset: old.next_offset })).items, legacy.items)
    assert.equal((await app.action('owner', tool, next(before))).body.code, 'invalid_arguments')
    assert.deepEqual(await retained(), snapshot)
  }
  await app.restart()
  await paused()
  assert.deepEqual(await retained(), snapshot)
  assert.equal((await app.mcp(replacement, tool, next(fresh))).status, 401)
  const returned = await person(tool, query)
  assert.equal(returned.selection_id, before.selection_id)
  assert.deepEqual((await person(tool, next(returned))).items, legacy.items)
  assert.equal(net.records.size, 3)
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
  assert.deepEqual(definition.inputSchema.properties.view.enum, ['full', 'compact'])
  assert.ok(definition.inputSchema.properties.action.enum.includes('get'))
  assert.match(definition.description, /compact/)
  const scan = { ...first, view: 'compact' }
  const detail = { action: 'get', watch_id, finding_id: page.items[0].id }
  const selected = [scan, detail]
  assert.equal((await app.mcp(reader, tool, scan)).result.structuredContent.view, 'compact')
  assert.deepEqual((await app.mcp(reader, tool, detail)).result.structuredContent.item, page.items[0])
  assert.equal(page.next_offset, 1)
  const next = { ...first, offset: page.next_offset }
  await app.restart()
  assert.equal((await app.mcp(reader, tool, next)).result.structuredContent.items[0].id, 'second')
  assert.equal((await app.mcp(await token('stump:watches'), tool, next)).status, 403)
  await adopt(policy, { paused: true })
  assert.deepEqual(await names(app, reader), [])
  assert.equal((await app.mcp(reader, tool, next)).error.code, 'agents_paused')
  for (const args of selected) assert.equal((await app.mcp(reader, tool, args)).error.code, 'agents_paused')
  await adopt(policy, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await app.mcp(reader, tool, next)).status, 401)
  for (const args of selected) assert.equal((await app.mcp(reader, tool, args)).status, 401)
  const fresh = await token('stump:findings', { consent: 'fresh-reader' })
  assert.equal((await app.mcp(fresh, tool, first)).result.structuredContent.total, 2)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await app.mcp(fresh, tool, next)).status, 401)
  for (const args of selected) assert.equal((await app.mcp(fresh, tool, args)).status, 401)
  assert.equal((await app.mcp(await token('stump:findings', { consent: 'another-reader' }), tool, next)).status, 401)
  const person = args => app.action('owner', tool, args)
  assert.equal((await app.action('owner', 'stump.calendar.pause', { action: 'pause', scope: 'all' })).status, 200)
  const snapshot = async () => (await app.db.prepare('SELECT * FROM stump_findings ORDER BY id').all()).results
  const retained = await snapshot()
  if (process.env.STUMP_V40) {
    await app.restart(process.env.STUMP_V40)
    assert.equal((await person(scan)).body.code, 'invalid_arguments')
    assert.equal((await person(detail)).body.code, 'unknown_action')
    assert.deepEqual((await person(first)).body.result, page)
    assert.deepEqual(await snapshot(), retained)
    assert.deepEqual((await app.action('owner', 'stump.calendar.pause', { action: 'state' })).body.result.paused.map(row => row.scope), ['all'])
    await app.restart()
    assert.equal((await person(scan)).body.result.view, 'compact')
    assert.deepEqual((await person(detail)).body.result.item, page.items[0])
  }
  if (process.env.STUMP_V39) {
    await app.restart(process.env.STUMP_V39)
    assert.equal((await person(next)).body.code, 'invalid_arguments')
    assert.equal(Object.hasOwn((await person(first)).body.result, 'next_offset'), false)
    assert.deepEqual(await snapshot(), retained)
    await app.restart()
  }
  assert.deepEqual((await app.action('owner', 'stump.calendar.pause', { action: 'state' })).body.result.paused.map(row => row.scope), ['all'])
  assert.equal((await app.mcp(fresh, tool, next)).status, 401)
  for (const args of selected) assert.equal((await app.mcp(fresh, tool, args)).status, 401)
  assert.deepEqual(await snapshot(), retained)
  assert.equal((await person(first)).body.result.next_offset, 1)
  assert.equal((await person(next)).body.result.items[0].id, 'second')
})

test('a local credential retained from before 0767 cannot discover or call engagement', async t => {
  const app = await stump({ restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const issue = async () => (await app.json('owner', '/app/api/agent-credentials', { name: 'Manager' })).body
  const local = await issue()
  await app.db.prepare('UPDATE stump_agent_credentials SET engagement=0 WHERE client_id=?').bind(local.client_id).run()
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomousPolicy() }, 'PUT')).status, 200)
  await app.restart()
  const engagement = 'stump.engagement.read'
  assert.ok((await names(app, local.token)).includes(ideas))
  assert.ok(!(await names(app, local.token)).includes(engagement))
  const denied = await app.mcp(local.token, engagement, { action: 'history', entry_id: 'post', account_id: 'account' })
  assert.deepEqual([denied.status, denied.rpcError.data.code], [403, 'insufficient_scope'])
  assert.ok((await names(app, (await issue()).token)).includes(engagement))
})

test('an approved native mutation retains one receipt and one history entry across retry and block', async t => {
  const { app, token, adopt } = await paired(t)
  await adopt(ask)
  const args = { action: 'create', title: 'One approved idea', idempotency_key: crypto.randomUUID() }
  const call = async () => app.mcp(await token('stump:ideas'), ideas, args)
  const held = await call()
  const path = '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
  const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  const approved = (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  assert.equal(approved.state, 'executed')
  const stored = await app.db.prepare('SELECT saved,result FROM agent_door_approvals WHERE id=?').bind(approved.id).first()
  assert.equal(JSON.parse(stored.saved).nativeCommitted, 1)
  assert.equal(JSON.parse(stored.saved).businessAuthority, undefined)
  await app.restart()
  const response = (await call()).result
  const receipt = response._meta['com.runeditrun/receipt']
  assert.equal(receipt.id, JSON.parse(stored.result).receipt.id)
  assert.equal(receipt.decision_id, approved.decision_id)
  assert.equal(receipt.approval_id, approved.id)
  assert.deepEqual((await call()).result._meta['com.runeditrun/receipt'], receipt)
  await adopt({ ...ask, rules: [{ id: 'block', class: '*', do: 'blocked' }] }, { revision: 2 })
  const blocked = await call()
  assert.equal(blocked.error.code, 'policy_blocked')
  assert.equal(blocked.result._meta['com.runeditrun/receipt'], undefined)
  assert.equal(blocked.result.structuredContent, undefined)
  assert.deepEqual(blocked.result._meta['com.runeditrun/decision'].classes[0].facts, {})
  assert.deepEqual(await titles(app), [args.title])
  assert.equal(await app.db.prepare('SELECT COUNT(*) AS n FROM stump_idea_history').first('n'), 1)
})
