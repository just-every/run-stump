import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import network from '../agent/network.mjs'
import { stump } from './instance.mjs'

const AI = 'https://ai.synthetic-stump.example'
const RELEASE = 'https://brightwell.example/changelog/3-2'
const TOOL = 'stump.loop.release_posts'
const DAY = 86_400_000

test('one changelog gives Compose cited drafts, open slots and named hand-offs, with skips and native approvals', async t => {
  let calls = 0
  const app = await stump({
    bindings: { AI_ENABLED: 'true', AI_BASE_URL: `${AI}/v1`, AI_API_KEY: 'synthetic-fixture-value', AI_MODEL: 'synthetic-stump-model' },
    async edge(request) {
      if (request.url === RELEASE) return new Response('<title>Brightwell 3.2</title><main>Recurring bookings are here.</main>', {
        headers: { 'content-type': 'text/html' },
      })
      if (request.url === `${AI}/v1/chat/completions`) {
        calls++
        const body = await request.json(), brief = JSON.parse(body.messages.at(-1).content)
        assert.equal(brief.source.url, RELEASE)
        assert.deepEqual(brief.voice.do, ['Keep it short'])
        assert.ok(brief.claims.allowed.some(claim => claim.text === 'Recurring bookings'))
        const text = brief.network === 'linkedin' ? 'Brightwell is SOC 2 certified.' : 'Recurring bookings are here.'
        const content = JSON.stringify(brief.format === 'thread' ? { parts: [text] } : { text })
        return Response.json({ object: 'chat.completion', model: body.model, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })
      }
      return new URL(request.url).hostname === 'api.x.com' ? network.fetch(request) : null
    },
  })
  t.after(() => app.stop())
  const owner = await app.owner()
  const request = (tool, args) => app.action('owner', tool, args)
  async function act(tool, args) {
    const answer = await request(tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Brightwell', tone: 'short' })
  const claim = await act('stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id,
    kind: 'allowed', text: 'Recurring bookings', proof: { url: RELEASE }, review_on: '2099-01-01' })
  await act('stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id,
    kind: 'banned', text: 'SOC 2 certified', reason: 'Audit not finished' })
  await act('stump.brand.manage', { action: 'voice_create', person_id: owner.id, samples: ['A small update.'], do: ['Keep it short'] })

  const peopleEmail = app.email('release-member')
  const member = await act('stump.team.manage', { action: 'invite', email: peopleEmail, display_name: 'Synthetic Release Member', role: 'contributor', connection: 'employee' })
  assert.equal(await app.signIn('member', peopleEmail), 303)
  async function venue(name, path) {
    const made = await act('stump.venues.manage', { action: 'create', kind: 'subreddit', name, url: `https://www.reddit.com/r/${path}`,
      products: [{ product_id: product.id, fit: 90 }], status: 'ready' })
    await act('stump.venues.rules', { action: 'set', venue_id: made.id, rules: { posting: { value: 'members_only' }, ai_text: { value: 'banned' } } })
    await act('stump.venues.members', { action: 'add', venue_id: made.id, person_id: member.id, handle: 'synthetic-release-member' })
    return made
  }
  const open = await venue('Open community', 'release_open')
  const full = await venue('Full community', 'release_full')
  await act('stump.venues.fit', { action: 'set_limit', venue_id: full.id, limit: { posts: 1, per: 'week' } })
  const due = new Date(Date.now() + 60_000).toISOString()
  await act('stump.handoffs.prepare', { action: 'prepare', venue_id: full.id, person_id: member.id, product_id: product.id, due_at: due, lapse: 'expire' })

  await act('stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: 'synthetic-client-value' })
  const consent = await act('stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })
  const { account: x } = await act('stump.accounts.connect', { action: 'complete', connection_id: consent.connection_id, code: 'synthetic-code' })
  // Draft-only fixtures have the state the account connection door would write.
  async function draftAccount(network, handle, own = 'company') {
    const id = randomUUID(), now = Date.now()
    await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,owner_kind,owner_person_id,connected_by,connected_at,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'connected',?,?)`).bind(id, network, handle, own, own === 'person' ? owner.id : null, owner.id, now, now, now).run()
    return id
  }
  const linkedin = await draftAccount('linkedin', 'brightwell'), bluesky = await draftAccount('bluesky', 'brightwell.bsky.social')
  const personal = await draftAccount('bluesky', 'owner.bsky.social', 'person')
  const accountIds = [x.id, linkedin, bluesky]
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  const times = ['08:00', '12:00', '16:00', '20:00']
  for (const id of accountIds) await act('stump.calendar.plan', { action: 'set_slots', account_id: id, time_zone: 'UTC', slots: [{ days, times }] })

  const args = { action: 'create', source_url: RELEASE, product_id: product.id, account_ids: accountIds }
  assert.equal((await request(TOOL, { ...args, account_ids: [personal] })).body.code, 'invalid_arguments')
  assert.equal((await app.action('member', TOOL, args)).status, 403)
  const [plan, concurrent] = await Promise.all([act(TOOL, args), act(TOOL, args)])
  assert.equal(concurrent.id, plan.id)
  assert.equal(plan.source_title, 'Brightwell 3.2')
  assert.deepEqual(plan.drafts.map(draft => draft.account_id), accountIds)
  assert.deepEqual(plan.drafts.map(draft => draft.id), concurrent.drafts.map(draft => draft.id))
  const callsBeforeRetry = calls
  const retry = await act(TOOL, { ...args, source_url: 'https://BRIGHTWELL.example/changelog/3-2', idempotency_key: randomUUID() })
  assert.equal(retry.id, plan.id)
  assert.equal(calls, callsBeforeRetry)
  assert.equal((await act(TOOL, { action: 'list' })).items.length, 1)
  assert.equal((await act('stump.drafts.revise', { action: 'list' })).total, 3)
  const page = await app.request('owner', `/app/compose?plan=${plan.id}`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Release plan/)
  for (const draft of plan.drafts) {
    assert.ok(Date.parse(draft.proposed_at) > Date.now())
    assert.ok(draft.text.includes(RELEASE))
    const item = await act('stump.drafts.revise', { action: 'get', item_id: draft.id })
    assert.deepEqual(item.sources.map(source => source.url), [RELEASE])
    if (item.account_id !== linkedin) assert.ok(item.claims_used.includes(claim.id))
    assert.equal(item.state, 'draft')
  }

  assert.deepEqual(plan.handoffs.map(handoff => [handoff.venue_id, handoff.person_id, handoff.person, handoff.handoff_id]),
    [[open.id, member.id, 'Synthetic Release Member', null]])
  assert.equal(plan.skipped[0].venue_id, full.id)
  assert.match(plan.skipped[0].reason, /whole company, and this week is full/)
  const handoffArgs = { action: 'prepare', release_plan_id: plan.id, venue_id: open.id, person_id: member.id,
    product_id: product.id, due_at: plan.handoffs[0].due_at, lapse: 'expire' }
  assert.equal((await request('stump.handoffs.prepare', { ...handoffArgs, venue_id: full.id })).body.code, 'not_found')
  const handoff = await act('stump.handoffs.prepare', handoffArgs)
  assert.equal(handoff.state, 'open')
  assert.ok(handoff.talking_points.some(point => point.includes(RELEASE)))
  assert.ok(handoff.facts.some(fact => fact.claim_id === claim.id))
  assert.equal((await act('stump.handoffs.prepare', handoffArgs)).id, handoff.id)

  const approval = draft => ({ action: 'queue', item_id: draft.id, account_id: draft.account_id, at: draft.proposed_at, expected_revision: draft.revision })
  const blocked = await request('stump.calendar.plan', approval(plan.drafts[1]))
  assert.equal(blocked.body.code, 'item_flagged')
  const draft = plan.drafts[0]
  const stale = await request('stump.calendar.plan', { ...approval(draft), at: new Date(Date.parse(draft.proposed_at) + DAY).toISOString() })
  assert.equal(stale.body.code, 'conflict')
  await act('stump.calendar.pause', { action: 'pause', scope: 'account', account_id: x.id })
  const queued = await act('stump.calendar.plan', approval(draft))
  assert.equal(queued.item.state, 'paused')
  const reviewed = await act(TOOL, { action: 'get', plan_id: plan.id })
  assert.equal(reviewed.drafts[0].scheduled_at, draft.proposed_at)
  assert.equal(reviewed.drafts[1].state, 'draft')
  assert.equal(reviewed.drafts[2].state, 'draft')
  assert.equal(reviewed.handoffs[0].handoff_id, handoff.id)
})
