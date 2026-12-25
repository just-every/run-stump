import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { wallTime as spoken } from '../../src/stump/publish/time.ts'
import { stump, wallTime } from './instance.mjs'

// X's OAuth 2.0 token, users and posts endpoints and Vane's annotation door at the network edge, in their published shapes.
const USER = { id: '1500000000000000001', username: 'synthetic_co', name: 'Synthetic Co', public_metrics: { followers_count: 2400, following_count: 3, tweet_count: 9, listed_count: 0 } }
const x = { issued: new Set(), revoked: new Set(), posts: new Map(), deleted: [], refuse: false, limit: false, lose: false, down: false, behind: null, renews: true, opened: [], next: 1900000000000000001n, user: USER, users: new Map() }
const VANE = 'https://vane.synthetic-stump.example', annotations = []
async function network(request) {
  const url = new URL(request.url)
  if (url.origin === VANE && url.pathname === '/api/vane/annotations') { annotations.push(await request.json()); return Response.json({ accepted: true }, { status: 201 }) }
  if (url.origin !== 'https://api.x.com') return null
  if (url.pathname === '/2/oauth2/token') {
    const form = new URLSearchParams(await request.text())
    if (!request.headers.get('authorization')?.startsWith('Basic ') || !form.get('code_verifier')) return Response.json({ error: 'invalid_request' }, { status: 400 })
    // Each token belongs to the X user who consented when it was issued.
    const token = randomBytes(16).toString('hex'); x.issued.add(token); x.users.set(token, x.user)
    return Response.json({ token_type: 'bearer', expires_in: 7200, access_token: token, ...(x.renews ? { refresh_token: randomBytes(16).toString('hex') } : {}), scope: 'tweet.read tweet.write users.read offline.access media.write' })
  }
  if (url.pathname === '/2/oauth2/revoke') { x.revoked.add(new URLSearchParams(await request.text()).get('token')); return Response.json({ revoked: true }) }
  if (!x.issued.has(request.headers.get('authorization')?.slice(7))) return Response.json({ title: 'Unauthorized', status: 401 }, { status: 401 })
  if (url.pathname === '/2/users/me') return Response.json({ data: x.users.get(request.headers.get('authorization').slice(7)) })
  if (url.pathname === '/2/tweets' && request.method === 'POST') {
    // X refuses an access token the account's person revoked with a 401.
    if (x.refuse) return Response.json({ title: 'Unauthorized', type: 'about:blank', status: 401, detail: 'Unauthorized' }, { status: 401 })
    // X's rate limit answers 429 with the window's reset time.
    if (x.limit) return Response.json({ title: 'Too Many Requests', type: 'about:blank', status: 429, detail: 'Too Many Requests' }, { status: 429, headers: { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 900) } })
    const { text } = await request.json(), id = String(x.next++)
    x.posts.set(id, { id, text, author_id: USER.id, created_at: new Date().toISOString(), edit_history_tweet_ids: [id] })
    if (x.lose) return Response.json({ title: 'Service Unavailable', status: 503 }, { status: 503 })
    return Response.json({ data: { id, text, edit_history_tweet_ids: [id] } }, { status: 201 })
  }
  if (url.pathname === `/2/users/${USER.id}/tweets`) {
    if (x.down) return Response.json({ title: 'Service Unavailable', status: 503 }, { status: 503 })
    const data = [...x.posts.values()].filter(post => post.created_at >= url.searchParams.get('start_time') && post.id !== x.behind).reverse()
    return Response.json({ ...(data.length ? { data, includes: { users: [USER] } } : {}), meta: { result_count: data.length } })
  }
  const read = /^\/2\/tweets\/(\d+)$/.exec(url.pathname)
  if (read && request.method === 'DELETE' && x.posts.delete(read[1])) { x.deleted.push(read[1]); return Response.json({ data: { deleted: true } }) }
  if (read) x.opened.push(read[1])
  if (read && x.posts.has(read[1])) return Response.json({ data: x.posts.get(read[1]), includes: { users: [USER] } })
  return Response.json({ title: 'Not Found Error', status: 404 }, { status: 404 })
}

let app
before(async () => { app = await stump({ edge: network, restartable: true }) })
after(() => app?.stop())

test('the company connects its X account through its own app, owned by the company, with no secret ever answered back', async () => {
  await app.owner()
  const secret = randomBytes(20).toString('hex')
  const set = await app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: secret })
  assert.equal(set.status, 200); assert.equal(set.body.result.app.state, 'connected')
  assert.ok(!JSON.stringify(set.body).includes(secret) && !JSON.stringify(set.body).includes('synthetic-client-id'))

  const editor = app.email('editor')
  await app.action('owner', 'stump.team.manage', { action: 'invite', email: editor, display_name: 'Synthetic Editor', role: 'editor', connection: 'employee' })
  assert.equal(await app.signIn('editor', editor), 303)
  assert.equal((await app.action('editor', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })).status, 403, 'only owners and admins connect company accounts')

  const started = await app.action('owner', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })
  const consent = new URL(started.body.result.consent_url)
  assert.equal(consent.origin + consent.pathname, 'https://x.com/i/oauth2/authorize'); assert.equal(consent.searchParams.get('code_challenge_method'), 'S256')
  const state = consent.searchParams.get('state')
  // X sends the person's browser back to the callback; the server finishes the consent, and only for the person who asked for it.
  const callback = `/app/connected/x?${new URLSearchParams({ state, code: 'synthetic-code' })}`
  const stolen = await app.request('editor', callback)
  assert.equal(stolen.status, 303); assert.equal(new URL(stolen.headers.get('location'), app.origin).searchParams.get('refused'), 'consent_not_yours')
  const back = await app.request('owner', callback)
  assert.equal(back.status, 303)
  const landed = new URL(back.headers.get('location'), app.origin)
  assert.equal(landed.pathname, '/app/connected/x'); assert.ok(!landed.searchParams.has('code'))
  const shown = await app.action('owner', 'stump.accounts.connect', { action: 'list', connection_id: landed.searchParams.get('connection') })
  assert.equal(shown.body.result.connection.outcome.ok, true)
  const account = shown.body.result.items.find(item => item.id === shown.body.result.connection.outcome.account_id)
  assert.equal(account.handle, 'synthetic_co'); assert.equal(account.owner.kind, 'company'); assert.equal(account.state, 'connected')
  assert.equal(account.connected_by, (await app.owner()).id); assert.ok(Date.parse(account.connected_at))
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'complete', state, code: 'synthetic-code' })).body.code, 'consent_used')

  const listed = JSON.stringify((await app.action('editor', 'stump.accounts.connect', { action: 'list', include_unconnected: true })).body)
  assert.ok(listed.includes('synthetic_co') && ![...x.issued].some(token => listed.includes(token)) && !/token|secret|password/i.test(listed))

  // An admin moved to another role while X's consent screen was open no longer connects a company account.
  const editorId = (await app.json('editor', '/app/api/me')).body.person.id, issued = x.issued.size
  const role = async value => assert.equal((await app.action('owner', 'stump.team.manage', { action: 'set_role', person_id: editorId, role: value })).status, 200)
  await role('admin')
  const open = new URL((await app.action('editor', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })).body.result.consent_url).searchParams.get('state')
  await role('editor')
  const late = await app.request('editor', `/app/connected/x?${new URLSearchParams({ state: open, code: 'synthetic-code' })}`)
  const refused = await app.action('editor', 'stump.accounts.connect', { action: 'list', connection_id: new URL(late.headers.get('location'), app.origin).searchParams.get('connection') })
  assert.equal(refused.body.result.connection.outcome.reason, 'company_accounts_need_admin'); assert.equal(x.issued.size, issued, 'nothing is asked of X')

  const off = await app.action('owner', 'stump.accounts.connect', { action: 'disconnect', account_id: account.id })
  assert.equal(off.body.result.account.state, 'disconnected'); assert.equal(off.body.result.revoked, 'revoked'); assert.ok([...x.issued].every(token => x.revoked.has(token)), 'every token X issued for the account is revoked')
})

/** The company's X account, connected through the owner's consent at X. */
async function connectX() {
  const started = await app.action('owner', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })
  const back = await app.request('owner', `/app/connected/x?${new URLSearchParams({ state: new URL(started.body.result.consent_url).searchParams.get('state'), code: 'synthetic-code' })}`)
  const shown = await app.action('owner', 'stump.accounts.connect', { action: 'list', connection_id: new URL(back.headers.get('location'), app.origin).searchParams.get('connection') })
  return shown.body.result.items.find(item => item.id === shown.body.result.connection.outcome.account_id)
}

test('an agent posts to the company X account within the owner\'s dollar limit: Pause holds it, it goes out once, reads back from X and lands on the ledger with its charge', async () => {
  const owner = await app.owner()
  const account = await connectX()
  assert.equal(account.followers, 2400)
  assert.equal((await app.action('owner', 'stump.links.manage', { action: 'set_rules', own_domains: ['example.com'], mediums: { published: 'social', handoff: 'community' } })).status, 200)
  assert.equal((await app.action('owner', 'stump.stack.connect', { action: 'connect', seed: 'vane', origin: VANE, site_id: 'synthetic-site', secret: 'synthetic-stump-vane-secret' })).status, 200)
  assert.equal(account.state, 'connected')
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label: true, operator_bio: true })).status, 200)
  // Agents may post and spend up to a dollar a call on their own; anything larger is blocked.
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }, { id: 'small-spend', class: 'money', do: 'autonomous', max: { amount: 1, currency: 'USD' } }, { id: 'spend', class: 'money', do: 'blocked' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic publisher' })).body
  const product = await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Booking workspace' })
  const campaign = await app.action('owner', 'stump.calendar.plan', { action: 'campaign_create', name: 'Recurring bookings',
    product_id: product.body.result.id, goal: 'Announce recurring bookings', starts_on: '2026-12-01', ends_on: '2026-12-31', utm_campaign: 'recurring-bookings' })
  assert.equal(campaign.status, 200)
  const ownLink = 'https://example.com/changelog?utm_campaign=older-release'
  const text = `Recurring bookings are live: set a pattern once and every visit books itself. ${ownLink} and RFC 5545 https://www.rfc-editor.org/rfc/rfc5545`
  const draft = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x',
    product_id: product.body.result.id, text })).result.structuredContent
  assert.equal((await app.action('owner', 'stump.calendar.plan', { action: 'campaign_add', campaign_id: campaign.body.result.id, member_kind: 'item', member_id: draft.id })).status, 200)

  assert.equal((await app.action('owner', 'stump.calendar.pause', { action: 'pause', scope: 'all' })).status, 200)
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: account.id })).error?.code, 'publishing_paused')
  assert.equal(x.posts.size, 0)
  assert.equal((await app.action('owner', 'stump.calendar.pause', { action: 'resume', scope: 'all' })).status, 200)

  const sent = await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: account.id })
  const decision = sent.result._meta['com.runeditrun/decision']
  assert.equal(decision.disposition, 'autonomous')
  // The public the post reaches is the account's followers; X's price for this one call is counted once.
  assert.deepEqual(decision.classes.find(entry => entry.class === 'external').facts, { measure: 2400, counterparty: 'public' })
  assert.deepEqual(decision.classes.filter(entry => entry.class === 'money').map(entry => entry.facts), [{ measure: 0.2, currency: 'usd', counterparty: 'x' }])
  const posted = sent.result.structuredContent
  assert.equal(posted.outcome, 'posted'); assert.equal(x.posts.size, 1)
  const [id] = x.posts.keys()
  const sentText = x.posts.get(id).text
  assert.match(draft.utm_content, /^[a-z]{16}$/)
  assert.notEqual(draft.utm_content, draft.id)
  assert.equal(sentText, text.replace(ownLink, `https://example.com/changelog?utm_source=x&utm_medium=social&utm_campaign=recurring-bookings&utm_content=${draft.utm_content}`))
  assert.equal(posted.item.network_id, id); assert.equal(posted.item.url, `https://x.com/synthetic_co/status/${id}`)
  const entry = (await app.action('owner', 'stump.ledger.search', { action: 'search', network: 'x' })).body.result.items.find(item => item.network_id === id)
  assert.deepEqual([entry.url, entry.state, entry.text, entry.charge_usd, entry.by, entry.confirmation, entry.route, entry.account_id, entry.person_id],
    [posted.item.url, 'posted', sentText, 0.2, `Synthetic publisher for ${owner.display_name}`, 'network', 'published', account.id, owner.id])
  assert.deepEqual(annotations.map(note => [note.id, note.kind, note.url]), [[`stump-ledger-${entry.id}`, 'campaign', posted.item.url]])
  assert.equal(entry.annotation.status, 'sent')
  assert.equal(entry.campaign, 'recurring-bookings')

  // Six posts with a link cost $1.20, over the limit: blocked before anything reaches X.
  const parts = ['calendar', 'reminders', 'invoices', 'clinics', 'studios', 'tutors'].map(word => `Recurring bookings for ${word} now follow one weekly pattern. https://example.com/changelog/${word}`)
  const thread = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'thread', person_id: owner.id, account_id: account.id, network: 'x', parts })).result.structuredContent
  const blocked = await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: thread.id, account_id: account.id })
  assert.equal(blocked.error?.code, 'policy_blocked'); assert.equal(x.posts.size, 1)

  // X takes a post and loses its answer. Asking again finds that post on the account's own timeline and never sends a second.
  for (const [decision, words] of [['posted', 'Waitlists now fill a cancelled visit.'], ['retry', 'Room changes now reach every guest.']]) {
    const lost = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, network: 'x', text: `${words} https://example.com/changelog` })).result.structuredContent
    const before = x.posts.size
    x.lose = x.down = true
    assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: lost.id, account_id: account.id })).result.structuredContent.outcome, 'uncertain')
    const settle = () => app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: lost.id, decision })
    const early = await settle()
    assert.equal(decision === 'posted' ? early.error.code : early.result.structuredContent.outcome, decision === 'posted' ? 'outcome_unconfirmed' : 'uncertain')
    x.lose = x.down = false
    const [last] = [...x.posts.keys()].slice(-1), up = new Date(Date.now() - 1_000).toISOString()
    x.posts.set(last, { ...x.posts.get(last), created_at: up })
    const { item, already_up } = (await settle()).result.structuredContent
    // It was up all along: the record carries X's time, and a second try says that nothing went out again.
    assert.deepEqual([item.state, item.network_id, x.posts.size, item.posted_at, already_up], ['posted', last, before + 1, up, decision === 'retry' ? true : undefined])
    const record = (await app.action('owner', 'stump.ledger.search', { action: 'search', network: 'x' })).body.result.items.find(row => row.network_id === last)
    assert.deepEqual([record.state, record.charge_usd], ['posted', 0.2])
  }

  // Nothing is sent again while X may still be behind, and the same words by hand under somebody's post do not settle a post that is missing.
  const lost = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, network: 'x', text: 'Rooms now show who booked them.' })).result.structuredContent
  x.lose = true; x.behind = String(x.next)
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: lost.id, account_id: account.id })).result.structuredContent.outcome, 'uncertain')
  x.lose = false
  const up = x.behind, size = x.posts.size, byHand = String(x.next++)
  x.posts.set(byHand, { ...x.posts.get(up), id: byHand, edit_history_tweet_ids: [byHand], referenced_tweets: [{ type: 'replied_to', id }] })
  const settle = decision => app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: lost.id, decision })
  assert.equal((await settle('posted')).error.code, 'outcome_unconfirmed')
  // Without the label an agent cannot send it again, and hears so before the owner is asked.
  const label = async automated_label => assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label, operator_bio: true })).status, 200)
  await label(false)
  assert.equal((await settle('retry')).error.code, 'act_refused')
  await label(true)
  const waiting = (await settle('retry')).result.structuredContent
  assert.deepEqual([waiting.outcome, waiting.item.error.code, x.posts.size], ['uncertain', 'x_not_shown', size + 1])
  x.behind = null
  const settled = (await settle('retry')).result.structuredContent.item
  assert.deepEqual([settled.state, settled.network_id, x.posts.size], ['posted', up, size + 1])

  // The owner fixes the wording of the posts Stump sent, by hand on X, and X gives each a new id. They are still those items' posts:
  // however many there are, looking for a lost one opens none of them, and none stands in the way of settling it.
  for (const words of ['Invoices now carry your logo.', 'Reminders now go out by text.', 'Tutors can share one calendar.']) {
    const more = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, network: 'x', text: words })).result.structuredContent
    assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: more.id, account_id: account.id })).result.structuredContent.outcome, 'posted')
  }
  const sentByStump = [...x.posts.values()].filter(post => post.id !== byHand)
  assert.ok(sentByStump.length > 5)
  const versions = new Map(sentByStump.map(post => {
    const next = String(x.next++)
    x.posts.delete(post.id); x.posts.set(next, { ...post, id: next, text: `${post.text} (corrected)`, edit_history_tweet_ids: [post.id, next] })
    return [post.id, next]
  }))
  const last = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, network: 'x', text: 'Clinics can now set opening hours by season.' })).result.structuredContent
  x.lose = x.down = true; x.behind = String(x.next)
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: last.id, account_id: account.id })).result.structuredContent.outcome, 'uncertain')
  x.lose = x.down = false; x.opened = []
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: last.id, decision: 'posted' })).error.code, 'outcome_unconfirmed')
  assert.deepEqual(x.opened, [])
  x.behind = null
  const found = (await app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: last.id, decision: 'posted' })).result?.structuredContent.item
  assert.equal(found?.state, 'posted')
  assert.deepEqual(x.opened, [found.network_id])
  // A post edited since cannot be settled as another item's either, whichever of its addresses is given.
  const other = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, network: 'x', text: 'Studios can now block out holidays.' })).result.structuredContent
  x.lose = x.down = true
  await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: other.id, account_id: account.id })
  x.lose = x.down = false
  const taken = await app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: other.id, decision: 'posted', url: `https://x.com/synthetic_co/status/${versions.get(up)}` })
  assert.equal(taken.error?.code, 'not_found_at_network')
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'resolve', item_id: other.id, decision: 'retry' })).result.structuredContent.item.state, 'posted')
})

/** The pending approval an agent's held call answers with, and the owner's decision on it. */
const approvalOf = call => call.result?.structuredContent?.approval ?? call.result?._meta?.['com.runeditrun/approval']
async function decide(id, verb) {
  const { approval } = (await app.json('owner', `/agents/api/approvals/${id}`)).body
  return (await app.json('owner', `/agents/api/approvals/${id}/${verb}`, { revision: approval.revision, summary_sha256: approval.summary_sha256 })).body.approval
}
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test('an agent\'s held post goes out only as its approver saw it: words changed while it waits ask again, and an image added after approval sends it back to draft', async () => {
  const owner = await app.owner()
  const account = await connectX()
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label: true, operator_bio: true })).status, 200)
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'publish', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic scheduler' })).body
  const draft = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'Group bookings open on Monday.' })).result.structuredContent

  // A waiting request rests on its own post, account and venue. Work on another draft and new followers leave it waiting.
  const followers = async () => (await app.action('owner', 'stump.accounts.connect', { action: 'list' })).body.result.items.find(item => item.id === account.id).followers
  const grows = async (count, text) => {
    USER.public_metrics.followers_count = count
    const other = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text })).body.result
    assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: other.id, account_id: account.id })).body.result.item.state, 'posted')
    assert.equal(await followers(), count)
  }
  const policy = async rules => assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const write = async text => (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text })).result.structuredContent
  const kept = await write('The reading room has new chairs.'), later = new Date(Date.now() + 2 * 86_400_000).toISOString()
  const ask = async item_id => approvalOf(await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id, account_id: account.id, at: later }))
  const waits = await ask(kept.id)
  await grows(2401, 'The garden gate opens an hour earlier.')
  const edited = await app.mcp(agent.token, 'stump.drafts.revise', { action: 'save', item_id: (await write('Parking is free on Sundays.')).id, text: 'Parking is free on Sundays and holidays.' })
  assert.equal(edited.result.structuredContent.revision, 2)
  assert.equal((await decide(waits.id, 'approve')).state, 'executed')
  // Followers count once company policy answers their number otherwise.
  await policy([...rules, { id: 'large', class: 'external', counterparty: 'public', do: 'approval', approver: ['role:owner'], wait: 'P1D', max: 3000 }])
  const crossed = await ask((await write('Museum tours now run twice a day.')).id)
  await grows(3001, 'Lost umbrellas wait at the front desk.')
  assert.equal((await decide(crossed.id, 'approve')).code, 'approval_evidence_changed')
  USER.public_metrics.followers_count = 2400
  await policy(rules)
  // Its own account connected again is another record than the one the owner read.
  const old = await ask((await write('Choir practice moves to Thursday.')).id)
  await connectX()
  const ended = await decide(old.id, 'approve')
  assert.deepEqual([ended.state, ended.code], ['refused', 'revision_conflict'])
  const posts = x.posts.size

  const asked = approvalOf(await app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: account.id }))
  assert.ok(asked?.id, 'publishing waits for the owner')
  assert.equal((await app.mcp(agent.token, 'stump.drafts.revise', { action: 'save', item_id: draft.id, text: 'Group bookings open on Monday, and every plan is half price.' })).result.structuredContent.revision, 2)
  const stale = await decide(asked.id, 'approve')
  assert.deepEqual([stale.state, stale.code], ['refused', 'revision_conflict'])
  assert.equal(x.posts.size, posts, 'nothing the owner did not see reaches X')

  const at = new Date(Date.now() + 86_400_000).toISOString()
  const held = approvalOf(await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id: draft.id, account_id: account.id, at }))
  assert.equal((await decide(held.id, 'approve')).state, 'executed')
  const scheduled = (await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: draft.id })).body.result
  assert.deepEqual([scheduled.state, scheduled.revision], ['scheduled', 2])
  const attached = (await app.mcp(agent.token, 'stump.items.media', { action: 'attach', item_id: draft.id, file: { name: 'groups.png', type: 'image/png', base64: png }, alt: 'The group booking form.' })).result.structuredContent
  assert.deepEqual([attached.item.state, attached.item.revision, attached.item.scheduled_at], ['draft', 3, null])
  // The answer says the post left the schedule, the time it had and the step that puts it back.
  const { message, next, ...left } = attached.after_save
  assert.deepEqual(left, { item_id: draft.id, from: 'scheduled', to: 'draft', was_scheduled_at: scheduled.scheduled_at, time_zone: scheduled.time_zone })
  assert.match(message, /draft/)
  assert.match(next, /stump\.items\.schedule/)
})

test('a schedule approval shows the resolved time and refuses a changed account time zone', async () => {
  await app.owner()
  const setApp = await app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: randomBytes(20).toString('hex') })
  assert.equal(setApp.status, 200)
  const { id: account_id } = await connectX()
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id, automated_label: true, operator_bio: true })).status, 200)
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'publish', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic time approver test' })).body
  const draft = (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', format: 'post', network: 'x', text: 'The evening class starts in the smaller room.' })).result.structuredContent
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const request = { action: 'schedule', item_id: draft.id, account_id, at: `${day}T16:00`, expected_revision: draft.revision }
  const zone = async time_zone => assert.equal((await app.action('owner', 'stump.calendar.plan', { action: 'set_slots', account_id, time_zone, slots: [] })).status, 200)
  const read = async () => (await app.mcp(agent.token, 'stump.drafts.revise', { action: 'get', item_id: draft.id })).result.structuredContent
  const requestApproval = async () => {
    const pending = approvalOf(await app.mcp(agent.token, 'stump.items.schedule', request))
    assert.ok(pending?.id)
    return (await app.json('owner', `/agents/api/approvals/${pending.id}`)).body.approval
  }

  await zone('UTC')
  const original = await requestApproval()
  assert.ok(original.summary.items[0].includes(wallTime(`${day}T16:00:00.000Z`, 'UTC')))
  await zone('Asia/Tokyo')
  const stale = await decide(original.id, 'approve')
  assert.deepEqual([stale.state, stale.code], ['refused', 'approval_evidence_changed'])
  const untouched = await read()
  assert.deepEqual([untouched.id, untouched.revision, untouched.state, untouched.scheduled_at], [draft.id, draft.revision, 'draft', null])

  const fresh = await requestApproval()
  const resolved = `${day}T07:00:00.000Z`
  assert.ok(fresh.summary.items[0].includes(wallTime(resolved, 'Asia/Tokyo')))
  const posts = x.posts.size
  assert.equal((await decide(fresh.id, 'approve')).state, 'executed')
  const scheduled = await read()
  assert.deepEqual([scheduled.id, scheduled.revision, scheduled.state, scheduled.scheduled_at, scheduled.network_id], [draft.id, draft.revision, 'scheduled', resolved, null])
  assert.equal(x.posts.size, posts)
  // The hour that comes twice when the clocks go back is told apart; no other hour is.
  assert.deepEqual(['00:30', '01:30', '02:30'].map(time => spoken(Date.parse(`2027-10-31T${time}:00Z`), 'Europe/Berlin')),
    ['02:30, the first time that day', '02:30, the second time that day', '03:30'].map(time => `Sun 31 Oct 2027, ${time} (Europe/Berlin)`))
})

test('a key an agent hands over through an approval rests sealed while it waits, and is gone once the owner decides', async () => {
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'keys', class: 'security', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic connector' })).body
  const secret = randomBytes(24).toString('hex')
  const asked = approvalOf(await app.mcp(agent.token, 'stump.stack.connect', { action: 'connect', seed: 'vane', origin: VANE, site_id: 'synthetic-sealed-site', secret }))
  assert.ok(asked?.id, 'the connection waits for the owner')
  const stored = async () => (await app.db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?').bind(asked.id).first()).saved
  assert.ok(!(await stored()).includes(secret), 'the waiting call keeps no key in clear')
  assert.equal((await decide(asked.id, 'approve')).state, 'executed')
  assert.equal((await app.action('owner', 'stump.stack.connect', { action: 'list' })).body.result.items.find(item => item.seed === 'vane')?.state, 'connected')
  const decided = JSON.parse(await stored())
  assert.ok(!JSON.stringify(decided).includes(secret) && decided.sealed === undefined, 'nothing of the key stays with the decided approval')
  // The AI provider's key an agent sets waits sealed the same way.
  const aiKey = randomBytes(24).toString('hex')
  const provider = approvalOf(await app.mcp(agent.token, 'stump.setup.ai', { action: 'set', base_url: 'https://ai.synthetic-stump.example/v1', model: 'synthetic-stump-model', api_key: aiKey }))
  const kept = async () => (await app.db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?').bind(provider.id).first()).saved
  assert.ok(provider?.id && !(await kept()).includes(aiKey), 'the waiting provider change keeps no key in clear')
  assert.equal((await decide(provider.id, 'approve')).state, 'executed')
  assert.ok(!(await kept()).includes(aiKey) && JSON.parse(await kept()).sealed === undefined, 'nothing of the provider key stays with the decided approval')
  assert.equal((await app.action('owner', 'stump.setup.ai', { action: 'clear' })).status, 200)
})

test('X refusing the account\'s token marks it expired, holds its posts with the reconnect step, and only its owner\'s reconnect brings it back', async () => {
  const owner = await app.owner()
  const account = await connectX()
  const later = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'The weekly digest goes out on Friday.' })).body.result
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'schedule', item_id: later.id, account_id: account.id, at: new Date(Date.now() + 86_400_000).toISOString() })).status, 200)
  const now = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'Invoices now follow the booking pattern too.' })).body.result
  x.refuse = true
  const sent = await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: now.id, account_id: account.id })
  x.refuse = false
  assert.equal(sent.body.result.outcome, 'held')
  const step = 'Reconnect @synthetic_co in Settings, Accounts: its access was revoked at the network. Then schedule this post again: it does not go out by itself.'
  assert.deepEqual([sent.body.result.item.state, sent.body.result.item.hold.reason], ['held', step])
  const listed = (await app.action('owner', 'stump.accounts.connect', { action: 'list' })).body.result.items.find(item => item.id === account.id)
  assert.equal(listed.state, 'expired'); assert.match(listed.state_reason, /revoked/); assert.ok(listed.reconnect_url.endsWith(`reconnect=${account.id}`))
  const queued = (await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: later.id })).body.result
  assert.deepEqual([queued.state, queued.hold.reason], ['held', step])
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: now.id, account_id: account.id })).body.code, 'account_not_connected')
  // Somebody else is signed in at X when the owner reconnects: the account stays who it is, and what it held is not theirs.
  x.user = { ...USER, id: '1500000000000000007', username: 'synthetic_other', name: 'Synthetic Other' }
  const { connection_id } = (await app.action('owner', 'stump.accounts.connect', { action: 'reconnect', account_id: account.id })).body.result
  const other = await app.action('owner', 'stump.accounts.connect', { action: 'complete', connection_id, code: 'synthetic-code' })
  x.user = USER
  assert.deepEqual([other.body.code, other.body.expected, other.body.handle], ['different_account', 'synthetic_co', 'synthetic_other'])
  assert.ok([...x.issued].slice(-1).every(token => x.revoked.has(token)), 'the token of the wrong account is given back')
  const same = (await app.action('owner', 'stump.accounts.connect', { action: 'list' })).body.result.items.find(item => item.id === account.id)
  assert.deepEqual([same.handle, same.state, (await app.action('owner', 'stump.items.schedule', { action: 'put_back_preview', account_id: account.id })).body.code], ['synthetic_co', 'expired', 'account_not_connected'])
  const back = await connectX()
  assert.deepEqual([back.id, back.state, back.state_reason], [account.id, 'connected', null])
  // Reconnecting restores nothing by itself: the owner re-queues what they choose.
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: later.id })).body.result.state, 'held')
  // Stump does not read posts on X, so before anybody puts them back it says who looks for ones put up by hand.
  const look = (await app.action('owner', 'stump.items.schedule', { action: 'put_back_preview', account_id: account.id })).body.result
  assert.ok(look.goes_back.some(post => post.item_id === later.id) && look.goes_back.every(post => post.look_first))
  assert.match(look.notes[0], /^Look at @synthetic_co on X first\. Stump does not read its posts there/)
  // Resuming one whose time is still ahead puts it back on that time; it does not go out early.
  const posts = x.posts.size, resumed = (await app.action('owner', 'stump.items.schedule', { action: 'resume', item_id: later.id })).body.result
  assert.deepEqual([resumed.outcome, resumed.item.scheduled_at, x.posts.size], ['scheduled', queued.scheduled_at, posts])

  // The installation key is lost and a new one made: nothing is sent or guessed at, and the account and the app say what to enter again.
  const due = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'Rooms now show their size.' })).body.result
  const before = x.posts.size
  const at = Date.now() + 60_000
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'schedule', item_id: due.id, account_id: account.id, at: new Date(at).toISOString() })).status, 200)
  await app.db.prepare('UPDATE stump_accounts SET token_expires_at=? WHERE id=?').bind(Date.now() - 1000, account.id).run()
  await app.restart(undefined, { INSTALLATION_KEY: randomBytes(32).toString('hex') })
  await app.scheduled(at)
  const unsent = (await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: due.id })).body.result
  assert.deepEqual([unsent.state, unsent.hold.kind, x.posts.size], ['held', 'reconnect', before])
  assert.match(unsent.hold.reason, /no longer has the key .* Then schedule this post again/)
  const accounts = async () => (await app.action('owner', 'stump.accounts.connect', { action: 'list' })).body.result
  const read = async () => { const { items, apps } = await accounts(); return [items.find(item => item.id === account.id).state, apps.find(item => item.network === 'x').state] }
  assert.deepEqual(await read(), ['expired', 'not_created'])
  await app.restart()
  assert.deepEqual(await read(), ['connected', 'connected'], 'the old key brings both back')
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'discard', item_id: due.id })).status, 200)

  // Access that nothing renews: a post for after its end says so, and once it ends the account stops reading as connected.
  x.renews = false; await connectX(); x.renews = true
  const after = (await app.action('owner', 'stump.items.schedule', { action: 'schedule', item_id: later.id, account_id: account.id, at: new Date(Date.now() + 86_400_000).toISOString() })).body.result.item
  assert.deepEqual([after.state, after.warnings?.[0].code], ['scheduled', 'access_ends_first'])
  await app.db.prepare('UPDATE stump_accounts SET token_expires_at=? WHERE id=?').bind(Date.now() - 1000, account.id).run()
  await app.scheduled(Date.now())
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'list' })).body.result.items.find(item => item.id === account.id).state, 'expired')
  assert.equal((await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: later.id })).body.result.state, 'scheduled')
  await connectX()

  // An account an import brought knows only its name. Posts wait on it, so nobody signed in as someone else takes its place.
  await app.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,state,created_at,updated_at) VALUES('buf_other','x','other_co','Other','company','expired',1,1)").run()
  const wrong = (await app.action('owner', 'stump.accounts.connect', { action: 'reconnect', account_id: 'buf_other' })).body.result
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'complete', connection_id: wrong.connection_id, code: 'synthetic-code' })).body.code, 'different_account')
  // The same account renamed since is let in once its owner names the handle it has now, and only that one.
  x.user = { ...USER, id: '1500000000000000009', username: 'new_other_co' }
  const renamed = async handle => {
    const started = (await app.action('owner', 'stump.accounts.connect', { action: 'reconnect', account_id: 'buf_other', ...(handle ? { handle } : {}) })).body.result
    return (await app.action('owner', 'stump.accounts.connect', { action: 'complete', connection_id: started.connection_id, code: 'synthetic-code' })).body
  }
  assert.deepEqual([(await renamed()).may_name_handle, (await renamed('someone_else')).code], [true, 'different_account'])
  const back2 = (await renamed('@New_Other_Co')).result.account
  assert.deepEqual([back2.id, back2.handle, back2.state], ['buf_other', 'new_other_co', 'connected'])
  x.user = USER
  await app.db.prepare("DELETE FROM stump_accounts WHERE id='buf_other'").run()
})

test('a LinkedIn profile comes back only as the person it was, under an imported name and after the company changed its app', async t => {
  let member = { sub: 'member-1', name: 'Ines Tallow' }
  const own = await stump({ edge: async request => {
    const { href, pathname } = new URL(request.url)
    if (href === 'https://www.linkedin.com/oauth/v2/accessToken') return Response.json({ access_token: randomBytes(16).toString('hex'), expires_in: 5_184_000, scope: 'openid profile w_member_social' })
    return pathname === '/v2/userinfo' ? Response.json(member) : null
  } })
  t.after(() => own.stop())
  const me = await own.owner(), connect = async args => (await own.action('owner', 'stump.accounts.connect', args)).body
  const keys = async client_id => assert.equal((await own.action('owner', 'stump.setup.apps', { action: 'set', network: 'linkedin', client_id, client_secret: randomBytes(20).toString('hex') })).status, 200)
  const signIn = async (args = {}) => connect({ action: 'complete', connection_id: (await connect({ action: 'reconnect', account_id: 'buf_ines', ...args })).result.connection_id, code: 'synthetic-code' })
  await keys('first-app')
  await own.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,owner_person_id,state,created_at,updated_at) VALUES('buf_ines','linkedin','Inès Tallow','Inès Tallow','person',?,'expired',1,1)").bind(me.id).run()
  // Stump knows only the name Buffer had, and a colleague's profile is open in the browser.
  member = { sub: 'member-2', name: 'Tom Reed' }
  assert.deepEqual([(await signIn()).code, (await signIn()).may_name_handle], ['different_account', true])
  member = { sub: 'member-1', name: 'Ines M. Tallow' }
  assert.equal((await signIn()).result.account.id, 'buf_ines')
  // From now on the member decides, not the name.
  member = { sub: 'member-3', name: 'Ines Tallow' }
  assert.equal((await signIn()).code, 'different_account')
  // LinkedIn numbers the same member anew for another app, so after new keys the name decides once.
  await keys('second-app')
  member = { sub: 'member-9', name: 'Tom Reed' }
  assert.equal((await signIn()).code, 'different_account')
  member = { sub: 'member-1-again', name: 'Ines Tallow' }
  assert.equal((await signIn()).result.account.id, 'buf_ines')
  // Somebody whose name changed as well says so, and Connect finds the account that waits as Reconnect does.
  await keys('third-app')
  member = { sub: 'member-1-third', name: 'Ines Rowe' }
  assert.deepEqual([(await signIn()).may_name_handle, (await signIn({ handle: 'Ines Rowe' })).result.account.id], [true, 'buf_ines'])
  const add = async () => (await connect({ action: 'complete', connection_id: (await connect({ action: 'start', network: 'linkedin', owner: 'me' })).result.connection_id, code: 'synthetic-code' })).result.account.id
  // A new secret of the same app changes no member's number, so somebody of a like name is not them, and they are, whatever their name.
  await keys('third-app')
  member = { sub: 'member-4', name: 'Ines Rowe Marsh' }
  assert.equal((await signIn()).code, 'different_account')
  member = { sub: 'member-1-third', name: 'Ines Marsh' }
  assert.equal((await signIn()).result.account.id, 'buf_ines')
  // After another app, Connect takes no account that still works, and one whose sign-in ended only under the same full name.
  await keys('fourth-app')
  member = { sub: 'member-4', name: 'Ines Marsh Rowe' }
  const like = await add(); assert.notEqual(like, 'buf_ines')
  // Of the same name in full, she is most likely the one already here: she is sent to Reconnect, and no second account takes her sign-in.
  member = { sub: 'member-1-fourth', name: 'Ines Marsh' }
  const twin = await connect({ action: 'complete', connection_id: (await connect({ action: 'start', network: 'linkedin', owner: 'me' })).result.connection_id, code: 'synthetic-code' })
  assert.deepEqual([twin.code, twin.account_id], ['conflict', 'buf_ines']); assert.match(twin.reason, /Reconnect that account/)
  await own.db.prepare("UPDATE stump_accounts SET state='expired' WHERE id='buf_ines'").run()
  member = { sub: 'member-5', name: 'Ines Marsh Tallow' }
  assert.ok(![like, 'buf_ines'].includes(await add()))
  member = { sub: 'member-1-fourth', name: 'Ines Marsh' }
  assert.equal(await add(), 'buf_ines')
  // Nobody has signed in to these two yet. Connect takes the one of exactly that name, and for a like name it asks which person is meant.
  for (const [id, name] of [['buf_ada', 'Ada Marsh'], ['buf_ada_rowe', 'Ada Marsh Rowe']])
    await own.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,owner_person_id,state,created_at,updated_at) VALUES(?,'linkedin',?,?,'person',?,'expired',1,1)").bind(id, name, name, me.id).run()
  member = { sub: 'member-6', name: 'Ada Marsh' }
  assert.equal(await add(), 'buf_ada')
  member = { sub: 'member-7', name: 'Ada Rowe' }
  const which = await connect({ action: 'complete', connection_id: (await connect({ action: 'start', network: 'linkedin', owner: 'me' })).result.connection_id, code: 'synthetic-code' })
  assert.deepEqual([which.code, which.account_id], ['conflict', 'buf_ada_rowe']); assert.match(which.reason, /press Sign in beside Ada Marsh Rowe/)
  assert.equal((await signIn({ account_id: 'buf_ada_rowe' })).result.account.id, 'buf_ada_rowe')
  // An import files a person's profile under the company. Connected as "Mine", or where two have the name, it is asked about too, and Sign in beside it still works.
  for (const [id, name] of [['buf_cy', 'Cy Dorn'], ['buf_di_1', 'Di Eck'], ['buf_di_2', 'Di Eck']])
    await own.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,owner_person_id,state,created_at,updated_at) VALUES(?,'linkedin',?,?,'company',NULL,'expired',1,1)").bind(id, name, name).run()
  for (const [sub, name, owner, id] of [['member-8', 'Cy Dorn', 'me', 'buf_cy'], ['member-9', 'Di Eck', 'company', 'buf_di_1']]) {
    member = { sub, name }
    const asked = await connect({ action: 'complete', connection_id: (await connect({ action: 'start', network: 'linkedin', owner })).result.connection_id, code: 'synthetic-code' })
    assert.deepEqual([asked.code, asked.account_id], ['conflict', id])
    assert.equal((await signIn({ account_id: id })).result.account.id, id)
  }
  // A colleague who may not sign in for the company is told who can, and gets no second account that would leave the imported one without its sign-in.
  await own.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,owner_person_id,state,created_at,updated_at) VALUES('buf_eva','linkedin','Eva Lind','Eva Lind','company',NULL,'expired',1,1)").run()
  const email = own.email('editor')
  await own.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Eva Lind', role: 'editor', connection: 'employee' })
  assert.equal(await own.signIn('editor', email), 303)
  member = { sub: 'member-10', name: 'Eva Lind' }
  const hers = async args => (await own.action('editor', 'stump.accounts.connect', args)).body
  const told = await hers({ action: 'complete', connection_id: (await hers({ action: 'start', network: 'linkedin', owner: 'me' })).result.connection_id, code: 'synthetic-code' })
  assert.deepEqual([told.code, told.account_id], ['conflict', 'buf_eva']); assert.match(told.reason, /ask an owner or admin to press Sign in beside Eva Lind/)
  assert.equal((await signIn({ account_id: 'buf_eva' })).result.account.id, 'buf_eva')
})

test('removing a post the company\'s account made deletes it at the network and keeps the entry on the record, unless the entry is under legal hold', async () => {
  const owner = await app.owner()
  const account = await connectX()
  // A held entry keeps its post: the delete is refused and nothing reaches the network.
  const kept = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'Term bookings are under review.' })).body.result
  const out = (await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: kept.id, account_id: account.id })).body.result.item
  const held = (await app.action('owner', 'stump.ledger.search', { action: 'search', network: 'x' })).body.result.items.find(row => row.network_id === out.network_id)
  assert.equal((await app.action('owner', 'stump.ledger.correct', { action: 'legal_hold', entry_id: held.id, reason: 'Dispute on file' })).status, 200)
  const refused = await app.action('owner', 'stump.ledger.correct', { action: 'mark_removed', entry_id: held.id, reason: 'Posted too early' })
  assert.deepEqual([refused.status, refused.body.legal_hold], [409, 'Dispute on file'])
  assert.ok(!x.deleted.includes(out.network_id)); assert.equal((await app.action('owner', 'stump.ledger.search', { action: 'get', entry_id: held.id })).body.result.state, 'posted')
  const item = (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text: 'Clinics can now book a whole term of rooms at once, in one step from the calendar page.' })).body.result
  const posted = (await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: item.id, account_id: account.id })).body.result.item
  const entry = (await app.action('owner', 'stump.ledger.search', { action: 'search', network: 'x' })).body.result.items.find(row => row.network_id === posted.network_id)
  const removed = (await app.action('owner', 'stump.ledger.correct', { action: 'mark_removed', entry_id: entry.id, reason: 'Posted before the feature shipped' })).body.result
  assert.deepEqual([removed.state, removed.removal.reason, removed.removal.network_delete.outcome], ['removed', 'Posted before the feature shipped', 'deleted'])
  assert.ok(x.deleted.includes(posted.network_id)); assert.ok(!x.posts.has(posted.network_id))
  // The corrected version of the removed post goes out; one of a post that is still up is held as a near repeat of it.
  const correct = async text => (await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, account_id: account.id, network: 'x', text })).body.result
  const corrected = await correct('Clinics can now book a whole month of rooms at once, in one step from the calendar page.')
  assert.deepEqual([corrected.state, corrected.hold], ['draft', null])
  const live = await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: corrected.id, account_id: account.id })
  assert.deepEqual([live.status, live.body.result.item.state], [200, 'posted'])
  assert.equal((await correct('Clinics can now book a whole week of rooms at once, in one step from the calendar page.')).hold?.reason, 'near_duplicate')
  // A send nobody has settled may still be up: recording a removal for it does not free its words.
  const lost = await correct('The front desk screen now prints the day list of visitors for every building.')
  x.lose = x.down = true
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: lost.id, account_id: account.id })).body.result.outcome, 'uncertain')
  x.lose = x.down = false
  const unsettled = (await app.action('owner', 'stump.ledger.search', { action: 'search', network: 'x' })).body.result.items.find(row => row.item_id === lost.id)
  assert.equal(unsettled.state, 'uncertain')
  assert.equal((await app.action('owner', 'stump.ledger.correct', { action: 'mark_removed', entry_id: unsettled.id, reason: 'Not seen' })).body.result.state, 'removed')
  assert.equal((await correct('The front desk screen now prints the day list of visitors for each building.')).hold?.reason, 'near_duplicate')
})

test('removing a person disconnects their own X account at X and returns their posts waiting on a rate limit to draft', async () => {
  await app.owner()
  const email = app.email('leaver')
  const leaver = (await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Leaver', role: 'editor', connection: 'employee' })).body.result
  assert.equal(await app.signIn('leaver', email), 303)
  x.user = { ...USER, id: '1500000000000000002', username: 'synthetic_leaver', name: 'Synthetic Leaver' }
  const issuedBefore = new Set(x.issued)
  const started = await app.action('leaver', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'me' })
  const back = await app.request('leaver', `/app/connected/x?${new URLSearchParams({ state: new URL(started.body.result.consent_url).searchParams.get('state'), code: 'synthetic-code' })}`)
  x.user = USER
  const shown = (await app.action('leaver', 'stump.accounts.connect', { action: 'list', connection_id: new URL(back.headers.get('location'), app.origin).searchParams.get('connection') })).body.result
  const account = shown.items.find(item => item.id === shown.connection.outcome.account_id)
  assert.deepEqual([account.owner.kind, account.handle], ['person', 'synthetic_leaver'])

  const item = (await app.action('leaver', 'stump.drafts.write', { action: 'create', format: 'post', person_id: leaver.id, account_id: account.id, network: 'x', text: 'Booking a whole term at once is live.' })).body.result
  x.limit = true
  const sent = await app.action('leaver', 'stump.items.schedule', { action: 'publish', item_id: item.id, account_id: account.id })
  x.limit = false
  assert.deepEqual([sent.body.result.item.state, sent.body.result.item.hold.kind], ['held', 'rate_limit'])

  const posts = x.posts.size
  const removed = (await app.action('owner', 'stump.team.manage', { action: 'remove', person_id: leaver.id })).body.result
  assert.ok(removed.unscheduled_items.includes(item.id))
  assert.deepEqual(removed.disconnected_accounts.map(entry => [entry.account_id, entry.revoked]), [[account.id, 'revoked']])
  const theirs = [...x.issued].filter(token => !issuedBefore.has(token))
  assert.ok(theirs.length && theirs.every(token => x.revoked.has(token)), 'every token X issued for their account is revoked')
  const after = (await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: item.id })).body.result
  assert.deepEqual([after.state, after.hold], ['draft', null])
  const listed = (await app.action('owner', 'stump.accounts.connect', { action: 'list', include_unconnected: true })).body.result.items.find(entry => entry.id === account.id)
  assert.deepEqual([listed.state, listed.owner.kind], ['disconnected', 'person'])
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'publish', item_id: item.id, account_id: account.id })).status >= 400, true)
  assert.equal(x.posts.size, posts)
})

test('company account sign-off follows the ordered path for the exact draft revision through the app and MCP', async () => {
  const ok = result => { assert.equal(result.status, 200, result.body?.code); return result.body.result }
  await app.owner()
  ok(await app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: randomBytes(20).toString('hex') }))
  const account = await connectX()
  ok(await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label: true, operator_bio: true }))
  let other
  x.user = { ...USER, id: '1500000000000000003', username: 'synthetic_other', name: 'Synthetic Other' }
  try { other = await connectX() } finally { x.user = USER }
  ok(await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: other.id, automated_label: true, operator_bio: true }))
  const people = {}
  for (const [label, role] of [['writer', 'contributor'], ['reviewer', 'editor'], ['second-reviewer', 'editor']]) {
    const email = app.email(label)
    people[label] = ok(await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: label, role, connection: 'employee' }))
    assert.equal(await app.signIn(label, email), 303)
  }
  const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }], spend: { none: true } }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const agent = async who => {
    const issued = await app.json(who, '/app/api/agent-credentials', { name: 'Sign-off test agent' })
    assert.equal(issued.status, 201)
    return issued.body
  }
  const editorAgent = await agent('reviewer'), ownerAgent = await agent('owner'), writerAgent = await agent('writer')
  const revise = (who, args) => app.action(who, 'stump.drafts.revise', args)
  const reviseAgent = (client, args) => app.mcp(client.token, 'stump.drafts.revise', args)
  const schedule = (who, args) => app.action(who, 'stump.items.schedule', args)
  const scheduleAgent = args => app.mcp(editorAgent.token, 'stump.items.schedule', args)
  const configure = (who, steps) => app.action(who, 'stump.team.signoff', { action: 'set', account_id: account.id, steps })
  const steps = [{ person_ids: [people.reviewer.id, people['second-reviewer'].id], mode: 'all' }, { role: 'owner', mode: 'one' }]
  assert.equal((await configure('reviewer', steps)).body.code, 'forbidden')
  assert.equal((await app.mcp(ownerAgent.token, 'stump.team.signoff', { action: 'set', account_id: account.id, steps })).error.code, 'self_escalation')
  ok(await configure('owner', steps))
  const path = { action: 'get', account_id: account.id }
  assert.deepEqual((await app.mcp(editorAgent.token, 'stump.team.signoff', path)).result.structuredContent, ok(await app.action('owner', 'stump.team.signoff', path)))
  assert.equal((await app.mcp(writerAgent.token, 'stump.team.signoff', path)).error.code, 'forbidden')
  const own = (await app.mcp(editorAgent.token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: account.id, text: 'Our book exchange returns in March.' })).result.structuredContent
  const review = (await reviseAgent(editorAgent, { action: 'submit', item_id: own.id, revision: own.revision })).result.structuredContent
  assert.equal(review.may_sign, false)
  const self = { action: 'sign_off', item_id: own.id, revision: own.revision, review_id: review.review_id, step: 1 }
  assert.equal((await reviseAgent(editorAgent, self)).error.code, 'self_escalation')
  assert.deepEqual(ok(await revise('reviewer', self)).remaining, ['second-reviewer'])

  const make = async (who, account_id, text) => ok(await app.action(who, 'stump.drafts.write', { action: 'create', format: 'post', account_id, text }))
  const draft = await make('writer', account.id, 'The new reading room opens on Saturday.')
  const item_id = draft.id
  const when = new Date(Date.now() + 86_400_000).toISOString(), timing = { action: 'schedule', item_id, account_id: account.id, at: when }
  const updated = ok(await revise('writer', { action: 'save', item_id, expected_revision: 1, text: 'The new reading room opens on Sunday.' }))
  assert.equal(updated.revision, 2)
  const submission = { action: 'submit', item_id, revision: 2 }
  const submitted = ok(await revise('writer', submission))
  assert.equal(submitted.state, 'pending')
  assert.equal((await reviseAgent(writerAgent, submission)).result.structuredContent.review_id, submitted.review_id)
  const decision = { action: 'sign_off', item_id, revision: 2, review_id: submitted.review_id, step: 1 }
  assert.equal((await revise('owner', decision)).body.code, 'signoff_out_of_order')
  assert.equal((await reviseAgent(ownerAgent, { ...decision, step: 2 })).error.code, 'signoff_out_of_order')
  assert.equal((await schedule('writer', timing)).body.code, 'forbidden')
  assert.equal((await app.mcp(writerAgent.token, 'stump.items.schedule', timing)).error.code, 'forbidden')
  assert.equal((await schedule('reviewer', timing)).body.code, 'signoff_required')
  assert.equal((await scheduleAgent(timing)).error.code, 'signoff_required')

  const first = (await reviseAgent(editorAgent, decision)).result.structuredContent
  assert.equal(first.next_step, 1)
  assert.deepEqual(first.remaining, ['second-reviewer'])
  assert.equal((await scheduleAgent(timing)).error.code, 'signoff_required')
  assert.equal(ok(await revise('second-reviewer', decision)).next_step, 2)
  assert.equal(ok(await revise('owner', { ...decision, step: 2 })).state, 'approved')
  const scheduled = (await scheduleAgent(timing)).result.structuredContent.item
  assert.equal(scheduled.state, 'scheduled')
  assert.ok(scheduled.history.some(entry => entry.reason === 'signed off revision 2, step 1' && entry.agent_id === editorAgent.client_id))

  const newer = ok(await revise('writer', { action: 'save', item_id, expected_revision: 2, text: 'Please enter the reading room through the courtyard on Sunday.' }))
  assert.equal(newer.revision, 3)
  assert.equal(newer.state, 'draft')
  assert.equal(newer.scheduled_at, null)
  assert.equal(ok(await revise('writer', { action: 'review', item_id })).state, 'unsubmitted')
  assert.equal((await reviseAgent(ownerAgent, { ...decision, step: 2 })).error.code, 'revision_conflict')
  assert.equal((await schedule('reviewer', timing)).body.code, 'signoff_required')
  const posts = x.posts.size
  assert.equal((await scheduleAgent({ action: 'publish', item_id })).error.code, 'signoff_required')
  assert.equal(x.posts.size, posts)

  const uncovered = await make('reviewer', other.id, 'The garden gate closes at dusk.')
  const free = ok(await schedule('reviewer', { ...timing, item_id: uncovered.id, account_id: other.id })).item
  assert.equal(free.state, 'scheduled')
  assert.ok(free.history.some(entry => /no sign-off path/.test(entry.reason)))
  assert.equal((await scheduleAgent({ ...timing, item_id: uncovered.id, account_id: other.id })).result.structuredContent.item.state, 'scheduled')
  // Whoever is about to ask for sign-off here reads first that the planned post would be held at its time.
  const before = ok(await app.action('owner', 'stump.team.signoff', { action: 'get', account_id: other.id }))
  assert.deepEqual([before.scheduled, /^One post already stands .* hold it at its time/.test(before.note)], [1, true])

  const round = ok(await revise('writer', { ...submission, revision: 3 }))
  const returned = ok(await revise('reviewer', { ...decision, action: 'request_changes', revision: 3, review_id: round.review_id, comment: 'Name the accessible entrance.' }))
  assert.equal(returned.state, 'returned')
  assert.equal(ok(await revise('writer', { action: 'review', item_id })).comment, 'Name the accessible entrance.')
  assert.equal((await scheduleAgent(timing)).error.code, 'signoff_required')
  ok(await configure('owner', []))
  assert.equal(ok(await schedule('reviewer', timing)).item.state, 'scheduled')
})

// An agent's post goes out only under that agent's authority and the company's per-day limits as they stand when it is sent.
// Each case runs its own Stump with a company X account of `followers`, X faked at the edge, and one agent credential.
async function agentCompany(t, followers, rules, clock) {
  const sent = { attempts: 0, posts: 0, limit: false, limitAt: new Set(), next: 1900000000000000001n }, issued = new Set(), posts = new Map()
  const user = { ...USER, public_metrics: { ...USER.public_metrics, followers_count: followers } }
  async function edge(request) {
    const url = new URL(request.url)
    if (url.origin !== 'https://api.x.com') return null
    if (url.pathname === '/2/oauth2/token') { const token = randomBytes(16).toString('hex'); issued.add(token); return Response.json({ token_type: 'bearer', expires_in: 7200, access_token: token, refresh_token: randomBytes(16).toString('hex'), scope: 'tweet.read tweet.write users.read offline.access media.write' }) }
    if (!issued.has(request.headers.get('authorization')?.slice(7))) return Response.json({ title: 'Unauthorized', status: 401 }, { status: 401 })
    if (url.pathname === '/2/users/me') return Response.json({ data: user })
    if (url.pathname === '/2/tweets' && request.method === 'POST') {
      const { text } = await request.json(); sent.attempts++
      if (sent.limit || sent.limitAt.has(sent.attempts)) return Response.json({ title: 'Too Many Requests', status: 429 }, { status: 429, headers: { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 900) } })
      const id = String(sent.next++); sent.posts++; posts.set(id, { id, text, author_id: user.id, created_at: new Date().toISOString(), edit_history_tweet_ids: [id] })
      return Response.json({ data: { id, text, edit_history_tweet_ids: [id] } }, { status: 201 })
    }
    const read = /^\/2\/tweets\/(\d+)$/.exec(url.pathname)
    return read && posts.has(read[1]) ? Response.json({ data: posts.get(read[1]), includes: { users: [user] } }) : Response.json({ title: 'Not Found Error', status: 404 }, { status: 404 })
  }
  const app = await stump({ edge, clock }); t.after(() => app.stop())
  const owner = await app.owner()
  assert.equal((await app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client-id', client_secret: randomBytes(20).toString('hex') })).status, 200)
  const started = await app.action('owner', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' })
  const back = await app.request('owner', `/app/connected/x?${new URLSearchParams({ state: new URL(started.body.result.consent_url).searchParams.get('state'), code: 'synthetic-code' })}`)
  const shown = await app.action('owner', 'stump.accounts.connect', { action: 'list', connection_id: new URL(back.headers.get('location'), app.origin).searchParams.get('connection') })
  const account = shown.body.result.items.find(item => item.id === shown.body.result.connection.outcome.account_id)
  assert.equal((await app.action('owner', 'stump.accounts.connect', { action: 'record_label', account_id: account.id, automated_label: true, operator_bio: true })).status, 200)
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic publisher' })).body
  const draft = async text => (await app.mcp(agent.token, 'stump.drafts.write', { action: 'create', person_id: owner.id, account_id: account.id, network: 'x', ...(Array.isArray(text) ? { format: 'thread', parts: text } : { format: 'post', text }) })).result.structuredContent
  const schedule = async (text, at) => {
    const post = await draft(text)
    const call = await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id: post.id, account_id: account.id, at: new Date(at).toISOString() })
    assert.equal(call.result?.structuredContent?.item?.state ?? call.result?.structuredContent?.state, 'scheduled', JSON.stringify(call.error))
    return post
  }
  const publish = async post => app.mcp(agent.token, 'stump.items.schedule', { action: 'publish', item_id: post.id, account_id: account.id })
  const item = async id => (await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: id })).body.result
  const revoke = async () => {
    assert.equal((await app.json('owner', `/app/api/agent-credentials/${agent.client_id}/revoke`, {})).body.revoked, true)
    assert.equal((await app.mcp(agent.token)).status, 401, 'the door refuses the revoked agent')
  }
  const refusal = async (text, at) => (await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id: (await draft(text)).id, account_id: account.id, at: new Date(at).toISOString() })).error?.code
  return { app, sent, draft, schedule, refusal, publish, item, revoke }
}
const anything = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }]
// Agents may reach 100 of the public a day; past that, blocked. Each X post reaches the account's 60 followers.
const daily = [...anything, { id: 'public-day', class: 'external', counterparty: 'public', do: 'autonomous', max_per_day: 100 }, { id: 'public-past-cap', class: 'external', do: 'blocked' }]
const DAY = 86_400_000, day1 = Date.parse('2027-01-05T09:00:00.000Z')

test('an agent\'s publish-now that met X\'s rate limit, or a post it scheduled, does not go out once the owner revokes that agent', async t => {
  const { app, sent, draft, schedule, publish, item, revoke } = await agentCompany(t, 2400, anything)
  const limited = await draft('Recurring bookings are live for every studio.')
  sent.limit = true
  const answer = (await publish(limited)).result.structuredContent
  sent.limit = false
  assert.deepEqual([answer.outcome, answer.item.hold?.kind, sent.attempts], ['held', 'rate_limit', 1])
  const at = Date.now() + 2 * 3_600_000, queued = await schedule('Group bookings open on Monday.', at)

  await revoke()
  await app.scheduled(at + 60_000)
  assert.deepEqual([sent.attempts, sent.posts], [1, 0], 'nothing more reaches X for the revoked agent')
  for (const id of [limited.id, queued.id]) {
    const after = await item(id)
    assert.deepEqual([after.state, after.hold?.kind, after.hold?.next_attempt_at], ['held', 'agent_revoked', null], 'it waits for a person, with no retry')
  }
})

test('two agent posts admitted on separate days do not both go out over the 100-a-day public limit on the day they are sent', async t => {
  let now = day1
  const { app, sent, schedule, refusal, item } = await agentCompany(t, 60, daily, () => now)
  const at = Date.parse('2027-01-07T12:00:00.000Z')
  const a = await schedule('Recurring bookings are live for every studio.', at)
  now += DAY
  const b = await schedule('Group bookings open on Monday.', at + 5 * 60_000)
  assert.equal(await refusal('Invoices now follow the booking pattern.', at + 10 * 60_000), 'policy_blocked', 'a third 60 admitted the same day is over the limit')
  now = at + 15 * 60_000
  await app.scheduled(now)
  assert.equal(sent.posts, 1, 'one goes out, 60 of the day\'s 100')
  assert.deepEqual([(await item(a.id)).state, (await item(b.id)).state, (await item(b.id)).hold?.kind], ['posted', 'held', 'policy_day_limit'])
})

test('an agent\'s publish-now does not go out over the 100-a-day public limit after a thread it scheduled yesterday went partly out today', async t => {
  let now = day1
  const { app, sent, draft, schedule, publish, item } = await agentCompany(t, 60, daily, () => now)
  const thread = await schedule(['Recurring bookings are live for every studio.', 'Each visit now books itself.'], day1 + DAY + 3 * 3_600_000)
  now = day1 + DAY + 3 * 3_600_000 + 60_000
  sent.limitAt.add(2)
  await app.scheduled(now)
  assert.deepEqual([sent.posts, (await item(thread.id)).hold?.kind], [1, 'rate_limit'], 'its first part goes out today, 60 of the 100, and X rate-limits the second')
  const answer = (await publish(await draft('Group bookings open on Monday.'))).result.structuredContent
  assert.deepEqual([answer.outcome, answer.item.hold?.kind, sent.posts], ['held', 'policy_day_limit', 1])
})

test('a send cut off before the network answered waits for a person, and nothing sends it again by itself', async t => {
  let now = day1
  const { app, sent, schedule, item } = await agentCompany(t, 60, anything, () => now)
  const at = day1 + 3_600_000, post = await schedule('Recurring bookings are live for every studio.', at)
  now = at + 60_000
  // What a Worker that ends while it waits for the answer leaves behind.
  await app.db.prepare("UPDATE stump_items SET state='posting',updated_at=? WHERE id=?").bind(now, post.id).run()
  await app.scheduled(now + 10 * 60_000)
  assert.equal((await item(post.id)).state, 'posting', 'a send still under way is left alone')
  await app.scheduled(now + 40 * 60_000)
  assert.deepEqual([(await item(post.id)).state, sent.attempts], ['uncertain', 0])
})

test('scheduler ticks racing each other and an agent\'s publish-now send each post once and stay within the day\'s limit', async t => {
  let now = day1
  const { app, sent, draft, schedule, publish, item } = await agentCompany(t, 60, daily, () => now)
  const at = Date.parse('2027-01-07T12:00:00.000Z')
  const queued = [await schedule('Recurring bookings are live for every studio.', at)]
  now += DAY
  queued.push(await schedule('Group bookings open on Monday.', at))
  now = at + 60_000
  const c = await draft('Invoices now follow the booking pattern.')
  const [answer] = await Promise.all([publish(c), app.scheduled(now), app.scheduled(now), app.scheduled(now)])
  await app.scheduled(now + 60_000)
  const states = await Promise.all([...queued, c].map(async post => (await item(post.id)).state))
  assert.equal(sent.posts, 1, `one post, 60 of the day's 100, went out: ${JSON.stringify({ states, answer: answer.error ?? answer.result?.structuredContent?.outcome })}`)
  assert.equal(sent.attempts, 1, 'no post is sent twice')
  assert.deepEqual(states.filter(state => state === 'posted').length, 1)
})
