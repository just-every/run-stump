import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autonomousPolicy, heldPolicy, policyEnvelope, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { paired } from './paired.mjs'

const receipt = 'com.runeditrun/receipt'
const brand = 'stump.brand.manage'
const scope = 'stump:brand'
const site = { idempotency_key: crypto.randomUUID(), action: 'site_read', url: 'https://synthetic-stump-1.example/' }

function withheld(answer, code) {
  assert.equal(answer.error?.code ?? answer.rpcError?.data.code, code)
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.[receipt], undefined)
  assert.doesNotMatch(JSON.stringify(answer), /Private Orchard|resource_link|approval_id|businessAuthority/)
}

test('only the installation in signed settings can use the policy head and discover populated records', async t => {
  const { app, token, context, adopt, settings, sync } = await paired(t)
  const policy = autonomousPolicy()
  const deliver = async (source, options) => {
    const { policy: signed } = await policyEnvelope(source, policy, { seq: 1, revision: 1, ...options })
    return app.json('business', '/api/rer/agent-policy', { policy: signed })
  }
  const head = () => app.db.prepare('SELECT envelope FROM agent_door_state WHERE id=1').first('envelope')
  const wrong = await deliver({ ...context, business: 'different-business' })
  assert.deepEqual([wrong.status, wrong.body.code], [409, 'policy_stale'])
  assert.equal((await deliver(context, { sub: crypto.randomUUID() })).body.code, 'policy_invalid')
  assert.equal(await head(), null)
  assert.equal(await app.db.prepare("SELECT 1 FROM agent_door_events WHERE json_extract(event,'$.type')='policy.adopted'").first(), null)
  await adopt(policy)
  const installed = await head()
  assert.equal((await deliver(context, { seq: 0 })).status, 409)
  assert.equal(await head(), installed)
  assert.equal((await sync({ ...settings, jti: crypto.randomUUID(), detached: true })).status, 409)
  const bearer = await token('stump:ideas')
  const ideas = 'stump.ideas.manage'
  const list = () => app.mcp(bearer, ideas, { action: 'list' })
  assert.equal((await app.action('owner', ideas, { action: 'create', title: 'Private Orchard' })).status, 200)
  const visible = async () => {
    assert.deepEqual((await app.mcp(bearer)).result.tools.map(tool => tool.name), [ideas])
    assert.equal((await list()).result.structuredContent.items[0].title, 'Private Orchard')
  }
  await visible()
  // Place a local Pause precisely at the final audit write, after native success.
  await app.db.prepare(`CREATE TRIGGER pause_after_list AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='done' AND json_extract(NEW.row,'$.tool')='stump.ideas.manage'
    BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run()
  const denied = await list()
  withheld(denied, 'agents_paused')
  const audit = await app.db.prepare('SELECT row FROM agent_door_audit WHERE id=?')
    .bind(denied.result._meta['com.runeditrun/decision'].id).first('row')
  assert.equal(JSON.parse(audit).outcome, 'refused')
  await app.db.prepare('DROP TRIGGER pause_after_list').run()
  assert.equal((await app.json('owner', '/agents/api/pause', { paused: false })).status, 200)
  await visible()
  // Simulate retained rows from a different installation in this disposable D1 only.
  for (const [table, column] of [['bs_settings', 'document'], ['agent_door_state', 'envelope']]) {
    const original = await app.db.prepare(`SELECT ${column} FROM ${table}`).first(column)
    const replace = value => app.db.prepare(`UPDATE ${table} SET ${column}=?`).bind(value).run()
    for (const field of ['iss', 'sub', 'business']) {
      await replace(JSON.stringify({ ...JSON.parse(original), [field]: 'other' }))
      assert.equal((await app.mcp(bearer)).status, 401)
      withheld(await list(), 'unauthenticated')
    }
    // The settings may still name an address the tool moved from: it is the same installation. The policy names this one.
    await replace(JSON.stringify({ ...JSON.parse(original), aud: 'https://earlier.example' }))
    if (table === 'bs_settings') await visible()
    else {
      assert.equal((await app.mcp(bearer)).status, 401)
      withheld(await list(), 'unauthenticated')
    }
    await replace(original)
    await visible()
  }
  // Even two matching retained documents cannot move a grant to this installation.
  await app.db.batch([
    app.db.prepare("UPDATE bs_settings SET document=json_set(document,'$.sub','elsewhere')"),
    app.db.prepare("UPDATE agent_door_state SET envelope=json_set(envelope,'$.sub','elsewhere')"),
  ])
  assert.equal((await app.mcp(bearer)).status, 401)
  withheld(await list(), 'unauthenticated')
})

test('mixed reads lose authority across network waits, redirects, approval polls and Stop', async t => {
  // A page keeps its words while an approved read of it is collected; every other read finds new ones.
  let during, reads = 0, kept
  const { app, token, context, adopt, settings, sync } = await paired(t, async request => {
    if (request.url !== site.url) return null
    reads++
    const change = during
    during = undefined
    const response = await change?.()
    return response instanceof Response ? response : new Response(
      `<title>Private Orchard ${kept ?? reads}</title><p>Seasonal produce</p>`, { headers: { 'content-type': 'text/html' } })
  })
  const iat = Math.floor(Date.now() / 1000), exp = iat + 600
  const read = async (jti, state) => app.mcp(await token(scope, { jti, iat, exp }), brand, site, state)
  const retire = async token_id => {
    const { privateKey, kid, installationId } = context.signer
    const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
      iss: app.origin, aud: app.origin, installation_id: installationId, business: context.business,
      token_id, token_exp: exp, iat, exp: iat + 300,
    })
    assert.equal((await app.json('business', '/api/rer/agent-access/revoke', { revocation })).status, 200)
  }
  const interrupt = async (change, call, code) => {
    const before = reads
    during = change
    const answer = await call()
    assert.equal(reads, before + 1)
    withheld(answer, code)
  }
  const visible = answer => assert.equal(answer.result?.structuredContent?.name, 'Private Orchard ' + (kept ?? reads))
  const open = autonomousPolicy()
  await adopt(open)
  visible(await read('first'))
  await interrupt(() => retire('first'), () => read('first'), 'unauthenticated')
  await interrupt(async () => {
    await adopt(open, { paused: true })
    return Response.redirect(site.url)
  }, () => read('paused'), 'agents_paused')
  await adopt(open)
  visible(await read('resumed'))
  const ask = { ...open, rules: [heldPolicy().rules[0]] }
  await adopt(ask, { revision: 2 })
  const hold = async jti => {
    const { result } = await read(jti)
    const path = '/agents/api/approvals/' + result._meta['com.runeditrun/approval'].id
    const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return {
      approve: async () => (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval,
      state: result.requestState,
      poll: id => read(id, result.requestState),
    }
  }
  const interrupted = await hold('interrupted')
  during = () => retire('interrupted')
  assert.equal((await interrupted.approve()).state, 'refused')
  assert.equal(await app.db.prepare("SELECT 1 FROM agent_door_approvals WHERE instr(result,'Private Orchard')>0").first(), null)
  const allowed = await hold('original')
  assert.equal((await allowed.approve()).state, 'executed')
  const before = reads
  withheld(await app.mcp(await token(scope, { act: { sub: 'another-agent', name: 'Another' } }), brand, site, allowed.state), 'invalid_arguments')
  assert.equal(reads, before)
  kept = before
  // Business gives every bearer a consent of its own, so a later one collects what the person approved.
  visible(await app.mcp(await token(scope, { consent: 'later' }), brand, site, allowed.state))
  const done = await allowed.poll('current')
  assert.equal(done.error?.code ?? done.rpcError?.data.code, undefined)
  visible(done)
  assert.ok(done.result._meta[receipt].id)
  await interrupt(() => retire('polling'), () => allowed.poll('polling'), 'unauthenticated')
  const fresh = await allowed.poll('fresh')
  visible(fresh)
  assert.deepEqual(fresh.result._meta[receipt], done.result._meta[receipt])
  assert.equal(reads, before + 4, 'each of them read the page again')
  kept = undefined
  withheld(await allowed.poll('fresh'), 'approval_evidence_changed')
  kept = before
  await interrupt(() => retire('original'), () => allowed.poll('fresh'), 'approval_authority_lost')
  withheld(await allowed.poll('fresh'), 'approval_authority_lost')
  kept = undefined
  await adopt(open, { revision: 3 })
  const revoked = { agents: [], consents: [context.consent] }
  await interrupt(() => adopt(open, { revision: 3, revoked }), () => read('withdrawn'), 'consent_revoked')
  context.consent = 'new-consent'
  visible(await read('replacement'))
  await interrupt(async () => {
    assert.equal((await sync({ ...settings, rev: 2, detached: true, jti: crypto.randomUUID() })).status, 200)
  }, () => read('stop'), 'sponsor_unavailable')
  await app.restart()
  assert.equal((await read('after')).status, 401)
  await adopt(open, { revision: 3, paused: true, revoked })
  assert.equal((await read('still-stopped')).status, 401)
})
