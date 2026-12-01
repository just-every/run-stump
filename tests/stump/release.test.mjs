import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import network from '../agent/network.mjs'
import { stump } from './instance.mjs'

const AI = 'https://ai.synthetic-stump.example'
const RELEASE = 'https://brightwell.example/changelog/3-2'
const NEXT_RELEASE = 'https://brightwell.example/changelog/3-3'
const BLUESKY = 'https://brightwell.bsky.social'
const TOOL = 'stump.loop.release_posts'
const DAY = 86_400_000

test('one changelog gives Compose cited drafts, open slots and named hand-offs, with skips and native approvals', async t => {
  let calls = 0
  const app = await stump({
    bindings: { AI_ENABLED: 'true', AI_BASE_URL: `${AI}/v1`, AI_API_KEY: 'synthetic-fixture-value', AI_MODEL: 'synthetic-stump-model' },
    async edge(request) {
      if ([RELEASE, NEXT_RELEASE].includes(request.url)) return new Response(
        `<title>Brightwell ${request.url === RELEASE ? '3.2' : '3.3'}</title><main>Recurring bookings are here.</main>`,
        { headers: { 'content-type': 'text/html' } },
      )
      if (request.url === `${AI}/v1/chat/completions`) {
        calls++
        const body = await request.json(), brief = JSON.parse(body.messages.at(-1).content)
        assert.ok([RELEASE, NEXT_RELEASE].includes(brief.source.url))
        assert.deepEqual(brief.voice.do, ['Keep it short'])
        assert.ok(brief.claims.allowed.some(claim => claim.text === 'Recurring bookings'))
        const text = brief.source.url === NEXT_RELEASE ? 'Browse the latest notes and examples.'
          : brief.network === 'linkedin' ? 'Brightwell is SOC 2 certified.'
          : brief.network === 'bluesky' ? `Recurring bookings are here. ${brief.source.url}-preview`
          : 'Recurring bookings are here.'
        const content = JSON.stringify(brief.format === 'thread' ? { parts: [text] } : { text })
        return Response.json({ object: 'chat.completion', model: body.model, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })
      }
      const url = new URL(request.url)
      if (url.origin === BLUESKY) {
        const handle = url.hostname, did = `did:web:${handle}`
        if (url.pathname === '/.well-known/did.json') return Response.json({
          id: did, alsoKnownAs: [`at://${handle}`], service: [{ id: '#atproto_pds', serviceEndpoint: BLUESKY }],
        })
        if (url.pathname === '/.well-known/oauth-protected-resource') return new Response(null, { status: 404 })
        if (url.pathname === '/xrpc/com.atproto.server.createSession') {
          const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, scope: 'com.atproto.appPass' })).toString('base64url')
          return Response.json({ did, handle, accessJwt: `synthetic.${payload}.fixture`, refreshJwt: `synthetic.${payload}.fixture` })
        }
        if (url.pathname === '/xrpc/com.atproto.server.getSession') return Response.json({ did, handle, active: true })
        if (url.pathname === '/xrpc/com.atproto.repo.getRecord') return Response.json({
          uri: `at://${did}/app.bsky.actor.profile/self`, value: { displayName: 'Brightwell' },
        })
        if (url.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did, handle, displayName: 'Brightwell', followersCount: 50 })
      }
      if (request.url === 'https://www.linkedin.com/oauth/v2/accessToken') {
        const form = new URLSearchParams(await request.text())
        return Response.json({ access_token: form.get('code'), expires_in: 3600 })
      }
      if (request.url === 'https://api.linkedin.com/v2/userinfo') {
        const sub = request.headers.get('authorization')?.slice('Bearer '.length)
        return Response.json({ sub, name: sub === 'synthetic-company' ? 'Brightwell' : 'Release owner' })
      }
      return url.hostname === 'api.x.com' ? network.fetch(request) : null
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

  async function invite(label, name, connection) {
    const email = app.email(label)
    const member = await act('stump.team.manage', { action: 'invite', email, display_name: name, role: 'contributor', connection })
    assert.equal(await app.signIn(label, email), 303)
    return member
  }
  const member = await invite('member', 'Synthetic Release Member', 'employee')
  const hnMember = await invite('hn-member', 'Synthetic HN Member', 'advisor')
  async function venue(name, path, { poster = member, kind = 'subreddit', url = `https://www.reddit.com/r/${path}` } = {}) {
    const made = await act('stump.venues.manage', { action: 'create', kind, name, url,
      products: [{ product_id: product.id, fit: 90 }], status: 'ready' })
    await act('stump.venues.rules', { action: 'set', venue_id: made.id, rules: { posting: { value: 'members_only' }, ai_text: { value: 'banned' } } })
    if (poster) await act('stump.venues.members', { action: 'add', venue_id: made.id, person_id: poster.id, handle: 'synthetic-release-member' })
    return made
  }
  const open = await venue('Open community', 'release_open')
  const full = await venue('Full community', 'release_full')
  const hn = await venue('Hacker News', 'hn', { kind: 'forum', url: 'https://news.ycombinator.com/', poster: hnMember })
  const empty = await venue('No local member', 'release_empty', { poster: null })
  await act('stump.venues.fit', { action: 'set_limit', venue_id: hn.id, limit: { posts: 1, per: 'week' } })
  await act('stump.venues.fit', { action: 'set_limit', venue_id: full.id, limit: { posts: 1, per: 'week' } })
  const now = new Date()
  const nextMonday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + (8 - (now.getUTCDay() || 7)))
  const due = new Date(nextMonday - 1).toISOString()
  await act('stump.handoffs.prepare', { action: 'prepare', venue_id: full.id, person_id: member.id, product_id: product.id, due_at: due, lapse: 'expire' })

  await act('stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: 'synthetic-client-value' })
  await act('stump.setup.apps', { action: 'set', network: 'linkedin', client_id: 'synthetic-client-id', client_secret: 'synthetic-client-value' })
  async function connect(network, owner, start, complete) {
    const consent = await act('stump.accounts.connect', { action: 'start', network, owner, ...start })
    const { account } = await act('stump.accounts.connect', { action: 'complete', connection_id: consent.connection_id, ...complete })
    return account.id
  }
  const x = await connect('x', 'company', {}, { code: 'synthetic-code' })
  const linkedin = await connect('linkedin', 'company', {}, { code: 'synthetic-company' })
  const bluesky = await connect('bluesky', 'company', { handle: `did:web:${new URL(BLUESKY).hostname}` }, { app_password: 'synthetic-app-password' })
  const personal = await connect('linkedin', 'me', {}, { code: 'synthetic-personal' })
  const accountIds = [x, linkedin, bluesky]
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  const times = ['08:00', '12:00', '16:00', '20:00']
  for (const id of accountIds) await act('stump.calendar.plan', { action: 'set_slots', account_id: id, time_zone: 'UTC', slots: [{ days, times }] })

  const args = { action: 'create', source_url: RELEASE, product_id: product.id, account_ids: accountIds }
  assert.equal((await request(TOOL, { ...args, account_ids: [personal] })).body.code, 'invalid_arguments')
  assert.equal((await app.action('member', TOOL, args)).status, 403)
  assert.equal((await app.action('unsigned', TOOL, { action: 'list' })).status, 401)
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
    assert.ok(draft.text.split(/\s+/).includes(RELEASE), 'the exact changelog URL is present')
    const item = await act('stump.drafts.revise', { action: 'get', item_id: draft.id })
    assert.deepEqual(item.sources.map(source => source.url), [RELEASE])
    if (item.account_id !== linkedin) assert.ok(item.claims_used.includes(claim.id))
    assert.equal(item.state, 'draft')
  }

  assert.deepEqual(plan.handoffs.map(handoff => [handoff.venue_id, handoff.person_id, handoff.person, handoff.handoff_id]),
    [[hn.id, hnMember.id, 'Synthetic HN Member', null], [open.id, member.id, 'Synthetic Release Member', null]])
  assert.equal(plan.handoffs.find(entry => entry.venue_id === hn.id).brief.attestation_required, true)
  assert.match(plan.skipped.find(venue => venue.venue_id === full.id).reason, /whole company, and this week is full/)
  assert.match(plan.skipped.find(venue => venue.venue_id === empty.id).reason, /No active member/)
  const proposal = plan.handoffs.find(handoff => handoff.venue_id === open.id)
  assert.ok(proposal.brief.talking_points.includes(`Release notes: ${RELEASE}`))
  assert.ok(proposal.brief.facts.some(fact => fact.claim_id === claim.id))
  const handoffArgs = { action: 'prepare', release_plan_id: plan.id, venue_id: open.id, person_id: member.id,
    product_id: product.id, due_at: proposal.due_at, lapse: 'expire' }
  assert.equal((await request('stump.handoffs.prepare', { ...handoffArgs, venue_id: full.id })).body.code, 'not_found')
  assert.equal((await request('stump.handoffs.prepare', { ...handoffArgs, due_at: new Date(Date.parse(proposal.due_at) + DAY).toISOString() })).body.code, 'conflict')
  const handoff = await act('stump.handoffs.prepare', handoffArgs)
  assert.equal(handoff.state, 'open')
  assert.ok(handoff.talking_points.some(point => point.includes(RELEASE)))
  assert.ok(handoff.facts.some(fact => fact.claim_id === claim.id))
  assert.equal((await act('stump.handoffs.prepare', handoffArgs)).id, handoff.id)

  const approval = draft => ({ action: 'queue', item_id: draft.id, account_id: draft.account_id, at: draft.proposed_at, reviewed_revision: draft.revision })
  const blocked = await request('stump.calendar.plan', approval(plan.drafts[1]))
  assert.equal(blocked.body.code, 'item_flagged')
  const draft = plan.drafts[0]
  const stale = await request('stump.calendar.plan', { ...approval(draft), at: new Date(Date.parse(draft.proposed_at) + DAY).toISOString() })
  assert.equal(stale.body.code, 'conflict')
  assert.equal((await request('stump.calendar.plan', { ...approval(draft), reviewed_revision: draft.revision + 1 })).body.code, 'revision_conflict')
  await act('stump.calendar.pause', { action: 'pause', scope: 'account', account_id: x })
  const queued = await act('stump.calendar.plan', approval(draft))
  assert.equal(queued.item.state, 'paused')
  const reviewed = await act(TOOL, { action: 'get', plan_id: plan.id })
  assert.equal(reviewed.drafts[0].scheduled_at, draft.proposed_at)
  assert.equal(reviewed.drafts[1].state, 'draft')
  assert.equal(reviewed.drafts[2].state, 'draft')
  assert.equal(reviewed.handoffs.find(entry => entry.venue_id === open.id).handoff_id, handoff.id)

  const next = await act(TOOL, { ...args, source_url: NEXT_RELEASE, account_ids: [x] })
  const competing = await act('stump.drafts.write', {
    action: 'create', format: 'post', person_id: owner.id, account_id: x, text: 'The summer workshop recordings are available.',
  })
  const nextDraft = next.drafts[0]
  const queueResults = await Promise.all([
    request('stump.calendar.plan', approval(nextDraft)),
    request('stump.calendar.plan', { ...approval(nextDraft), item_id: competing.id, reviewed_revision: 1 }),
  ])
  assert.equal(queueResults.filter(answer => answer.status === 200).length, 1)
  assert.equal(queueResults.find(answer => answer.status !== 200).body.code, 'conflict')
  const approveHn = current => request('stump.handoffs.prepare', {
    ...handoffArgs, release_plan_id: current.id, venue_id: hn.id, person_id: hnMember.id,
    due_at: current.handoffs.find(entry => entry.venue_id === hn.id).due_at,
  })
  const approvals = await Promise.all([approveHn(plan), approveHn(next)])
  assert.equal(approvals.filter(answer => answer.status === 200).length, 1, JSON.stringify(approvals.map(answer => answer.body.code)))
  assert.equal(approvals.find(answer => answer.status !== 200).body.code, 'held')
  const prepared = approvals.find(answer => answer.status === 200).body.result
  assert.equal(prepared.attestation_required, true)
  const posted = await app.action('hn-member', 'stump.handoffs.check_link', {
    action: 'record', handoff_id: prepared.id, url: 'https://news.ycombinator.com/item?id=123',
  })
  assert.equal(posted.body.code, 'attestation_required')
  const refused = approvals[0].status === 200 ? next : plan
  const refreshed = await act(TOOL, { action: 'get', plan_id: refused.id })
  const oldProposal = refused.handoffs.find(entry => entry.venue_id === hn.id)
  const updatedProposal = refreshed.handoffs.find(entry => entry.venue_id === hn.id)
  if (updatedProposal.blocked) assert.match(updatedProposal.blocked, /whole company, and this week is full/)
  else assert.ok(Date.parse(updatedProposal.due_at) > Date.parse(oldProposal.due_at))

  const isolated = await stump()
  t.after(() => isolated.stop())
  await isolated.owner()
  assert.equal((await isolated.action('owner', TOOL, { action: 'get', plan_id: plan.id })).body.code, 'not_found')
  assert.deepEqual((await isolated.action('owner', TOOL, { action: 'list' })).body.result.items, [])
})
