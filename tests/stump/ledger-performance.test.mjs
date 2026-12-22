import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { stump } from './instance.mjs'

const uri = 'at://did:plc:syntheticcompany/app.bsky.feed.post/launch'
const mastodonId = '109876543210123456'
const instance = 'https://social.example.test'
const blueskyPath = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts'
const mastodonPath = `${instance}/api/v1/statuses/${mastodonId}`
const mastodonUrl = `https://company.example.test/@company/${mastodonId}`
const day = 86_400_000
const posted = Date.UTC(2026, 11, 1, 23, 59)
const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

const reads = []
let warmingUp = true, rateLimited = true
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
    if (warmingUp) return Response.json({ posts: [] })
    const counts = [
      { likeCount: 0, replyCount: 2 },
      { likeCount: 8, repostCount: 4, replyCount: 5 },
      { likeCount: 7, repostCount: 5, replyCount: 6 },
      { likeCount: 10, repostCount: 3, replyCount: 4 },
    ]
    return Response.json({ posts: [{ uri, ...counts[round] }] })
  }
  if (url.href === mastodonPath) {
    if (rateLimited) return Response.json({ error: 'Too many requests' }, { status: 429, headers: { 'retry-after': '1800' } })
    if (round === 1) return Response.json({ error: 'Record not found' }, { status: 404 })
    const counts = round === 0 ? { favourites_count: 1, reblogs_count: 0, replies_count: 3 }
      : { favourites_count: 9, reblogs_count: 4, replies_count: 8 }
    return Response.json({ id: mastodonId, url: round === 3 ? `https://another.example.test/@other/${mastodonId}` : mastodonUrl, ...counts })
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
  await add('masto', 'mastodon', mastodonId, mastodonUrl, 'mastodon-account')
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
  assert.deepEqual(await get('bsky'), [snapshot(1, first, null, null, null)])
  assert.deepEqual(await get('masto'), [snapshot(1, first, null, null, null)])
  warmingUp = false
  rateLimited = false
  const blueskyRetry = first + 15 * 60_000, mastodonRetry = first + 30 * 60_000
  await tick(blueskyRetry - 60_000)
  assert.equal(reads.length, 2)
  await tick(blueskyRetry)
  assert.equal(reads.length, 3, 'Mastodon Retry-After still holds')
  await tick(mastodonRetry)
  const bluesky = [snapshot(1, blueskyRetry, 0, null, 2)]
  const mastodon = [snapshot(1, mastodonRetry, 1, 0, 3)]
  assert.deepEqual(await get('bsky'), bluesky)
  assert.deepEqual(await get('masto'), mastodon)

  round = 1
  await tick(mastodonRetry + 60_000)
  assert.equal(reads.length, 4, 'another tick within the day does not read finished snapshots again')
  await tick(second)
  bluesky.push(snapshot(2, second, 8, 4, 5))
  mastodon.push(snapshot(2, second, null, null, null))
  assert.deepEqual(await get('masto'), mastodon)
  await tick(second + 30 * 60_000)
  assert.equal(reads.length, 6, 'an unavailable 404 is recorded without retrying it that day')

  round = 3
  const third = second + day
  await tick(third)
  bluesky.push(snapshot(3, third, 10, 3, 4))
  mastodon.push(snapshot(3, third, null, null, null))
  assert.deepEqual(await get('masto'), mastodon, 'a matching numeric ID on a different post cannot supply counts')

  round = 2
  await tick(seventh)
  await tick(posted + 7 * day)
  bluesky.push(snapshot(7, seventh, 7, 5, 6))
  mastodon.push(snapshot(7, seventh, 9, 4, 8))
  assert.deepEqual(reads.sort(), [...Array(5).fill(blueskyPath), ...Array(5).fill(mastodonPath)].sort())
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

  // The best posts of a period use each post's newest reading that holds the number. A measured zero ranks; a post nobody measured is only counted.
  const snapshotX = (sequence, at, likes) => app.db.prepare(`INSERT INTO stump_post_engagement(entry_id,sequence,operation_id,account_id,account_revision,network,network_id,posted_at,started_at,read_at,status,metrics)
    VALUES('x',?,?,'x-account',1,'x','123',?,?,?,'partial',?)`).bind(sequence, `read-${sequence}`, posted, at, at, JSON.stringify({ likes, impressions: 40 })).run()
  await snapshotX(1, second, 0); await snapshotX(2, third, null)
  const rank = async more => (await app.mcp(token, tool, { action: 'search', from: '2026-12-01', to: '2026-12-01', rank_by: 'reactions', ...more })).result.structuredContent
  const ranked = await rank()
  assert.deepEqual(ranked.items.map(({ id, ranked }) => [id, ranked.value, ranked.recorded_as, ranked.source, ranked.read_at]),
    [['masto', 9, 'likes', 'stump', new Date(seventh).toISOString()], ['bsky', 7, 'likes', 'stump', new Date(seventh).toISOString()], ['x', 0, 'likes', 'stump', new Date(second).toISOString()]])
  assert.deepEqual([ranked.total, ranked.unmeasured, ranked.rank_by, ranked.items[0].imported], [3, 2, 'reactions', null])
  const next = await rank({ limit: 1, offset: 1 })
  assert.deepEqual([next.items.map(row => row.id), next.total, next.unmeasured], [['bsky'], 3, 2])
  assert.deepEqual((await rank({ account_id: 'mastodon-account' })).items.map(row => row.id), ['masto'])
  // Collected snapshots stay with whom stump.engagement.read shows them, and an agent without its scope reads why X is unmeasured.
  await app.db.prepare('UPDATE stump_agent_credentials SET engagement=0').run()
  const without = await rank()
  assert.deepEqual([without.items.map(row => row.id), without.unmeasured], [['masto', 'bsky'], 3])
  assert.match(without.left_out, /stump:engagement/); assert.equal(ranked.left_out, undefined)

  const email = app.email('poster')
  assert.equal((await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Another poster', role: 'poster', connection: 'friend' })).status, 200)
  assert.equal(await app.signIn('poster', email), 303)
  const outOfScope = await app.action('poster', tool, args('masto'))
  assert.equal(outOfScope.body.code, 'not_found')
  const own = (await app.action('poster', tool, { action: 'search', rank_by: 'reactions' })).body.result
  assert.deepEqual([own.items, own.total, own.unmeasured], [[], 0, 0], 'a poster ranks only their own posts')
})
