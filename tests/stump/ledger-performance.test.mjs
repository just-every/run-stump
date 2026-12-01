import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { stump } from './instance.mjs'

const uri = 'at://did:plc:syntheticcompany/app.bsky.feed.post/launch'
const mastodonId = '109876543210123456'
const instance = 'https://social.example.test'
const blueskyPath = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts'
const mastodonPath = `${instance}/api/v1/statuses/${mastodonId}`
const day = 86_400_000
const posted = Date.UTC(2026, 11, 1, 23, 59)
const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

const reads = []
let round = 0, app
function outbound(request) {
  const url = new URL(request.url)
  if (url.hostname === 'api.sendgrid.com') return null
  assert.equal(request.method, 'GET')
  assert.equal(request.headers.has('authorization'), false)
  assert.equal(request.headers.has('cookie'), false)
  reads.push(`${url.origin}${url.pathname}`)

  if (`${url.origin}${url.pathname}` === blueskyPath) {
    assert.deepEqual(url.searchParams.getAll('uris'), [uri])
    const counts = [
      { likeCount: 0, replyCount: 2 },
      { likeCount: 8, repostCount: 4, replyCount: 5 },
      { likeCount: 7, repostCount: 5, replyCount: 6 },
    ]
    return Response.json({ posts: [{ uri, ...counts[round] }] })
  }
  if (url.href === mastodonPath) {
    if (round === 1) return Response.json({ error: 'Record not found' }, { status: 404 })
    const counts = round === 0 ? { favourites_count: 1, reblogs_count: 0, replies_count: 3 }
      : { favourites_count: 9, reblogs_count: 4, replies_count: 8 }
    return Response.json({ id: mastodonId, ...counts })
  }
  return null
}

after(() => app?.stop())

test('scheduled public reads keep first-week performance in order, with unavailable counts distinct from zero', async () => {
  app = await stump({ edge: outbound })
  const owner = await app.owner()
  const add = (id, network, networkId, url, account = null, route = 'published', state = 'posted') => app.db.prepare(`INSERT INTO stump_ledger
    (id,network,network_id,url,account_id,person_id,by_label,route,state,confirmation,posted_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'network',?,?,?)`).bind(id, network, networkId, url, account, owner.id, owner.display_name, route, state, posted, posted, posted).run()
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,owner_kind,state,instance,created_at,updated_at)
    VALUES('mastodon-account','mastodon','company','company','disconnected',?,?,?)`).bind(instance, posted, posted).run()
  await add('bsky', 'bluesky', uri, 'https://bsky.app/profile/company.example.test/post/launch')
  await add('masto', 'mastodon', mastodonId, `https://company.example.test/@company/${mastodonId}`, 'mastodon-account')
  await add('handoff', 'bluesky', `${uri}2`, 'https://bsky.app/profile/company.example.test/post/launch2', null, 'handed_off')
  await add('removed', 'bluesky', `${uri}3`, 'https://bsky.app/profile/company.example.test/post/launch3', null, 'published', 'removed')
  await add('x', 'x', '123', 'https://x.com/company/status/123')

  const tool = 'stump.ledger.search'
  const args = entry_id => ({ action: 'get', entry_id })
  const get = async id => {
    const result = await app.action('owner', tool, args(id))
    assert.equal(result.status, 200)
    return result.body.result.performance
  }
  const tick = async at => assert.equal((await app.scheduled(at)).outcome, 'ok')
  const snapshot = (day, at, likes, reposts, replies) => ({ day, read_at: new Date(at).toISOString(), likes, reposts, replies })

  assert.deepEqual(await get('bsky'), [])
  const first = posted + 120_000, second = first + day, seventh = first + 6 * day
  await tick(posted - 60_000)
  assert.deepEqual(reads, [])
  await tick(first)
  const bluesky = [snapshot(1, first, 0, null, 2)]
  const mastodon = [snapshot(1, first, 1, 0, 3)]
  assert.deepEqual(await get('bsky'), bluesky)
  assert.deepEqual(await get('masto'), mastodon)

  round = 1
  await tick(first + 60_000)
  assert.equal(reads.length, 2, 'another tick within the day does not read again')
  await tick(second)
  bluesky.push(snapshot(2, second, 8, 4, 5))
  mastodon.push(snapshot(2, second, null, null, null))
  assert.deepEqual(await get('masto'), mastodon)

  round = 2
  await tick(seventh)
  await tick(posted + 7 * day)
  bluesky.push(snapshot(7, seventh, 7, 5, 6))
  mastodon.push(snapshot(7, seventh, 9, 4, 8))
  assert.deepEqual(reads.sort(), [blueskyPath, mastodonPath, blueskyPath, mastodonPath, blueskyPath, mastodonPath].sort())
  assert.deepEqual(await get('bsky'), bluesky)
  assert.deepEqual(await get('masto'), mastodon)
  assert.equal(await get('handoff'), null)
  assert.deepEqual(await get('removed'), [])
  assert.equal(await get('x'), null)

  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Ledger reader' })).body
  const agent = await app.mcp(token, tool, args('bsky'))
  assert.equal(agent.error, null)
  assert.deepEqual(agent.result.structuredContent.performance, bluesky)

  const email = app.email('poster')
  assert.equal((await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Another poster', role: 'poster', connection: 'friend' })).status, 200)
  assert.equal(await app.signIn('poster', email), 303)
  const outOfScope = await app.action('poster', tool, args('masto'))
  assert.equal(outOfScope.body.code, 'not_found')
})
