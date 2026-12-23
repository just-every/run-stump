import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const DID = 'did:plc:syntheticstumpgrowth'
const HANDLE = 'growth.synthetic-stump.example'
const PDS = 'https://pds.synthetic-stump.example'
const SOURCE = 'https://growth.synthetic-stump.example/releases/9'
const VANE = 'https://vane.synthetic-stump.example'
const REDIRECT = 'https://unexpected.synthetic-stump.example/record'
const COLLECTION = 'app.bsky.feed.post'
const ACCOUNT = 'stump.accounts.connect'
const SCHEDULE = 'stump.items.schedule'
const DRAFTS = 'stump.drafts.write'
const RELEASE_NOTE = 'The synthetic release adds export previews.'
const access = `synthetic.${Buffer.from(JSON.stringify({ scope: 'com.atproto.appPass' })).toString('base64url')}.token`
const rpcError = (status, error, message) => Response.json({ error, message }, { status })
const address = key => `at://${DID}/${COLLECTION}/${key}`
const web = key => `https://bsky.app/profile/${DID}/post/${key}`

function provider() {
  const state = { records: new Map(), creates: [], reads: [], annotations: [], unexpected: [], send: 'ok', read: 'ok', onRead: null }
  const doc = { id: DID, alsoKnownAs: [`at://${HANDLE}`], service: [{ id: '#atproto_pds', serviceEndpoint: PDS }] }
  return { state, async edge(request) {
    const url = new URL(request.url), endpoint = url.pathname.split('/').at(-1)
    if (request.url === REDIRECT) {
      state.unexpected.push(request.method)
      return rpcError(500, 'UnexpectedRedirect', 'Stump followed the redirect.')
    }
    if (url.origin === VANE && url.pathname === '/api/vane/annotations') {
      state.annotations.push(await request.json())
      return Response.json({ accepted: true }, { status: 201 })
    }
    if (url.origin === 'https://plc.directory' && url.pathname === `/${DID}`) return Response.json(doc)
    if ([PDS, 'https://bsky.social'].includes(url.origin) && endpoint === 'com.atproto.identity.resolveHandle') {
      return Response.json({ did: url.searchParams.get('handle') === HANDLE ? DID : 'did:plc:syntheticdifferentaccount' })
    }
    if (url.origin !== PDS) return null
    switch (endpoint) {
      case 'oauth-protected-resource': return rpcError(404, 'NotFound', 'This synthetic PDS uses app passwords.')
      case 'com.atproto.server.createSession': {
        const body = await request.json()
        assert.deepEqual([request.method, body.identifier, body.password], ['POST', DID, 'synthetic-app-pass'])
        return Response.json({ did: DID, handle: HANDLE, accessJwt: access, refreshJwt: 'synthetic.refresh.token', active: true })
      }
      case 'com.atproto.server.getSession': return Response.json({ did: DID, handle: HANDLE, active: true })
      case 'app.bsky.actor.getProfile': return Response.json({ did: DID, handle: HANDLE, followersCount: 12 })
      case 'com.atproto.repo.createRecord': {
        const body = await request.json()
        assert.deepEqual([request.method, request.headers.get('authorization'), body.repo, body.collection], ['POST', `Bearer ${access}`, DID, COLLECTION])
        assert.match(body.rkey, /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/)
        state.creates.push(body)
        if (state.send === 'revoked') return rpcError(401, 'InvalidToken', 'Access was revoked.')
        if (state.send === 'reject') return rpcError(400, 'InvalidRecord', 'Bluesky rejected this synthetic record.')
        if (state.send === 'redirect') return Response.redirect(REDIRECT, 307)
        if (state.records.has(body.rkey)) return rpcError(400, 'InvalidRecord', 'The record key already exists.')
        const stored = { uri: address(body.rkey), cid: `bafy${'a'.repeat(55)}`, value: body.record }
        state.records.set(body.rkey, stored)
        return state.send === 'lost' ? rpcError(503, 'RateLimitExceeded', 'The gateway lost the network’s answer.') : Response.json({ uri: stored.uri, cid: stored.cid })
      }
      case 'com.atproto.repo.getRecord': {
        const collection = url.searchParams.get('collection'), key = url.searchParams.get('rkey')
        if (collection === 'app.bsky.actor.profile') return rpcError(404, 'RecordNotFound', 'No custom profile.')
        const repo = url.searchParams.get('repo')
        state.reads.push({ repo, collection, key, authorization: request.headers.get('authorization') })
        assert.equal(request.method, 'GET')
        if (state.onRead) await state.onRead()
        if (state.read === 'unavailable') return rpcError(502, 'UpstreamFailure', 'Bad gateway')
        if (state.read === 'redirect') return Response.redirect(REDIRECT, 302)
        const stored = state.records.get(key)
        if (!stored || state.read === 'missing' || (state.read === 'missing-created' && state.creates.at(-1)?.rkey === key)) return rpcError(404, 'RecordNotFound', 'The record is unavailable.')
        if (state.read === 'wrong-uri') return Response.json({ ...stored, uri: stored.uri.replace(DID, 'did:plc:syntheticdifferentaccount') })
        if (state.read === 'wrong-content') return Response.json({ ...stored, value: { ...stored.value, createdAt: '2020-01-01T00:00:00.000Z' } })
        return Response.json(stored)
      }
      default: return null
    }
  } }
}

test('an agent schedules a source-backed Bluesky post, then settles the exact record through MCP with one posted effect', async t => {
  const fake = provider(), { state } = fake
  const app = await stump({ edge: fake.edge })
  t.after(() => app.stop())
  const owner = await app.owner()
  const person = async (tool, args) => {
    const res = await app.action('owner', tool, args)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.result
  }
  const connect = await person(ACCOUNT, { action: 'start', network: 'bluesky', owner: 'me', handle: HANDLE })
  assert.equal(connect.needs, 'app_password')
  const { account } = await person(ACCOUNT, { action: 'complete', connection_id: connect.connection_id, app_password: 'synthetic-app-pass' })
  assert.deepEqual([account.handle, account.owner.person_id, account.state], [HANDLE, owner.id, 'connected'])
  await person('stump.stack.connect', { action: 'connect', seed: 'vane', origin: VANE, site_id: 'synthetic-site', secret: 'synthetic-stump-vane-test-only' })
  const claim = await person('stump.brand.manage', { action: 'claim_create', kind: 'allowed', owner_id: owner.id,
    text: RELEASE_NOTE, proof: { url: SOURCE, text: 'Synthetic release record' }, review_on: '2099-12-31' })
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic growth agent' })).body
  const act = (tool, args) => app.mcp(token, tool, args)
  const result = async (tool, args) => {
    const res = await act(tool, args)
    assert.equal(res.error, null, JSON.stringify(res.error))
    return res.result.structuredContent
  }
  async function policy(block) {
    const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }]
    if (block) rules.push({ id: 'block-class', class: block, do: 'blocked' })
    rules.push({ id: 'human-step', class: 'gated', do: 'blocked' })
    const doc = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules }
    assert.equal((await app.json('owner', '/agents/api/policy', { document: doc }, 'PUT')).status, 200)
  }
  const pause = action => person('stump.calendar.pause', { action, scope: 'account', account_id: account.id })
  const current = id => person('stump.drafts.revise', { action: 'get', item_id: id })
  const draft = text => result(DRAFTS, { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text })
  await policy('external')
  const post = await draft(`${RELEASE_NOTE} ${SOURCE}`)
  assert.equal(post.check.passed, true, JSON.stringify(post.check))
  assert.ok(post.claims_used.includes(claim.id), JSON.stringify(post.check.claims))
  const at = new Date(Date.now() + 60_000).toISOString()
  const scheduled = { action: 'schedule', item_id: post.id, account_id: account.id, at, expected_revision: post.revision }
  assert.equal((await act(SCHEDULE, scheduled)).error?.code, 'policy_blocked')
  assert.equal((await current(post.id)).state, 'draft')
  await policy()
  await pause('pause')
  assert.equal((await result(SCHEDULE, scheduled)).item.state, 'paused')
  await app.scheduled(Date.parse(at))
  assert.equal(state.creates.length, 0)
  await pause('resume')

  state.send = 'lost'
  state.read = 'missing'
  await Promise.all([app.scheduled(Date.parse(at)), app.scheduled(Date.parse(at))])
  assert.equal(state.creates.length, 1)
  const [sent] = state.creates
  assert.deepEqual([sent.record.text, sent.record.createdAt], [post.text, at])
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz'
  const digest = createHash('sha256').update(`stump-${post.id}-${account.id}-r${post.revision}-p0`).digest()
  const tid = [...sent.rkey].reduce((packed, char) => (packed << 5n) | BigInt(alphabet.indexOf(char)), 0n)
  assert.equal(tid, ((BigInt(Date.parse(at)) * 1000n + BigInt(digest.readUInt16BE(0) % 1000)) << 10n) | BigInt(digest.readUInt16BE(2) & 1023))
  const pending = await current(post.id)
  assert.deepEqual([pending.state, pending.hold.owner_id, pending.network_id, state.annotations.length], ['uncertain', owner.id, null, 0])
  assert.deepEqual(state.reads, [{ repo: DID, collection: COLLECTION, key: sent.rkey, authorization: null }])

  const resolve = { action: 'resolve', decision: 'posted', item_id: post.id, expected_revision: post.revision }
  assert.equal((await act(SCHEDULE, { ...resolve, decision: 'retry' })).error?.code, 'outcome_unconfirmed')
  assert.equal((await act(SCHEDULE, { ...resolve, decision: 'not_posted' })).error?.code, 'outcome_unconfirmed')
  assert.equal((await act(SCHEDULE, { ...resolve, expected_revision: post.revision + 1 })).error?.code, 'revision_conflict')
  assert.equal((await act(SCHEDULE, { ...resolve, url: web('3aaaaaaaaaaaa') })).error?.code, 'not_found_at_network')
  assert.equal((await act(SCHEDULE, { ...resolve, url: web(sent.rkey).replace(DID, 'other.synthetic-stump.example') })).error?.code, 'not_found_at_network')
  await pause('pause')
  assert.equal((await act(SCHEDULE, resolve)).error?.code, 'publishing_paused')
  await pause('resume')
  assert.equal((await app.json('owner', '/agents/api/pause', { paused: true })).status, 200)
  assert.equal((await act(SCHEDULE, resolve)).error?.code, 'agents_paused')
  assert.equal((await app.json('owner', '/agents/api/pause', { paused: false })).status, 200)
  await policy('standard')
  assert.equal((await act(SCHEDULE, resolve)).error?.code, 'policy_blocked')
  assert.equal(state.reads.length, 1)
  await policy()

  for (const proof of ['missing', 'wrong-uri', 'wrong-content', 'redirect']) {
    state.read = proof
    const checked = await act(SCHEDULE, resolve)
    assert.equal(checked.error?.code, 'not_found_at_network', proof)
    const unresolved = await current(post.id)
    assert.deepEqual([unresolved.state, unresolved.hold, unresolved.network_id], ['uncertain', pending.hold, null], proof)
  }
  // A network that cannot be read has not said the post is missing.
  state.read = 'unavailable'
  const unread = await act(SCHEDULE, resolve)
  assert.equal(unread.error?.code, 'outcome_unconfirmed')
  assert.match(unread.error.reason, /could not be read: Bad gateway/)
  assert.equal((await current(post.id)).state, 'uncertain')
  assert.equal(state.creates.length, 1)
  assert.deepEqual(state.unexpected, [])
  assert.deepEqual(state.annotations, [])

  state.read = 'ok'
  // Hold the first official read until the second call reaches the same provider edge.
  let releaseReads
  const bothReading = new Promise(resolve => { releaseReads = resolve })
  let racingReads = 0
  state.onRead = async () => {
    if (++racingReads === 2) releaseReads()
    await bothReading
  }
  const attempts = ['settle-a', 'settle-b'].map(idempotency_key => ({ ...resolve, idempotency_key }))
  const [confirmed, competing] = await Promise.all(attempts.map(args => act(SCHEDULE, args)))
  state.onRead = null
  assert.equal(racingReads, 2)
  const completed = [confirmed, competing].find(res => res.error === null)
  assert.ok(completed, JSON.stringify([confirmed.error, competing.error]))
  assert.equal([confirmed, competing].filter(res => res.error?.code === 'not_uncertain').length, 1)
  assert.deepEqual(completed.result._meta['com.runeditrun/decision'].classes, [{ class: 'standard', rule: 'all', do: 'autonomous', facts: { measure: 1 } }])
  const final = completed.result.structuredContent.item
  assert.deepEqual([final.state, final.revision, final.account_id, final.network_id, final.url, final.hold], ['posted', post.revision, account.id, address(sent.rkey), web(sent.rkey), null])
  assert.equal(final.history.filter(entry => entry.to_state === 'posted').length, 1)
  assert.equal(final.posted_parts.length, 1)
  const readsAfterSettlement = state.reads.length
  assert.deepEqual(await result(SCHEDULE, attempts[completed === confirmed ? 0 : 1]), completed.result.structuredContent)
  assert.equal((await act(SCHEDULE, resolve)).error?.code, 'not_uncertain')
  assert.equal(state.reads.length, readsAfterSettlement)
  assert.equal(state.creates.length, 1)

  const ledger = await person('stump.ledger.search', { action: 'search', network: 'bluesky' })
  assert.equal(ledger.items.length, 1)
  const [entry] = ledger.items
  assert.deepEqual([entry.state, entry.confirmation, entry.network_id, entry.revision, entry.text, entry.by, entry.annotation.status],
    ['posted', 'network', final.network_id, post.revision, post.text, `Synthetic growth agent for ${owner.display_name}`, 'sent'])
  assert.deepEqual(state.annotations.map(note => [note.id, note.url]), [[`stump-ledger-${entry.id}`, final.url]])
  assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM stump_ledger_versions WHERE entry_id=?').bind(entry.id).first()).n, 1)

  const rejected = await draft('Synthetic notice about the updated booking window.')
  const publish = item_id => result(SCHEDULE, { action: 'publish', item_id })
  state.send = 'reject'
  const failed = await publish(rejected.id)
  assert.deepEqual([failed.outcome, failed.item.error.code, failed.item.error.message], ['failed', 'InvalidRecord', 'Bluesky rejected this synthetic record.'])
  state.send = 'ok'
  const retried = await publish(rejected.id)
  assert.equal(retried.outcome, 'posted')
  assert.equal(state.records.size, 2)
  assert.equal(state.creates.length, 3)

  const redirected = await draft('Synthetic note about the morning office hours.')
  state.send = 'redirect'
  const stopped = await publish(redirected.id)
  assert.deepEqual([stopped.outcome, stopped.item.error.code], ['uncertain', 'redirected'])
  assert.equal((await act(SCHEDULE, { action: 'resolve', decision: 'retry', item_id: redirected.id })).error?.code, 'outcome_unconfirmed')
  assert.equal(state.creates.length, 4)
  assert.equal(state.records.size, 2)
  assert.deepEqual(state.unexpected, [])
  const recoverable = await draft('Synthetic note for the evening availability calendar.')
  state.send = 'lost'
  const publishOnce = { action: 'publish', item_id: recoverable.id, idempotency_key: 'synthetic-recovered-publish' }
  const recovered = await result(SCHEDULE, publishOnce)
  assert.equal(recovered.outcome, 'posted')
  assert.deepEqual(await result(SCHEDULE, publishOnce), recovered)
  await policy('external')
  assert.equal((await act(SCHEDULE, publishOnce)).error?.code, 'policy_blocked')
  await policy()
  const recoveredKey = state.creates.at(-1).rkey
  assert.equal(state.creates.filter(create => create.rkey === recoveredKey).length, 1)
  assert.ok(state.reads.filter(read => read.key === recoveredKey).length >= 1)

  const suspended = await draft('Synthetic update for the autumn workshop schedule.')
  state.send = 'revoked'
  const held = await publish(suspended.id)
  assert.equal(held.outcome, 'held')
  assert.deepEqual([held.item.hold.kind, held.item.hold.provider, held.item.hold.step, held.item.hold.owner_id, held.item.hold.account_id],
    ['reconnect', 'bluesky', 'reconnect_account', owner.id, account.id])
  assert.equal(held.item.hold.reconnect_url, `${app.origin}/app/settings/accounts?reconnect=${account.id}`)
  assert.match(held.item.hold.reason, /Reconnect .*access was revoked/)
  const resume = { action: 'resume', item_id: suspended.id }
  const eventCount = () => app.db.prepare('SELECT COUNT(*) AS n FROM agent_door_events').first('n')
  const eventsBeforeResume = await eventCount()
  const createsBeforeResume = state.creates.length
  const blockedResume = await act(SCHEDULE, resume)
  assert.equal(blockedResume.error?.code, 'policy_blocked')
  const decision = blockedResume.result._meta['com.runeditrun/decision']
  const rule = { class: 'gated', rule: 'human-step', do: 'blocked' }
  assert.deepEqual(decision.classes, [{ ...rule, facts: {} }])
  assert.equal(blockedResume.result.structuredContent, undefined)
  assert.equal(blockedResume.result._meta['com.runeditrun/receipt'], undefined)
  assert.doesNotMatch(JSON.stringify(blockedResume), /"measure"|"provider"|bluesky|reconnect_account/i)
  const audit = (await app.json('owner', '/agents/api/audit')).body.rows.find(row => row.id === decision.id)
  assert.deepEqual([audit.tool, audit.outcome, audit.code, audit.rules], [SCHEDULE, 'refused', 'policy_blocked', [rule]])
  assert.deepEqual(audit.classes, [{ class: 'gated', facts: { measure: 1, provider: 'bluesky', step: 'reconnect_account' } }])
  assert.equal(await eventCount(), eventsBeforeResume)
  assert.equal(state.creates.length, createsBeforeResume)
  assert.deepEqual((await current(suspended.id)).hold, held.item.hold)
  const reconnect = await person(ACCOUNT, { action: 'reconnect', account_id: account.id })
  assert.equal(reconnect.needs, 'app_password')
  const connection = await person(ACCOUNT, { action: 'complete', connection_id: reconnect.connection_id, app_password: 'synthetic-app-pass' })
  assert.equal(connection.account.id, account.id)
  state.send = 'ok'
  const resumed = await result(SCHEDULE, resume)
  assert.equal(resumed.outcome, 'posted')
  assert.equal(resumed.item.hold, null)
  assert.equal(state.creates.length, createsBeforeResume + 1)
  assert.equal(resumed.item.history.filter(entry => entry.to_state === 'posted').length, 1)
  assert.equal(state.records.size, 4)

  const reply = await result(DRAFTS, { action: 'create', format: 'reply', network: 'bluesky', account_id: account.id,
    reply_to: { url: final.url }, text: 'The preview is included in the export.' })
  state.send = 'lost'
  state.read = 'missing-created'
  const createsBeforeReply = state.creates.length
  const unconfirmed = await publish(reply.id)
  assert.equal(unconfirmed.outcome, 'uncertain')
  const waiting = (await result('stump.ledger.search', { action: 'search', account_id: account.id })).items.find(entry => entry.item_id === reply.id)
  const early = await act('stump.inbox.read', { action: 'poll', account_id: account.id, entry_id: waiting.id })
  assert.equal(early.error?.code, 'outcome_unconfirmed', JSON.stringify(early))
  const landed = state.creates.at(-1)
  assert.equal(landed.record.reply.parent.uri, final.network_id)
  assert.equal(state.records.has(landed.rkey), true)
  const verifyReply = { action: 'resolve', decision: 'posted', item_id: reply.id }
  state.read = 'ok'
  assert.equal((await act(SCHEDULE, { ...verifyReply, url: final.url })).error?.code, 'not_found_at_network')
  assert.equal((await act(SCHEDULE, { ...verifyReply, decision: 'retry' })).error?.code, 'outcome_unconfirmed')
  assert.equal((await act(SCHEDULE, { ...verifyReply, decision: 'not_posted' })).error?.code, 'outcome_unconfirmed')
  assert.equal((await current(reply.id)).state, 'uncertain')
  const verifiedReply = (await result(SCHEDULE, verifyReply)).item
  assert.equal(verifiedReply.network_id, address(landed.rkey))
  assert.equal(state.creates.length, createsBeforeReply + 1)
  assert.deepEqual([...state.records.values()].filter(record => record.value.reply?.parent.uri === final.network_id).map(record => record.uri),
    [verifiedReply.network_id])
  const receipts = (await person('stump.ledger.search', { action: 'search', network: 'bluesky' })).items
  assert.match(reply.utm_content, /^[a-z]{16}$/)
  assert.notEqual(reply.utm_content, reply.id)
  assert.deepEqual(receipts.filter(entry => entry.utm_content === reply.utm_content).map(entry => [entry.confirmation, entry.network_id]),
    [['network', verifiedReply.network_id]])
  assert.ok(state.reads.every(read => read.repo === DID && read.collection === COLLECTION && read.authorization === null))
})
