import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { build } from 'esbuild'
import { stump } from './instance.mjs'

const pds = 'https://pds.example.test'
const vane = 'https://vane.example.test'
const appView = 'https://public.api.bsky.app'
const feed = 'https://release.example.test/changelog.xml'
const releaseUrl = 'https://release.example.test/changelog/calendar'
const rulesUrl = 'https://community.example.test/rules'
const collection = 'app.bsky.feed.post'
const threadType = 'app.bsky.feed.defs#threadViewPost'
const postUri = (did, key) => `at://${did}/${collection}/${key}`
const webUrl = uri => uri.replace(/^at:\/\/(.+)\/app\.bsky\.feed\.post\//, 'https://bsky.app/profile/$1/post/')
const sourceRecord = (text, reply) => ({ $type: collection, text, createdAt: new Date().toISOString(), ...(reply ? { reply } : {}) })
const company = { did: `did:plc:${'a'.repeat(24)}`, handle: 'company.example.test', displayName: 'Synthetic Company' }
const reader = { did: `did:plc:${'b'.repeat(24)}`, handle: 'reader.example.test', displayName: 'Synthetic Reader' }
const stranger = { did: `did:plc:${'c'.repeat(24)}`, handle: 'stranger.example.test' }
const reference = ({ uri, cid }) => ({ uri, cid })

function provider() {
  const records = new Map(), writes = [], annotations = [], reads = []
  const localRepos = new Set([company.did, reader.did])
  let replies = [], allow, changedTarget, threadReads = 0, down = false
  const badge = did => [company, reader, stranger].find(actor => actor.did === did)
  function seed(author, key, value) {
    const uri = postUri(author.did, key), cid = `bafyrei${String.fromCharCode(97 + records.size).repeat(48)}`
    const record = { uri, cid, value }
    records.set(uri, record)
    return record
  }
  function view(record) {
    const did = record.uri.split('/')[2]
    return { $type: threadType, post: { ...reference(record), author: badge(did), record: record.value, indexedAt: record.value.createdAt } }
  }
  async function edge(request) {
    const url = new URL(request.url)
    if (url.href === feed && request.method === 'GET') return new Response(`<rss version="2.0"><channel><title>Synthetic releases</title><item>
      <title>Calendar</title><link>${releaseUrl}</link><guid>calendar</guid><description>Calendar exports are available.</description>
      <pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>`, { headers: { 'content-type': 'application/rss+xml' } })
    if (url.origin === vane && url.pathname === '/api/vane/annotations') {
      assert.equal(request.method, 'POST')
      assert.equal(request.headers.get('authorization'), 'Bearer synthetic-vane-reply-test')
      annotations.push(await request.json())
      return Response.json({ accepted: true }, { status: 201 })
    }
    if (url.origin === appView) {
      assert.equal(request.method, 'GET')
      assert.equal(request.headers.has('authorization'), false)
      if (url.pathname === '/xrpc/app.bsky.feed.getPostThread') {
        threadReads++
        const depth = url.searchParams.get('depth')
        assert.ok(['0', '1'].includes(depth))
        assert.equal(url.searchParams.get('parentHeight'), '0')
        if (down) return new Response(null, { status: 503 })
        const original = records.get(url.searchParams.get('uri'))
        const entry = depth === '0' && changedTarget?.uri === original?.uri ? changedTarget : original
        assert.ok(entry, 'thread read targets a post the fixture actually served')
        return Response.json({ thread: { ...view(entry), ...(depth === '1' ? { replies: replies.map(view) } : {}) },
          ...(allow === undefined ? {} : { threadgate: {
            uri: entry.uri.replace(collection, 'app.bsky.feed.threadgate'), cid: entry.cid,
            record: { $type: 'app.bsky.feed.threadgate', post: entry.uri, createdAt: entry.value.createdAt, allow },
          } }) })
      }
      if (url.pathname === '/xrpc/app.bsky.feed.getPosts') {
        return Response.json({ posts: url.searchParams.getAll('uris').map(uri => ({
          ...view(records.get(uri)).post, likeCount: 4, repostCount: 1, replyCount: writes[0].uri === uri ? 1 : 0,
        })) })
      }
    }
    if (url.origin === pds) {
      if (url.pathname === '/xrpc/com.atproto.repo.createRecord') {
        assert.equal(request.method, 'POST')
        assert.equal(request.headers.get('authorization'), 'Bearer synthetic-bluesky-reply-test')
        const body = await request.json()
        assert.equal(body.repo, company.did)
        assert.equal(body.collection, collection)
        assert.equal(body.record.$type, collection)
        assert.ok(body.rkey)
        assert.equal(records.has(postUri(body.repo, body.rkey)), false)
        const written = seed(company, body.rkey, body.record)
        writes.push(written)
        return Response.json(reference(written))
      }
      if (url.pathname === '/xrpc/com.atproto.repo.getRecord') {
        assert.equal(request.method, 'GET')
        const repo = url.searchParams.get('repo')
        assert.equal(url.searchParams.get('collection'), collection)
        const uri = postUri(repo, url.searchParams.get('rkey'))
        reads.push(uri)
        if (!localRepos.has(repo)) return Response.json({ error: 'RepoNotFound', message: 'Repository is hosted elsewhere' }, { status: 400 })
        const record = records.get(uri)
        return record ? Response.json(record) : Response.json({ error: 'RecordNotFound' }, { status: 400 })
      }
      if (url.pathname === '/xrpc/app.bsky.actor.getProfile') {
        assert.equal(url.searchParams.get('actor'), company.did)
        return Response.json({ ...company, followersCount: 80 })
      }
    }
    assert.fail(`Unexpected outbound request ${request.method} ${url.origin}${url.pathname}`)
  }
  return { edge, seed, writes, reads, annotations, threadReads: () => threadReads, show: items => { replies = items }, restrict: value => { allow = value }, changeTarget: value => { changedTarget = value }, fail: value => { down = value } }
}

/** Seed a previously connected synthetic account using the application's seal. */
async function seedAccount(app, owner, installationKey) {
  const compiled = await build({ entryPoints: ['src/stump/accounts/seal.ts'], bundle: true, write: false, format: 'esm', platform: 'node' })
  const { seal } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString('base64')}`)
  const id = 'synthetic-bluesky-account', now = Date.now()
  const credentials = await seal({ INSTALLATION_KEY: installationKey }, `account:${id}`, {
    network: 'bluesky', pds_url: pds, auth: {
      kind: 'password', did: company.did, handle: company.handle, accessJwt: 'synthetic-bluesky-reply-test', refreshJwt: 'synthetic-refresh',
      accessExpiresAtMs: null, refreshExpiresAtMs: null, passwordKind: 'app',
    },
  })
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,owner_person_id,connected_by,
    state,instance,network_user_id,credentials,created_at,updated_at) VALUES(?,'bluesky',?,?,'person',?,?,'connected',?,?,?,?,?)`)
    .bind(id, company.handle, company.displayName, owner.id, owner.id, pds, company.did, credentials, now, now).run()
  return id
}

test('an agent finds an own-post Bluesky reply once, checks restrictions, answers it and reads the linked results', async t => {
  const installationKey = randomBytes(32).toString('hex')
  const bsky = provider()
  const app = await stump({ bindings: { INSTALLATION_KEY: installationKey, MAIL_PROVIDER: undefined }, edge: bsky.edge })
  t.after(() => app.stop())
  const owner = await app.owner()
  const act = (tool, args) => app.action('owner', `stump.${tool}`, args)
  const person = async (tool, args) => {
    const res = await act(tool, args)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.result
  }
  // The company lets agents send; a stricter or narrower rule beside this one still decides.
  const sends = { id: 'sends', class: 'external', do: 'autonomous' }
  const policy = async rules => {
    const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [...rules, sends] }
    assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  }
  const autonomous = { id: 'all', class: '*', do: 'autonomous' }
  await policy([autonomous])
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic growth agent' })).body
  const mcp = (tool, args) => app.mcp(token, `stump.${tool}`, args)
  const agent = async (tool, args) => {
    const res = await mcp(tool, args)
    assert.equal(res.error, null, JSON.stringify(res.error))
    return res.result.structuredContent
  }
  const account_id = await seedAccount(app, owner, installationKey)
  const { id: venue_id } = await person('venues.manage', { action: 'create', kind: 'own_channel', platform: 'bluesky', name: 'Synthetic Bluesky venue', url: 'https://bsky.app' })
  const rule = value => ({ value, source_url: rulesUrl, read_at: '2026-12-01' })
  const setRules = rules => person('venues.rules', { action: 'set', venue_id, rules })
  await setRules({ posting: rule('company_account'), ai_text: rule('allowed') })
  await person('stack.connect', { action: 'connect', seed: 'vane', origin: vane, site_id: 'synthetic-growth-site', secret: 'synthetic-vane-reply-test' })
  await person('stack.connect', { action: 'connect_feed', feed_url: feed })
  const [release] = (await person('stack.connect', { action: 'list_releases' })).items
  const draft = await agent('drafts.write', { action: 'create', format: 'post', account_id, venue_id, person_id: owner.id, release_id: release.id,
    text: 'Calendar exports are available.' })
  assert.equal(draft.sources[0].url, releaseUrl)
  await policy([autonomous, { id: 'approve-post', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const request = { action: 'publish', item_id: draft.id, account_id, idempotency_key: 'synthetic-approved-publish' }
  const held = await mcp('items.schedule', request)
  const approval = held.result.structuredContent?.approval ?? held.result._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, JSON.stringify(held.error))
  const saved = (await app.json('owner', '/agents/api/approvals/' + approval.id)).body.approval
  const approved = await app.json('owner', '/agents/api/approvals/' + approval.id + '/approve',
    { revision: saved.revision, summary_sha256: saved.summary_sha256 })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  const published = await agent('items.schedule', request)
  assert.equal(published.outcome, 'posted')
  assert.deepEqual(await agent('items.schedule', request), published)
  assert.equal(bsky.writes.length, 1)
  await policy([autonomous])
  const [root] = bsky.writes
  assert.match(root.value.text, /https:\/\/release\.example\.test\/changelog\/calendar/)
  const ledger = (await person('ledger.search', { action: 'search', network: 'bluesky' })).items
  assert.equal(ledger.length, 1)
  const [source] = ledger
  assert.deepEqual([source.network_id, source.url, source.confirmation, source.person_id], [root.uri, webUrl(root.uri), 'network', owner.id])

  const refs = { root: reference(root), parent: reference(root) }
  const inbound = bsky.seed(reader, 'question', sourceRecord('Does this export include <b>event notes</b>?', refs))
  const unrelated = bsky.seed(stranger, 'other', sourceRecord('Unrelated mention.', { ...refs, parent: reference(inbound) }))
  const self = bsky.seed(company, 'self', sourceRecord('A note from the same account.', refs))
  const remote = bsky.seed(stranger, 'remote', sourceRecord('Can I open an export from another server?', refs))
  bsky.show([inbound, unrelated, self, inbound])
  const poll = { action: 'poll', account_id, entry_id: source.id }
  const wrong = await mcp('inbox.read', { ...poll, entry_id: 'not-a-ledger-entry' })
  assert.equal(wrong.error?.code, 'not_found')
  assert.equal(bsky.threadReads(), 0)
  // The daily read names no post: it says which thread it could not read, and finds the question once Bluesky answers.
  const daily = { action: 'poll', account_id }
  bsky.fail(true)
  const unread = (await mcp('inbox.read', daily)).result.structuredContent
  assert.deepEqual([unread.entries, unread.not_read.map(row => row.entry_id), unread.added], [[], [source.id], 0])
  bsky.fail(false)
  const pulls = await Promise.all([mcp('inbox.read', poll), mcp('inbox.read', daily)])
  for (const pull of pulls) {
    assert.equal(pull.error, null, JSON.stringify(pull.error))
    assert.deepEqual(pull.result._meta['com.runeditrun/decision'].classes.map(risk => risk.class), ['standard'])
    assert.equal(pull.result.structuredContent.charge_usd, 0)
  }
  assert.deepEqual(pulls.map(pull => pull.result.structuredContent.added).sort(), [0, 1])
  const listInbox = () => person('inbox.read', { action: 'list', account_id })
  const listed = await listInbox()
  assert.equal(listed.total, 1)
  const [item] = listed.items
  assert.deepEqual([item.kind, item.author_id, item.author, item.author_name, item.url, item.text, item.may_reply],
    ['reply', reader.did, reader.handle, reader.displayName, webUrl(inbound.uri), inbound.value.text, true])
  assert.deepEqual([item.company_post.ledger_id, item.thread.network_id, item.conversation_id, item.reply], [source.id, root.uri, root.uri, null])

  const send = { action: 'reply', account_id, inbox_item_id: item.id, text: 'Yes, the notes are included in the exported calendar.' }
  const check = await person('inbox.read', { action: 'check', account_id, inbox_item_id: item.id, text: send.text })
  assert.equal(check.may_reply, true)
  assert.equal((await mcp('inbox.reply', { ...send, account_id: 'another-account' })).error?.code, 'invalid_arguments')
  await policy([autonomous, { id: 'block-posting', class: 'external', do: 'blocked' }])
  assert.equal((await mcp('inbox.reply', send)).error?.code, 'policy_blocked')
  // Agents may still answer someone who engaged first while their posts to the public are blocked, when it is sent as when it was asked.
  await policy([autonomous, { id: 'no-public-posts', class: 'external', counterparty: 'public', do: 'blocked' }])
  await person('calendar.pause', { action: 'pause', scope: 'account', account_id })
  assert.equal((await mcp('inbox.reply', send)).error?.code, 'publishing_paused')
  await person('calendar.pause', { action: 'resume', scope: 'account', account_id })
  assert.equal(bsky.writes.length, 1)

  await setRules({ posting: rule('members_only'), ai_text: rule('banned') })
  const reserved = (await act('inbox.reply', send)).body
  assert.deepEqual([reserved.code, reserved.rule, reserved.source, reserved.route, reserved.person_id, reserved.person],
    ['act_refused', 'D-3', rulesUrl, 'handoff_brief', owner.id, owner.display_name])
  assert.match(reserved.step, /membership/)
  assert.deepEqual(reserved.materials, { url: item.url, question: item.text, source_url: source.url, source_text: source.text })
  await setRules({ self_promotion: rule('banned') })
  const banned = (await mcp('inbox.reply', send)).error
  assert.deepEqual([banned.code, banned.route, banned.reason], ['act_refused', 'skip', 'The venue bans self-promotion.'])
  await setRules({ posting: rule('company_account'), ai_text: rule('allowed'), self_promotion: null })
  bsky.restrict([])
  const closed = (await mcp('inbox.reply', send)).error
  assert.deepEqual([closed.code, closed.person_id, closed.materials.url], ['act_refused', owner.id, item.url])
  bsky.restrict(undefined)
  assert.equal(bsky.writes.length, 1)

  const attempts = [
    { ...send, idempotency_key: 'synthetic-linked-reply' },
    { ...send, idempotency_key: 'synthetic-concurrent-reply', text: 'Calendar export keeps the event notes alongside each event.' },
  ]
  const concurrent = await Promise.all(attempts.map(args => mcp('inbox.reply', args)))
  const success = concurrent.filter(call => call.error === null)
  assert.equal(success.length, 1, JSON.stringify(concurrent.map(call => call.error)))
  const response = success[0].result.structuredContent
  assert.equal(response.posted, true, JSON.stringify(response.error))
  const [, outbound] = bsky.writes
  assert.deepEqual([response.posted, response.source_ledger_id, response.url, bsky.writes.length], [true, source.id, webUrl(outbound.uri), 2])
  assert.deepEqual(outbound.value.reply, { root: reference(root), parent: reference(inbound) })
  assert.equal(bsky.reads.includes(outbound.uri), true)
  const replay = await agent('inbox.reply', attempts[concurrent.indexOf(success[0])])
  assert.equal(replay.ledger_id, response.ledger_id)
  const repeat = await mcp('inbox.reply', { ...send, text: 'A second reply would be a duplicate interaction.' })
  assert.deepEqual([repeat.error?.code, repeat.error?.act, bsky.writes.length], ['act_refused', 'bluesky_one_reply_per_interaction', 2])
  const after = (await listInbox()).items[0]
  assert.deepEqual([after.may_reply, after.reply.ledger_id, after.reply.state, after.reply.url, after.company_post.ledger_id],
    [false, response.ledger_id, 'posted', response.url, source.id])

  const tickAt = Date.now() + 60_000
  assert.equal((await app.scheduled(tickAt)).outcome, 'ok')
  const result = id => agent('ledger.search', { action: 'get', entry_id: id })
  const related = await Promise.all([result(source.id), result(response.ledger_id)])
  assert.deepEqual(related.map(entry => [entry.person_id, entry.venue_id, entry.confirmation, entry.annotation.status, entry.performance[0].replies]),
    [[owner.id, venue_id, 'network', 'sent', 1], [owner.id, venue_id, 'network', 'sent', 0]])
  assert.deepEqual(bsky.annotations.map(annotation => [annotation.id, annotation.url]), related.map(entry => [`stump-ledger-${entry.id}`, entry.url]))

  // The AppView knows a cross-PDS replier even when the publishing PDS does not host the repo.
  bsky.show([inbound, remote])
  assert.equal((await person('inbox.read', poll)).added, 1)
  const remoteItem = (await listInbox()).items.find(row => row.author_id === stranger.did)
  assert.equal(remoteItem.company_post.ledger_id, source.id)
  assert.equal(remoteItem.url, webUrl(remote.uri))
  const differentRoot = reference(self)
  bsky.changeTarget({ ...remote, cid: unrelated.cid, value: sourceRecord(remote.value.text, { root: differentRoot, parent: differentRoot }) })
  const remoteReply = { ...send, inbox_item_id: remoteItem.id, text: 'Yes, you can open it from another server.' }
  const diverged = await agent('inbox.reply', remoteReply)
  assert.deepEqual([diverged.state, diverged.error.code, bsky.writes.length], ['held', 'reply_target_not_found', 2])
  bsky.changeTarget(undefined)
  const recovered = await agent('inbox.reply', remoteReply)
  assert.equal(recovered.state, 'posted')
  assert.deepEqual(bsky.writes.at(-1).value.reply, { root: reference(root), parent: reference(remote) })
  assert.equal(bsky.writes.length, 3)
})
