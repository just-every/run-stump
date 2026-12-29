import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, RELEASE, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const reference = ({ uri, cid }) => ({ uri, cid })
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+l9yQAAAAASUVORK5CYII='

async function campaignThread(t, { interrupt, beforeFinal, lostPart = 3 } = {}) {
  const network = testNetwork()
  const uploads = [], writes = [], reads = []
  const blobs = []
  const app = await stump({ restartable: true, edge: async request => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('uploadBlob')) {
      uploads.push(Buffer.from(await request.clone().arrayBuffer()))
      const response = await network.handle(request)
      blobs.push((await response.clone().json()).blob)
      return response
    }
    if (url.pathname.endsWith('createRecord')) {
      writes.push(await request.clone().json())
      if (writes.length === 4 && beforeFinal) await beforeFinal()
      if (writes.length === lostPart) {
        network.faults.create = 'lose_ack'
        network.faults.read = 'missing'
      }
    }
    if (url.pathname.endsWith('getRecord') && url.searchParams.get('collection') === 'app.bsky.feed.post') {
      reads.push(url.searchParams.get('rkey'))
      if (network.faults.read === 'missing' && interrupt) await interrupt()
    }
    return network.handle(request)
  } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const connect = async args => {
    const answer = await app.action('owner', 'stump.accounts.connect', args)
    assert.equal(answer.status, 200)
    return answer.body.result
  }
  const start = await connect({ action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const { account: { id: account_id } } = await connect({ action: 'complete', connection_id: start.connection_id, app_password: APP_PASSWORD })
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'standard', class: '*', do: 'autonomous' }, { id: 'publish', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Campaign agent' })).body
  const call = (tool, args) => app.mcp(token, 'stump.' + tool, args)
  const act = async (tool, args) => {
    const answer = await call(tool, args)
    assert.equal(answer.status, 200)
    assert.equal(answer.error, null)
    return answer.result.structuredContent
  }
  const ask = async (args, tool = 'items.schedule') => {
    const { result, error } = await call(tool, args)
    const approval = result?.structuredContent?.approval ?? result?._meta?.['com.runeditrun/approval']
    assert.ok(approval?.id, error?.code)
    return '/agents/api/approvals/' + approval.id
  }
  const decide = async (path, decision = 'approve') => {
    const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return (await app.json('owner', path + '/' + decision, { revision, summary_sha256 })).body.approval
  }

  const tags = published => act('links.manage', { action: 'set_rules', own_domains: [new URL(RELEASE).hostname], mediums: { published, handoff: 'community' } })
  await tags('social')
  const campaign = 'calendar'
  const parts = ['Calendar exports are here. ' + RELEASE, 'Create an event.', 'Check dates.', 'Read the guide. ' + RELEASE]
  const { id: item_id, revision, utm_content } = await act('drafts.write', { action: 'create', format: 'thread', account_id, parts, campaign })
  assert.match(utm_content, /^[a-z]{16}$/)
  assert.notEqual(utm_content, item_id)
  const file = { name: 'campaign.png', type: 'image/png', base64: pixel }
  const alt = 'One pixel'
  const attached = await act('items.media', { action: 'attach', item_id, expected_revision: revision, file, alt })
  const target = { item_id, expected_revision: attached.item.revision }
  return { app, act, call, ask, decide, tags, network, uploads, writes, reads, blobs, owner, account_id, campaign, parts, item_id, utm_content, alt, target }
}

test('verify an uncertain Bluesky thread after restart and approve only its remaining posts', async t => {
  const { app, act, call, ask, decide, tags, network, uploads, writes, reads, blobs, owner, account_id, campaign, parts, item_id, utm_content, alt, target } = await campaignThread(t)
  const publish = { ...target, action: 'publish', account_id, idempotency_key: 'publish' }
  assert.equal((await decide(await ask(publish))).state, 'executed')
  const first = await act('items.schedule', publish)
  assert.deepEqual([first.outcome, first.item.posted_parts.length, uploads.length, network.records.size], ['uncertain', 2, 1, 3])
  assert.deepEqual(reads, [writes[2].rkey])
  await app.restart()
  const resolve = { ...target, action: 'resolve', decision: 'posted' }
  const resume = { ...target, action: 'resume' }
  const refused = async (args, code) => assert.equal((await call('items.schedule', args)).error?.code, code)
  await refused(resume, 'not_resumable')
  await refused({ ...resolve, decision: 'retry' }, 'outcome_unconfirmed')
  await refused(resolve, 'not_found_at_network')
  network.faults.read = null
  const [root, second, third] = network.records.values()
  await refused({ ...resolve, url: third.uri.replace(network.company.did, 'did:plc:other') }, 'not_found_at_network')
  const original = third.value
  third.value = { ...original, reply: { ...original.reply, parent: reference(root) } }
  await refused(resolve, 'not_found_at_network')
  third.value = original
  const verified = await act('items.schedule', { ...resolve, url: third.uri, idempotency_key: 'verify' })
  assert.equal(verified.item.state, 'partly_posted')
  assert.deepEqual(verified.item.posted_parts.map(p => p.network_id), [root.uri, second.uri, third.uri])
  const current = await act('drafts.revise', { action: 'get', item_id })
  assert.deepEqual(current.posted_parts.map(part => [part.network_id, part.cid, part.text]),
    [root, second, third].map(row => [row.uri, row.cid, row.value.text]))
  const cancelled = { ...resume, idempotency_key: 'cancelled' }
  assert.equal((await decide(await ask(cancelled), 'reject')).state, 'rejected')
  await refused(cancelled, 'approval_rejected')
  const stale = await ask({ ...resume, idempotency_key: 'stale' })
  await tags('community')
  assert.equal((await decide(stale)).code, 'approval_evidence_changed')
  await tags('social')
  const conflict = await ask({ ...resume, idempotency_key: 'conflict' })
  const cid = second.cid
  second.cid = root.cid
  assert.equal((await decide(conflict)).code, 'not_found_at_network')
  second.cid = cid
  assert.deepEqual([writes.length, uploads.length, network.records.size], [3, 1, 3])

  const finish = { ...resume, idempotency_key: 'finish' }
  assert.equal((await decide(await ask(finish))).state, 'executed')
  const sent = await act('items.schedule', finish)
  assert.equal(sent.outcome, 'posted')
  assert.deepEqual(await act('items.schedule', finish), sent)
  await refused(resume, 'not_resumable')
  const records = [...network.records.values()]
  assert.deepEqual([writes.length, records.length, new Set(writes.map(w => w.rkey)).size], [4, 4, 4])
  assert.deepEqual(uploads, [Buffer.from(pixel, 'base64')])
  assert.deepEqual(root.value.embed, { $type: 'app.bsky.embed.images', images: [{ image: blobs[0], alt }] })
  for (const [i, row] of records.entries()) {
    assert.deepEqual(row.value, writes[i].record)
    assert.equal(row.uri, 'at://' + network.company.did + '/app.bsky.feed.post/' + writes[i].rkey)
    if (i) {
      assert.equal(row.value.embed, undefined)
      assert.deepEqual(row.value.reply, { root: reference(root), parent: reference(records[i - 1]) })
    }
    if (parts[i].includes(RELEASE)) {
      const uri = row.value.facets[0].features[0].uri
      assert.ok(row.value.text.endsWith(uri))
      assert.deepEqual(Object.fromEntries(new URL(uri).searchParams), { utm_source: 'bluesky', utm_medium: 'social', utm_campaign: campaign, utm_content })
    }
  }
  const ledger = await act('ledger.search', { action: 'search', campaign })
  assert.equal(ledger.total, 1)
  const [entry] = ledger.items
  assert.deepEqual([entry.network_id, entry.text, entry.approved_by[0].id], [root.uri, records.map(r => r.value.text).join('\n\n'), owner.id])
  const reader = await (await network.handle(new Request('https://edge.example/_test/posts', { method: 'POST',
    body: JSON.stringify({ author: 'reader.stump-test.example', reply_to: third.uri, text: 'Can I edit the dates?' }) }))).json()
  const poll = { action: 'poll', account_id, entry_id: entry.id }
  const received = await act('inbox.read', poll)
  assert.deepEqual([received.reads, received.added], [4, 1])
  assert.equal((await act('inbox.read', poll)).added, 0)
  const inbox = await act('inbox.read', { action: 'list', account_id, network_id: reader.uri })
  assert.deepEqual([inbox.total, inbox.items[0].company_post.ledger_id, inbox.items[0].thread.network_id], [1, entry.id, third.uri])
  const end = await act('inbox.read', { action: 'list', account_id, offset: 1 })
  assert.deepEqual([end.total, end.items], [1, []])
  const results = await act('results.read', { action: 'campaign', account_id, campaign })
  assert.deepEqual([results.coverage.entries, results.coverage.tags, results.items[0].utm_content], [1, 1, utm_content])
  assert.equal(writes.length, 4)
  const reply = { action: 'reply', account_id, inbox_item_id: inbox.items[0].id, text: 'Yes, open the event to edit its dates.', idempotency_key: 'answer' }
  assert.equal((await decide(await ask(reply, 'inbox.reply'))).state, 'executed')
  const answer = await act('inbox.reply', reply)
  assert.equal(answer.source_ledger_id, entry.id)
  assert.deepEqual(writes[4].record.reply, { root: reference(root), parent: reference(reader) })
  assert.equal((await act('inbox.reply', reply)).ledger_id, answer.ledger_id)
  const after = await act('results.read', { action: 'campaign', account_id, campaign })
  assert.deepEqual([after.coverage.entries, after.coverage.tags], [2, 1])
  assert.equal(after.items.flatMap(group => group.sources).find(row => row.entry_id === answer.ledger_id).parent_entry_id, entry.id)
  root.likes = 7
  root.reposts = 2
  const tick = Date.now() + 60_000
  await app.scheduled(tick)
  await app.scheduled(tick + 60_000)
  const report = await act('ledger.search', { action: 'get', entry_id: entry.id })
  assert.deepEqual(report.performance.map(({ likes, reposts, replies }) => [likes, reposts, replies]), [[7, 2, 1]])
  assert.equal(network.log.filter(call => call.path.endsWith('getPosts')).length, 2)
  assert.equal(writes.length, 5)
  t.diagnostic(JSON.stringify({ uploads: uploads.length, creates: writes.length, recordReads: reads.length,
    threadReads: network.log.filter(call => call.path.endsWith('getPostThread')).length,
    resultReads: network.log.filter(call => call.path.endsWith('getPosts')).length }))
})

test('a Worker lost during the PDS read leaves a verifiable prefix that an authorized agent can cancel before resume approval', async t => {
  const landed = Promise.withResolvers(), release = Promise.withResolvers()
  const { app, act, call, ask, decide, network, uploads, writes, account_id, item_id, target } = await campaignThread(t, { interrupt() {
    landed.resolve()
    return release.promise
  } })
  const due = Date.now() + 60_000
  const schedule = { ...target, action: 'schedule', account_id, at: new Date(due).toISOString(), idempotency_key: 'schedule' }
  assert.equal((await decide(await ask(schedule))).state, 'executed')
  const running = app.scheduled(due).catch(() => null) // The in-flight event loses its Worker.
  try {
    await Promise.race([landed.promise, running.then(() => assert.fail('Worker finished before interruption'))])
    await app.restart()
  } finally {
    release.resolve()
  }
  const current = await act('drafts.revise', { action: 'get', item_id })
  assert.deepEqual([current.state, current.hold.kind, current.posted_parts.length], ['posting', 'bluesky_thread', 2])
  network.faults.read = null
  const verified = await act('items.schedule', { ...target, action: 'resolve', decision: 'posted' })
  assert.equal(verified.item.state, 'partly_posted')
  const resume = { ...target, action: 'resume' }
  const pending = await ask(resume)
  const discard = { ...target, action: 'discard', reason: 'Stop after part three.', after_post: verified.item.posted_parts.at(-1).network_id }
  assert.equal((await call('drafts.revise', { ...discard, after_post: verified.item.posted_parts[1].network_id })).error?.code, 'revision_conflict')
  const cancelled = await act('drafts.revise', { ...discard, idempotency_key: 'cancel-rest' })
  assert.equal(cancelled.state, 'cancelled')
  assert.deepEqual(cancelled.posted_parts.map(p => p.network_id), [...network.records.keys()])
  assert.deepEqual(cancelled.posted_parts, verified.item.posted_parts)
  assert.equal(cancelled.utm_content, verified.item.utm_content)
  assert.ok(cancelled.history.some(h => h.agent_id && h.from === 'partly_posted' && h.to === 'cancelled'))
  await app.restart()
  assert.deepEqual(await act('drafts.revise', { action: 'get', item_id }), { ...cancelled, delivery_reserved: false })
  assert.equal((await decide(pending)).code, 'revision_conflict')
  assert.equal((await call('items.schedule', resume)).error?.code, 'not_resumable')
  await app.scheduled(due + 60_000)
  assert.deepEqual([writes.length, uploads.length, network.records.size], [3, 1, 3])
})

test('a live policy can reject or approve cancellation of the exact verified remainder', async t => {
  const { app, act, call, ask, decide, network, writes, account_id, item_id, target } = await campaignThread(t, { lostPart: 2 })
  const publish = { ...target, action: 'publish', account_id, idempotency_key: 'begin' }
  assert.equal((await decide(await ask(publish))).state, 'executed')
  network.faults.read = null
  const { item } = await act('items.schedule', { ...target, action: 'resolve', decision: 'posted' })
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'standard', class: '*', do: 'autonomous' }, { id: 'queue', class: 'live', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const discard = { ...target, action: 'discard' }
  assert.equal((await call('drafts.revise', discard)).error.code, 'invalid_arguments')
  const exact = { ...discard, after_post: item.posted_parts.at(-1).network_id, idempotency_key: 'review-cancel' }
  assert.equal((await decide(await ask({ ...exact, idempotency_key: 'reject-cancel' }, 'drafts.revise'), 'reject')).state, 'rejected')
  const path = await ask(exact, 'drafts.revise')
  assert.equal((await act('drafts.revise', { action: 'get', item_id })).state, 'partly_posted')
  const { summary } = (await app.json('owner', path)).body.approval
  assert.ok(summary.target.name.includes(exact.after_post))
  assert.deepEqual(summary.items, item.parts.slice(2))
  assert.equal((await decide(path)).state, 'executed')
  const cancelled = await act('drafts.revise', exact)
  assert.deepEqual([cancelled.state, cancelled.posted_parts, writes.length], ['cancelled', item.posted_parts, 2])
})

test('a resume already writing to Bluesky wins against cancellation, including a held decision', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const { app, act, call, ask, decide, network, writes, account_id, item_id, target } = await campaignThread(t, {
    beforeFinal() { entered.resolve(); return release.promise },
  })
  const publish = { ...target, action: 'publish', account_id, idempotency_key: 'start' }
  assert.equal((await decide(await ask(publish))).state, 'executed')
  assert.equal((await act('items.schedule', publish)).outcome, 'uncertain')
  const after_post = [...network.records.keys()].at(-1)
  const discard = { ...target, action: 'discard', after_post }
  assert.equal((await call('drafts.revise', discard)).error.code, 'invalid_state')
  network.faults.read = null
  const { item } = await act('items.schedule', { ...target, action: 'resolve', decision: 'posted' })
  assert.equal(item.state, 'partly_posted')
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'standard', class: '*', do: 'autonomous' }, { id: 'queue', class: 'live', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const pending = await ask(discard, 'drafts.revise')
  const running = act('items.schedule', { ...target, action: 'resume' })
  try {
    await Promise.race([entered.promise, running.then(() => assert.fail('resume finished before final write'))])
    assert.equal((await call('drafts.revise', discard)).error.code, 'invalid_state')
    assert.equal((await decide(pending)).code, 'approval_evidence_changed')
    assert.equal((await act('drafts.revise', { action: 'get', item_id })).state, 'posting')
  } finally {
    release.resolve()
  }
  const sent = await running
  assert.equal(sent.outcome, 'posted')
  assert.deepEqual(sent.item.posted_parts.slice(0, 3), item.posted_parts)
  assert.deepEqual([writes.length, network.records.size], [4, 4])
})

test('a lost final acknowledgement requires exact artwork and settles once without another external write', async t => {
  const { app, act, call, ask, decide, network, uploads, writes, account_id, campaign, target } = await campaignThread(t, { lostPart: 4 })
  const publish = { ...target, action: 'publish', account_id, idempotency_key: 'publish' }
  assert.equal((await decide(await ask(publish))).state, 'executed')
  assert.equal((await act('items.schedule', publish)).outcome, 'uncertain')
  await app.restart()
  network.faults.read = null
  const [root] = network.records.values()
  const resolve = { ...target, action: 'resolve', decision: 'posted' }
  const image = root.value.embed.images[0], alt = image.alt
  image.alt = 'Unapproved description'
  assert.equal((await call('items.schedule', resolve)).error?.code, 'not_found_at_network')
  image.alt = alt
  const settlements = await Promise.all([call('items.schedule', resolve), call('items.schedule', resolve)])
  const won = settlements.filter(result => !result.error)
  assert.equal(won.length, 1)
  assert.equal(won[0].result.structuredContent.item.state, 'posted')
  assert.equal(settlements.find(result => result.error).error.code, 'not_uncertain')
  const ledger = await act('ledger.search', { action: 'search', account_id, campaign, state: 'posted' })
  assert.equal(ledger.total, 1)
  assert.equal(ledger.items[0].text, [...network.records.values()].map(r => r.value.text).join('\n\n'))
  assert.deepEqual([uploads.length, writes.length, network.records.size], [1, 4, 4])
})
