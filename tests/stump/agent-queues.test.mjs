import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, heldPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'

const queues = ['approvals', 'reviews']
const api = queue => '/agents/api/' + queue

// A different sponsor matters here. A sponsor can still read their own approvals after Business stops.
async function populate(t) {
  const trust = testTrust(), keys = await claimKeys(), installationId = crypto.randomUUID()
  const app = await stump({ signedOwner: { keys, installationId }, restartable: true,
    bindings: { OWNER_EMAIL: trust.email, RER_BUSINESS_TRUST: JSON.stringify(trust) } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const settings = testDocument({ owner_id: 'reviewer' })
  const sync = async changes => {
    const settingsToken = await signSettings({ ...settings, ...changes })
    assert.equal((await app.json('business', '/api/rer/business-settings', { settings: settingsToken })).status, 200)
  }
  await sync({})
  const person = { sub: 'writer', email: app.email('writer') }
  await app.db.batch([
    app.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES('writer',?,'Writer','admin','active',1)").bind(person.email),
    app.db.prepare("INSERT INTO stump_people(id,email,display_name,role,joined_at) VALUES('writer',?,'Writer','editor',1)").bind(person.email),
    app.db.prepare("INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role) VALUES(?,'writer',0,'active','writer','admin')").bind(person.email),
  ])
  const context = { origin: app.origin, signer: { ...keys, issuer: app.origin, installationId }, person,
    agentId: 'queue-agent', consent: 'queue-consent', business: settings.business, surface }
  const document = heldPolicy()
  document.rules[0].approver = document.reviewers = ['person:reviewer']
  async function adopt(revision, current = document) {
    const { policy } = await policyEnvelope(context, current, { seq: revision, revision })
    assert.equal((await app.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  const token = await accessToken(context, { scope: 'stump:drafts' })
  async function draft(text, kind) {
    const answer = await app.mcp(token, 'stump.drafts.write', { action: 'create', format: 'post', network: 'mastodon', text })
    const id = answer.result?._meta?.['com.runeditrun/' + kind]?.id
    assert.ok(id, answer.error?.code ?? kind)
    return id
  }
  await adopt(1)
  const review = await draft('The review draft.', 'review')
  document.rules = document.rules.filter(rule => rule.class !== 'standard')
  await adopt(2)
  const approval = await draft('The exact draft.', 'approval')
  const changed = await draft('This draft must stay held.', 'approval')
  const ids = { approvals: [changed, approval], reviews: [review] }
  for (const queue of queues) {
    const refs = queue === 'approvals' ? 'approvers' : 'reviewers'
    await app.db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<400)
      INSERT INTO agent_door_${queue}(id,state,saved)
      SELECT 'private-'||n,state,json_set(saved,'$.${refs}',json_array('person:other-'||n),'$.summary.target.id','private-record')
      FROM agent_door_${queue},seq WHERE id=?`).bind(ids[queue][0]).run()
  }
  const blockDrafts = () => adopt(3, { ...document, rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
  return { app, owner, ids, approval, changed, review, draft, blockDrafts, sync }
}

test('older agent decisions survive two invisible windows in Settings and the person APIs', async t => {
  const { app, owner, ids, approval, changed, review, draft, blockDrafts, sync } = await populate(t)
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM || undefined, args: ['--ignore-certificate-errors'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  await page.context().addCookies(app.browserCookies('owner'))
  const link = name => page.getByRole('link', { name, exact: true })
  const waiting = page.getByRole('region', { name: 'Waiting for you' })
  const paths = { approvals: api('approvals'), reviews: api('reviews') }
  const positions = {}
  const move = async (direction, queue, after) => {
    if (after) positions[queue + 'After'] = String(after)
    else delete positions[queue + 'After']
    const target = link(direction + ' ' + queue)
    await expect(target).toBeVisible()
    const url = new URL(await target.getAttribute('href'), app.origin)
    assert.equal(url.pathname, '/app/settings/agents')
    assert.deepEqual(Object.fromEntries(url.searchParams), positions)
    await target.click()
    await expect(page).toHaveURL(url.href)
    await expect(waiting).toBeVisible()
    await expect(waiting).not.toContainText('private-')
  }

  await page.goto(app.origin + '/app')
  await expect(link('Older approvals')).toHaveAttribute('href', '/app/settings/agents?approvalsAfter=203')
  await expect(page.getByText(/Nothing is held/)).toHaveCount(0)
  for (const [queue, after] of [['reviews', 202], ['approvals', 203]]) {
    await link('Older ' + queue).click()
    await expect(page).toHaveURL(app.origin + '/app/settings/agents?' + queue + 'After=' + after)
    await expect(waiting.getByRole('link', { name: 'Newest ' + queue })).toBeVisible()
    await page.goBack()
  }
  await page.goto(app.origin + '/agents')
  await expect(link('Older approvals')).toBeVisible()
  await expect(link('Older reviews')).toBeVisible()
  await expect(waiting.getByRole('listitem')).toHaveCount(0)

  // The two queues have different tails. Walk the actual API and browser links in turn.
  let newer
  for (const offset of [200, 0]) {
    for (const queue of queues) {
      const response = await app.request('owner', paths[queue])
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { [queue]: [] })
      const after = offset + ids[queue].length + 1
      const next = response.headers.get('link')
      assert.equal(next, `<${api(queue)}?after=${after}>; rel="next"`)
      paths[queue] = next.slice(1, next.indexOf('>'))
      assert.equal((await app.json('unsigned', paths[queue])).status, 401)
      await move('Older', queue, after)
      if (offset) await expect(waiting.getByRole('listitem')).toHaveCount(0)
    }
    // This arrival belongs only on the newest page, even when the other queue moves.
    if (offset) newer = await draft('Arrived during pagination.', 'approval')
  }
  const finalPage = page.url()
  const tail = async queue => {
    const response = await app.request('owner', paths[queue])
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('link'), null)
    const body = await response.json()
    assert.deepEqual(Object.keys(body), [queue])
    assert.doesNotMatch(JSON.stringify(body), /private-/)
    return body[queue]
  }
  for (const queue of queues) {
    assert.deepEqual((await tail(queue)).map(item => item.id), ids[queue])
    await expect(link('Older ' + queue)).toHaveCount(0)
    for (const bad of ['0', '01', '1.2', '9007199254740992', '1&after=2']) {
      assert.equal((await app.json('owner', api(queue) + '?after=' + bad)).status, 400)
    }
  }
  assert.equal((await app.json('owner', '/agents/api/approvals/private-1')).status, 403)
  assert.equal((await app.json('owner', '/agents/api/reviews/private-1/reviewed', {})).status, 403)
  await expect(waiting.getByRole('listitem')).toHaveCount(3)
  await move('Newest', 'approvals')
  await expect(waiting.getByRole('listitem')).toHaveCount(2)
  await expect(waiting.getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/agents/approvals/' + newer)
  await move('Newest', 'reviews')
  await expect(waiting.getByRole('listitem')).toHaveCount(1)
  await expect(waiting.getByRole('button', { name: 'Mark reviewed' })).toHaveCount(0)

  const search = new URL(finalPage).search
  for (const path of ['/agents', '/agents/']) {
    const redirect = await app.request('owner', path + search)
    assert.equal(redirect.headers.get('location'), '/app/settings/agents' + search)
  }
  for (const route of ['/agents', '/app/settings/agents']) {
    for (const query of ['reviewsAfter=0', 'approvalsAfter=1&approvalsAfter=2']) {
      const invalid = await app.request('owner', route + '?' + query)
      assert.equal(invalid.status, 400)
      await invalid.body?.cancel()
    }
  }
  await app.restart()
  await page.goto(app.origin + '/agents' + search)
  await expect(waiting.getByRole('listitem')).toHaveCount(3)
  await waiting.getByRole('button', { name: 'Mark reviewed' }).click()
  await expect(waiting.getByRole('listitem')).toHaveCount(2)
  await expect(page).toHaveURL(finalPage)
  const [marked] = await tail('reviews')
  assert.deepEqual([marked.id, marked.state, marked.marked_by], [review, 'reviewed', owner.id])

  const path = id => api('approvals') + '/' + id
  const evidence = async id => {
    const { revision, summary_sha256 } = (await app.json('owner', path(id))).body.approval
    return { revision, summary_sha256 }
  }
  const decide = (id, choice) => app.json('owner', path(id) + '/approve', choice)
  const choice = await evidence(approval), stale = await evidence(changed)
  await waiting.locator(`a[href="/agents/approvals/${approval}"]`).click()
  const form = page.locator(`form[action="${path(approval)}/approve"]`)
  await expect(form.locator('input[name="revision"]')).toHaveValue(String(choice.revision))
  await expect(form.locator('input[name="summary_sha256"]')).toHaveValue(choice.summary_sha256)
  assert.equal((await decide(approval, { ...choice, revision: 0 })).status, 409)
  assert.equal((await decide(approval, { ...choice, summary_sha256: 'wrong' })).status, 409)
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.locator('[data-approval-state]')).toHaveAttribute('data-approval-state', 'executed')
  const replay = (await decide(approval, choice)).body.approval
  assert.deepEqual(replay.approvals.map(mark => mark.person), [owner.id])
  await page.goBack()
  await expect(page).toHaveURL(finalPage)
  await expect(waiting.getByRole('listitem')).toHaveCount(1)

  const pending = await evidence(newer)
  await blockDrafts()
  assert.equal((await decide(changed, stale)).body.approval.code, 'approval_evidence_changed')
  const refused = await app.db.prepare(`SELECT event FROM agent_door_events
    WHERE uri=? AND json_extract(event,'$.type')='approval.decided'`).bind(app.origin + '/agents/approvals/' + changed).all()
  assert.equal(refused.results.length, 1)
  const event = JSON.parse(refused.results[0].event)
  assert.deepEqual([event.state, event.code, event.classes], ['refused', 'approval_evidence_changed', [{ class: 'standard' }]])
  assert.doesNotMatch(JSON.stringify(event), /"facts"|"measure"|This draft must stay held/)

  // Changing the rule alone leaves the untouched hold bound. Business Stop closes it immediately.
  const newerHold = () => app.db.prepare(`SELECT state, json_extract(result,'$.code') AS code,
    json_extract(saved,'$.businessAuthority') IS NOT NULL AS bound
    FROM agent_door_approvals WHERE id=?`).bind(newer).first()
  assert.deepEqual(await newerHold(), { state: 'pending', code: null, bound: 1 })
  await sync({ rev: 2, detached: true, jti: crypto.randomUUID() })
  const closed = { state: 'refused', code: 'sponsor_unavailable', bound: 0 }
  assert.deepEqual(await newerHold(), closed)
  await app.restart()
  for (const queue of queues) assert.deepEqual(await tail(queue), [])
  assert.equal((await decide(approval, choice)).status, 403)
  assert.equal((await decide(newer, pending)).status, 403)
  assert.deepEqual(await newerHold(), closed)
  assert.equal((await app.json('owner', api('reviews') + '/' + review + '/flag', {})).status, 403)
  const drafts = await app.db.prepare('SELECT text,state FROM stump_items ORDER BY text').all()
  assert.deepEqual(drafts.results, [{ text: 'The exact draft.', state: 'draft' }, { text: 'The review draft.', state: 'draft' }])
})
