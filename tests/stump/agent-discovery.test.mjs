import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, autonomousPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'

const ideas = 'stump.ideas.manage', write = 'stump.drafts.write', revise = 'stump.drafts.revise'
const inbox = 'stump.inbox.read', reply = 'stump.inbox.reply', calendar = 'stump.calendar.plan'
const list = { action: 'list' }

test('local and Business discovery follow the same sponsor through a role change, a held write and withdrawal', async t => {
  const trust = testTrust(), keys = await claimKeys(), installationId = crypto.randomUUID()
  const app = await stump({ signedOwner: { keys, installationId }, restartable: true,
    bindings: { OWNER_EMAIL: trust.email, RER_BUSINESS_TRUST: JSON.stringify(trust) } })
  t.after(() => app.stop())
  await app.owner()
  const settings = testDocument({ owner_id: 'approver' })
  async function sync(changes = {}) {
    const signed = await signSettings({ ...settings, ...changes })
    assert.equal((await app.json('business', '/api/rer/business-settings', { settings: signed })).status, 200)
  }
  await sync()
  const person = { sub: 'writer', email: app.email('writer') }
  const team = args => app.action('owner', 'stump.team.manage', args)
  assert.equal((await team({ action: 'invite', email: person.email, display_name: 'Writer', role: 'editor' })).status, 200)
  assert.equal(await app.signIn('writer', person.email), 303)
  const { id } = (await app.json('writer', '/app/api/me')).body.person
  await app.db.prepare("INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role) VALUES(?,?,0,'active',?,'admin')")
    .bind(person.email, id, person.sub).run()
  const change = async role => assert.equal((await team({ action: 'set_role', person_id: id, role })).status, 200)
  const context = { origin: app.origin, signer: { ...keys, issuer: app.origin, installationId }, person,
    agentId: 'discovery-agent', consent: 'writing', business: settings.business, surface }
  async function adopt(revision, document, options = {}) {
    const { policy } = await policyEnvelope(context, document, { seq: revision, revision, ...options })
    assert.equal((await app.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  await adopt(1, autonomousPolicy())
  const { token: local, client_id } = (await app.json('writer', '/app/api/agent-credentials', { name: 'Local writer' })).body
  const scope = 'stump:drafts stump:ideas stump:calendar stump:inbox'
  const broad = await accessToken(context, { scope })
  const backlog = await accessToken(context, { scope: 'stump:ideas' })
  const names = async token => (await app.mcp(token)).result.tools.map(tool => tool.name)
  const call = async (token, name, args) => {
    const answer = await app.mcp(token, name, args)
    assert.equal(answer.status, 200)
    assert.equal(answer.error, null)
    return answer.result.structuredContent
  }
  // A replacement bearer with the same Business, consent and agent has only its own scopes.
  assert.ok((await names(broad)).includes(ideas))
  const drafts = await accessToken(context, { scope: 'stump:drafts' })
  assert.deepEqual(await names(await accessToken(context, { scope: '' })), [])
  const idea = await call(backlog, ideas, { action: 'create', title: 'Release notes' })
  const draft = await call(drafts, write, { action: 'create', format: 'post', network: 'mastodon', text: 'Updates for the new season.' })
  assert.deepEqual(await names(backlog), [ideas])
  assert.deepEqual(await names(drafts), surface.tools.filter(tool => tool.scope === 'stump:drafts').map(tool => tool.name).sort())
  assert.equal((await call(broad, ideas, list)).items[0].id, idea.id)
  assert.equal((await call(local, revise, list)).items[0].id, draft.id)
  for (const [token, name] of [[backlog, revise], [drafts, ideas]]) {
    const response = await app.mcp(token, name, list)
    assert.deepEqual([response.status, response.rpcError.data.code], [403, 'insufficient_scope'])
  }
  const rpc = async (method, params) => {
    const response = await app.request('unsigned', '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + broad },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return response.json()
  }
  assert.equal((await rpc('initialize', {})).result.capabilities.tools.listChanged, false)
  assert.equal((await rpc('subscriptions/listen', { notifications: { toolsListChanged: true } })).error.data.code, 'capability_not_declared')

  for (const token of [local, broad]) {
    const tools = await names(token)
    assert.ok([ideas, write, revise, inbox, reply, calendar].every(name => tools.includes(name)))
    assert.equal((await app.mcp(token, inbox, { action: 'hootsuite_history', kind: 'message' })).error.code, 'forbidden')
  }
  const policy = autonomousPolicy()
  policy.rules = [{ id: 'hold', class: '*', do: 'approval', approver: ['person:approver'], wait: 'PT1H' }]
  await adopt(2, policy)
  const create = { action: 'create', title: 'Must stay unwritten' }
  const held = (await app.mcp(broad, ideas, create)).result._meta['com.runeditrun/approval']
  const path = '/agents/api/approvals/' + held.id
  const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  await change('viewer')
  assert.deepEqual(await names(backlog), [])
  const stillHeld = (await app.json('owner', path)).body.approval
  assert.deepEqual([stillHeld.state, stillHeld.revision, stillHeld.summary_sha256], ['pending', revision, summary_sha256])
  await app.restart()
  for (const token of [local, broad]) {
    assert.equal((await app.mcp(token, ideas, list)).error.code, 'forbidden')
    assert.equal((await app.mcp(token, write, { action: 'create', format: 'post', text: 'Denied' })).error.code, 'forbidden')
    const tools = await names(token)
    assert.ok([revise, inbox, calendar, 'stump.calendar.pause', 'stump.drafts.check'].every(name => tools.includes(name)))
    assert.deepEqual(tools.filter(name => [ideas, write, reply].includes(name)), [])
  }
  assert.deepEqual(await names(backlog), [])
  const decision = await app.json('owner', path + '/approve', { revision, summary_sha256 })
  // The door redacts native failures during pre-execution checks.
  assert.deepEqual([decision.body.approval.state, decision.body.approval.code], ['refused', 'execution_failed'])
  assert.equal((await app.action('owner', ideas, list)).body.result.total, 1)

  await adopt(3, autonomousPolicy())
  assert.equal((await call(broad, revise, list)).items[0].id, draft.id)
  await app.db.prepare("INSERT INTO stump_accounts(id,network,handle,owner_kind,state,created_at,updated_at) VALUES('company','x','synthetic','company','connected',1,1)").run()
  assert.equal((await call(broad, inbox, { action: 'list', account_id: 'company' })).total, 0)
  assert.equal((await app.mcp(broad, reply, { action: 'reply', account_id: 'company', inbox_item_id: 'unavailable' })).error.code, 'forbidden')
  await call(local, calendar, { action: 'range', from: '2026-12-01', to: '2026-12-02' })
  assert.equal((await app.mcp(broad, calendar, { action: 'release_import', item_ids: [draft.id], confirm_source_cleared: true })).error.code, 'forbidden')
  assert.equal((await app.mcp(local, revise, { action: 'discard', item_id: draft.id })).error.code, 'forbidden')
  await change('poster')
  const poster = await names(broad)
  assert.ok(!poster.includes(inbox) && poster.includes(calendar) && poster.includes(revise))
  assert.equal((await app.mcp(broad, inbox, { action: 'list', account_id: 'company' })).error.code, 'forbidden')
  assert.equal((await app.mcp(broad, calendar, { action: 'slots', account_id: 'company' })).error.code, 'not_found')
  await change('contributor')
  assert.deepEqual(await names(backlog), [ideas])
  assert.equal((await call(local, ideas, list)).items[0].id, idea.id)
  const other = (await app.action('owner', ideas, { action: 'create', title: 'Owner idea' })).body.result
  assert.equal((await app.mcp(backlog, ideas, { action: 'edit', idea_id: other.id, title: 'Denied' })).error.code, 'forbidden')
  const refused = async token => {
    assert.equal((await app.mcp(token)).status, 401)
    assert.equal((await app.mcp(token, revise, list)).status, 401)
  }
  await adopt(4, autonomousPolicy(), { paused: true })
  assert.deepEqual(await names(broad), [])
  assert.equal((await app.mcp(broad, revise, list)).error.code, 'agents_paused')
  await adopt(5, autonomousPolicy(), { revoked: { agents: [], consents: [context.consent] } })
  await refused(broad)
  const fresh = await accessToken(context, { scope: 'stump:drafts', consent: 'replacement' })
  assert.ok((await names(fresh)).includes(revise))
  await sync({ rev: 2, detached: true, jti: crypto.randomUUID() })
  await refused(fresh)
  assert.ok((await names(local)).includes(revise))
  assert.equal((await app.json('writer', '/app/api/agent-credentials/' + client_id + '/revoke', {})).body.revoked, true)
  await app.restart()
  await refused(local)
  await refused(fresh)
})
