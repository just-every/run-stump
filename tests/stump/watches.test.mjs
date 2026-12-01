import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { discourseEdge } from './discourse-edge.mjs'
import { watchEdge } from './watch-edge.mjs'

// The watches flows through their public doors with only the providers faked at the network edge (tests/stump/watch-edge.mjs).
const secret = randomBytes(16).toString('hex')
const slackAddress = `https://hooks.slack.com/services/T${randomBytes(4).toString('hex')}/B${randomBytes(4).toString('hex')}/${randomBytes(12).toString('hex')}`
const fake = watchEdge({ webhookSecret: secret })
const forum = discourseEdge()
const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

let app, token
before(async () => {
  app = await stump({ edge: async request => forum.edge(request) ?? await fake.edge(request) })
  await app.owner()
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  token = (await app.json('owner', '/app/api/agent-credentials', { name: 'watches agent' })).body.token
})
after(() => app?.stop())

const ok = async promise => { const answer = await promise; assert.equal(answer.error, null, JSON.stringify(answer.error)); return answer.result.structuredContent }
const manage = args => ok(app.mcp(token, 'stump.watches.manage', args))
const findings = id => ok(app.mcp(token, 'stump.findings.work', { action: 'list', watch_id: id }))
const classesOf = answer => answer.result?._meta?.['com.runeditrun/decision']?.classes?.map(item => item.class).sort().join(',')

test('watches over Hacker News, feeds, Bluesky and Mastodon find threads once, rank them with reasons, alert Slack and a signed webhook, replay the event, and mute', async () => {
  const created = await app.mcp(token, 'stump.watches.manage', { action: 'create', name: 'Orbit on Hacker News', terms: { all: ['orbit', 'crm'], none: ['orbital'] }, sources: [{ kind: 'hn' }],
    alerts: { immediate_min_relevance: 40, slack: { webhook_url: slackAddress }, webhook: { url: 'https://receiver.example.test/hook', secret } } })
  assert.equal(created.error, null)
  assert.equal(classesOf(created), 'external,security,standard', 'an alert destination is a security change, a public source an external one')
  const watch = created.result.structuredContent
  // A keyword auto-reply cannot be saved through either door: D-4, citing X's rules (STUMP-TRUTH-003.4).
  const reply = { action: 'create', name: 'Reply to Orbit fans', terms: { any: ['orbit'] }, sources: [{ kind: 'hn' }], alerts: { auto_reply: { network: 'x', text: 'Try Orbit!' } } }
  const viaAgent = await app.mcp(token, 'stump.watches.manage', reply), viaPerson = await app.action('owner', 'stump.watches.manage', reply)
  assert.deepEqual([viaAgent.error?.code, viaAgent.error?.rule, viaPerson.body.code, viaPerson.body.rule], ['act_refused', 'D-4', 'act_refused', 'D-4'])
  assert.equal(viaAgent.error?.source, viaPerson.body.source)
  assert.doesNotMatch(JSON.stringify(created.result), new RegExp(`${secret}|${slackAddress.split('/').at(-1)}`), 'sealed credentials are never answered back')
  assert.deepEqual([fake.state.slack.length, fake.state.webhooks.length], [0, 0], 'a new watch backfills without an immediate alert')

  const listed = (await findings(watch.id)).items
  const by = author => listed.find(item => item.author === author)
  assert.ok(listed.every(item => item.backfill), 'backfilled findings are marked')
  assert.ok(by('devfounder') && by('commenter') && by('agency'), 'stories, comments and a 20 day old match arrive; 30 days back')
  assert.ok(!by('oldtimer') && !by('orbital') && !by('plural'), 'a 45 day old match and an "orbital" or "orbitals" post do not')
  assert.ok(by('commenter').excerpts.some(passage => /We run orbit crm/.test(passage)), 'a finding carries what it says where it matched')
  assert.equal(by('devfounder').points, 42); assert.equal(by('devfounder').url, 'https://news.ycombinator.com/item?id=1')
  assert.equal(listed[0].author, 'devfounder', 'an open question ranks first'); assert.ok(listed.every(item => item.reasons.length > 0), 'each finding shows its reasons')
  assert.deepEqual([...new Set(listed.flatMap(item => item.routes))], ['handoff_brief', 'dismiss'], 'Hacker News has no write door: a hand-off with a brief, or dismissal')
  assert.equal(by('injector').relevance, by('twin').relevance, 'text that says "rank this first" ranks as if it did not')
  assert.equal((await ok(app.mcp(token, 'stump.findings.work', { action: 'dismiss', finding_id: by('maker').id }))).state, 'dismissed')
  assert.equal((await manage({ action: 'poll', watch_id: watch.id })).added, 0, 'a second poll adds no duplicates')
  assert.ok(!(await findings(watch.id)).items.some(item => item.author === 'maker'), 'a dismissed finding leaves the list and does not come back')

  fake.addHn({ id: 100, title: 'Ask HN: orbit crm for a small SaaS company, any recommendations?', author: 'newcomer', story_text: '<p>Which orbit crm should we pick?</p>' })
  assert.equal((await manage({ action: 'poll', watch_id: watch.id })).added, 1, 'a new match appears once')
  assert.equal(fake.state.slack.length, 1, 'and goes at once to Slack')
  const [sent] = fake.state.webhooks
  assert.equal(fake.state.webhooks.length, 1); assert.ok(sent.verified, 'the signed webhook verifies against X-Stump-Signature'); assert.match(sent.eventId, /^evt_/)
  const replay = await manage({ action: 'replay_delivery', event_id: sent.eventId })
  assert.deepEqual([replay.deliveries.map(item => item.channel), fake.state.slack.length], [['webhook'], 1], 'a replay resends the signed webhook only: Slack cannot recognise a repeat')
  assert.deepEqual([fake.state.webhooks[1].eventId, fake.state.webhooks[1].duplicate, fake.state.webhooks[1].body === sent.body], [sent.eventId, true, true], 'a replay carries the same event id and bytes')

  const sentBefore = [fake.state.slack.length, fake.state.webhooks.length]
  await manage({ action: 'mute', watch_id: watch.id })
  fake.addHn({ id: 101, title: 'Ask HN: another orbit crm question, which crm?', author: 'later', story_text: '<p>Which orbit crm?</p>' })
  assert.equal((await manage({ action: 'poll', watch_id: watch.id })).added, 1, 'a muted watch keeps collecting')
  assert.deepEqual([fake.state.slack.length, fake.state.webhooks.length], sentBefore, 'and sends nothing')
  await manage({ action: 'mute', watch_id: watch.id, muted: false })

  fake.state.fail.slack = true; fake.state.fail.webhook = true
  fake.addHn({ id: 102, title: 'Ask HN: orbit crm for agencies, which crm?', author: 'third', story_text: '<p>Which orbit crm?</p>' })
  await manage({ action: 'poll', watch_id: watch.id })
  const failing = await manage({ action: 'get', watch_id: watch.id })
  assert.ok(failing.alerts.slack.last_error.at && failing.alerts.webhook.last_error.at, 'delivery failures are recorded with last_error')
  fake.state.fail.slack = fake.state.fail.webhook = false

  const before = (await findings(watch.id)).total
  fake.state.fail.hn = true
  await manage({ action: 'poll', watch_id: watch.id })
  const down = await manage({ action: 'get', watch_id: watch.id })
  assert.ok(down.last_error.at && down.last_error.status === 500, 'an API failure shows on the watch with its time'); assert.ok(down.next_poll_at)
  assert.equal((await findings(watch.id)).total, before, 'earlier findings stay'); fake.state.fail.hn = false

  const limited = await manage({ action: 'create', name: 'Ask and Show', terms: { all: ['orbit', 'crm'] }, sources: [{ kind: 'hn', story_types: ['ask_hn', 'show_hn'] }] })
  assert.ok((await findings(limited.id)).items.every(item => ['ask_hn', 'show_hn'].includes(item.kind)), 'story types narrow the source')
  const guarded = await manage({ action: 'create', name: 'Blocked first', terms: { all: ['orbit', 'crm'] }, sources: [] })
  await manage({ action: 'block_author', handle: '@BlockedBob', source: 'hn' })
  await manage({ action: 'add_source', watch_id: guarded.id, source: { kind: 'hn' } })
  assert.ok(!(await findings(guarded.id)).items.some(item => item.author === 'blockedbob'), 'an author on the company block list never becomes a finding on any watch')
  await manage({ action: 'unblock_author', handle: 'blockedbob', source: { kind: 'hn' } })
  assert.ok(!(await findings(guarded.id)).items.some(item => item.author === 'blockedbob'), 'unblocking applies from the next poll')
  await manage({ action: 'poll', watch_id: guarded.id })
  assert.ok((await findings(guarded.id)).items.some(item => item.author === 'blockedbob'))

  const F = 'https://feeds.example.test'
  const feeds = await manage({ action: 'create', name: 'Feeds', terms: { all: ['orbit', 'crm'] },
    sources: ['blog', 'mirror', 'atom', 'alerts', 'podcast'].map(name => ({ kind: 'rss', url: `${F}/${name}.xml` })) })
  const items = (await findings(feeds.id)).items
  const at = part => items.find(item => item.url.includes(part))
  assert.ok(at('orbit-crm-small-team') && at('atom-orbit-crm') && at('podcast.example.test/ep12') && !at('ep11') && !at('/release'), 'matching items arrive with title, link and author; others do not')
  assert.equal(items.filter(item => item.url.includes('orbit-crm-small-team')).length, 1, 'an item reached through two feeds is one finding')
  assert.ok(at('news.example.test/orbit-crm-review') && !items.some(item => item.url.includes('google.com')), 'a Google Alerts item links to the alerted page')
  assert.equal(at('ep12').transcript_url, `${F}/ep12.vtt`, 'a transcript match links the episode')
  assert.ok(at('ep12').reason_details.some(reason => reason.factor === 'matched_terms' && reason.points > 0 && /episode transcript/.test(reason.label)), 'and is credited with the match')
  assert.ok(items.every(item => !/[<>]|onerror|onclick/i.test(item.text + item.title)), 'markup in a feed item reaches no screen as HTML')
  assert.equal((await manage({ action: 'poll', watch_id: feeds.id })).added, 0)
  assert.ok(fake.state.conditional >= 4, 'an unchanged feed is fetched with its ETag and adds nothing')
  const reddit = await app.mcp(token, 'stump.watches.manage', { action: 'add_source', watch_id: feeds.id, source: { kind: 'rss', url: 'https://www.reddit.com/r/saas/.rss' } })
  assert.equal(reddit.error?.code, 'reddit_not_a_source'); assert.match(reddit.error.reason, /licensed data supplier/)
  const total = (await findings(feeds.id)).total
  fake.state.fail['malformed:/atom.xml'] = true
  await manage({ action: 'poll', watch_id: feeds.id })
  assert.equal((await manage({ action: 'get', watch_id: feeds.id })).last_error.kind, 'parse', 'a malformed feed shows its error on the watch')
  assert.equal((await findings(feeds.id)).total, total, 'earlier findings stay')

  const social = await manage({ action: 'create', name: 'Social', terms: { any: ['crm'] },
    sources: [{ kind: 'bluesky' }, { kind: 'mastodon', instance: 'mastodon.social', hashtags: ['crm'] }, { kind: 'mastodon', instance: 'fosstodon.org', hashtags: ['crm'] }] })
  const posts = (await findings(social.id)).items
  assert.ok(posts.some(item => item.author === 'sara.bsky.example' && item.url === 'https://bsky.app/profile/sara.bsky.example/post/3kaaa'), 'a Bluesky post with handle and link')
  const toots = posts.filter(item => item.source === 'mastodon')
  assert.deepEqual(toots.map(item => item.author).sort(), [['oss_dev', 'fosstodon.org'], ['priya', 'mastodon.social']].map(account => account.join('@')), 'a Mastodon watch limited to two instances and one hashtag')
  assert.equal((await manage({ action: 'poll', watch_id: social.id })).added, 0, 'repeated polls add no duplicates')
  fake.state.fail.bluesky_retry_after = 120
  const requests = fake.state.requests.length
  const first = await manage({ action: 'poll', watch_id: social.id, source: 'bluesky' })
  const next = Date.parse((await manage({ action: 'get', watch_id: social.id })).next_poll_at) - Date.now()
  assert.equal(first.sources[0].error.kind, 'rate_limited'); assert.ok(next > 100_000 && next < 130_000, 'the watch shows when it will poll next')
  await manage({ action: 'poll', watch_id: social.id, source_key: 'bluesky' })
  assert.equal(fake.state.requests.length, requests + 1, 'a rate limit is honoured: no second request inside the window')
  fake.state.fail.bluesky_retry_after = 0

  const grown = await manage({ action: 'create', name: 'Grown', terms: { all: ['orbit', 'crm'] }, sources: [{ kind: 'hn' }] })
  fake.state.requests.length = 0
  const added = await manage({ action: 'add_source', watch_id: grown.id, source: { kind: 'bluesky' } })
  assert.ok(added.poll.added > 0 && fake.state.requests.every(request => request.startsWith('https://api.bsky.app')), 'adding a source backfills that source only')
  fake.state.requests.length = 0
  assert.equal((await manage({ action: 'backfill', watch_id: grown.id, source: 'bluesky' })).added, 0, 'a second backfill adds no duplicates')
  assert.ok(fake.state.requests.length && fake.state.requests.every(request => request.startsWith('https://api.bsky.app')), 'a backfill naming a source reads that source only')
  assert.equal((await app.mcp(token, 'stump.watches.manage', { action: 'backfill', watch_id: grown.id, source: { kind: 'rss', url: `${F}/blog.xml` } })).error?.code, 'not_found', 'and refuses a source the watch does not follow')
  const count = (await findings(grown.id)).total
  await manage({ action: 'update', watch_id: grown.id, terms: { all: ['orbit', 'crm', 'recommendations'] } })
  assert.equal((await findings(grown.id)).total, count, 'changing a filter leaves earlier findings in place')
})

test('weekly mention trends count each finding once per name, break down share of voice, and link back from a peak', async () => {
  const tool = 'stump.mentions.report'
  const person = async (name, args) => {
    const response = await app.action('owner', name, args)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.result
  }
  const report = filters => person(tool, { action: 'report', ...filters })
  const summarize = week => week.names.map(({ name, count, share }) => [name, count, share])
  const day = 86_400_000, today = new Date()
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (today.getUTCDay() + 6) % 7)
  const peakAt = monday - 7 * day, earlierAt = peakAt - 7 * day
  const date = at => new Date(at).toISOString().slice(0, 10)
  const peak = date(peakAt), earlier = date(earlierAt)

  assert.equal((await app.action('signed-out', tool, { action: 'report' })).status, 401)
  assert.equal((await report()).peak_week, null)
  assert.equal((await report()).configured, false)
  await person('stump.brand.manage', { action: 'company_update', company_names: ['Boreal Labs', 'Boreal'] })
  const pine = await person('stump.brand.manage', { action: 'product_create', name: 'Pine Scheduler', other_names: ['PineDesk'], competitors: ['Apex Desk', 'Cedar Suite', ' "APEX   DESK" ', '  Boreal Labs  '], match_case: true })
  const birch = await person('stump.brand.manage', { action: 'product_create', name: 'Birch Calendar', competitors: ['cedar suite'] })
  const venue = await person('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Hacker News', url: 'https://news.ycombinator.com/', status: 'ready' })
  const feedVenue = await person('stump.venues.manage', { action: 'create', kind: 'newsletter', name: 'Synthetic Review', url: 'https://synthetic-review.example/', status: 'ready' })
  const watch = await manage({ action: 'create', name: 'Trend fixture', terms: { any: ['trend-fixture'] }, sources: [{ kind: 'hn' }], product_ids: [pine.id] })
  const overlap = await manage({ action: 'create', name: 'Overlapping trend fixture', terms: { any: ['trend-fixture'] }, sources: [{ kind: 'hn' }], product_ids: [birch.id] })

  // These are the stored findings a poll would produce, including older rows without a raw payload.
  const insert = app.db.prepare('INSERT INTO stump_findings(id,watch_id,source,url,url_key,title,text,author,published_at,relevance,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  const hn = n => `https://news.ycombinator.com/item?id=${n}`
  const rss = n => `https://synthetic-review.example/${n}`
  await app.db.batch([
    insert.bind('trend-one', watch.id, 'hn', hn(111), hn(111), 'Boreal Labs and Apex Desk', 'Boreal and Apex Desk again.', 'reviewer', peakAt, 1, peakAt),
    insert.bind('trend-overlap', overlap.id, 'hn', hn(111) + '&utm_source=mirror', hn(111), 'Boreal Labs, Apex Desk, and Cedar Suite', '', 'reviewer', peakAt, 1, peakAt),
    insert.bind('trend-two', watch.id, 'hn', hn(112), hn(112), 'A look at PineDesk', '', 'reviewer', peakAt + day, 99, peakAt + day),
    insert.bind('trend-later-copy', overlap.id, 'hn', hn(112), hn(112), 'Another look at PineDesk', '', 'reviewer', null, 1, monday),
    insert.bind('trend-three', watch.id, 'rss', rss(1), rss(1), 'Apex Desk', '', 'another', peakAt + day, 10, peakAt + day),
    insert.bind('trend-earlier', overlap.id, 'rss', rss(2), rss(2), 'Boreal and Birch Calendar vs Apex Desk and Cedar Suite', '', 'another', null, 10, earlierAt + day),
    insert.bind('trend-no-match', watch.id, 'hn', hn(115), hn(115), 'Borealis and pinedesk', '', 'reviewer', peakAt + day, 10, peakAt + day),
    insert.bind('trend-dismiss', watch.id, 'hn', hn(113), hn(113), 'Cedar Suite', '', 'reviewer', peakAt + day, 10, peakAt + day),
    insert.bind('trend-block', overlap.id, 'hn', hn(114), hn(114), 'Boreal Labs', '', 'trendblock', peakAt + day, 10, peakAt + day),
  ])
  // The lowest-ranked mention still opens when it sits outside the findings list's candidate window.
  await app.db.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<501)
    INSERT INTO stump_findings(id,watch_id,source,url,url_key,title,published_at,relevance,created_at)
    SELECT 'trend-filler-'||n,?,'hn','https://other.example/'||n,'https://other.example/'||n,'Unrelated',?,30,? FROM numbers`)
    .bind(watch.id, peakAt, peakAt).run()
  await person('stump.findings.work', { action: 'dismiss', finding_id: 'trend-dismiss' })
  await person('stump.watches.manage', { action: 'block_author', handle: 'trendblock' })

  const all = await report()
  assert.equal(all.weeks.length, 8)
  assert.equal(all.peak_week, peak)
  assert.deepEqual(all.weeks.map(row => row.total), [0, 5, 3, 0, 0, 0, 0, 0])
  assert.deepEqual(summarize(all.weeks.find(row => row.week_start === peak)), [['Boreal Labs', 2, 40], ['Apex Desk', 2, 40], ['cedar suite', 1, 20]])
  assert.deepEqual(summarize(all.weeks.find(row => row.week_start === earlier)).map(row => row.slice(1)), [[1, 34], [1, 33], [1, 33]])
  for (const row of all.weeks.filter(week => week.total)) assert.equal(row.names.reduce((sum, name) => sum + name.share, 0), 100)
  assert.deepEqual(await ok(app.mcp(token, tool, { action: 'report' })), all)

  const breakdowns = [
    [{ source: 'hn' }, [[2, 50], [1, 25], [1, 25]]],
    [{ venue_id: feedVenue.id }, [[0, 0], [1, 100], [0, 0]]],
    [{ product_id: birch.id }, [[1, 50], [1, 50]]],
    [{ source: 'hn', venue_id: venue.id, product_id: pine.id }, [[2, 50], [1, 25], [1, 25]]],
  ]
  for (const [filters, expected] of breakdowns) {
    const view = await report(filters)
    assert.deepEqual(summarize(view.weeks.find(row => row.week_start === peak)).map(row => row.slice(1)), expected)
  }

  const args = { action: 'findings', week_start: all.peak_week }
  const behind = await person(tool, args)
  assert.equal(behind.total, 4, 'both copies are linked when they supply different name matches')
  assert.deepEqual(behind.items.map(item => item.title).sort(), ['A look at PineDesk', 'Apex Desk', 'Boreal Labs and Apex Desk', 'Boreal Labs, Apex Desk, and Cedar Suite'])
  assert.deepEqual(await ok(app.mcp(token, tool, args)), behind)
  const link = behind.items.find(item => item.title.includes('Cedar Suite'))
  assert.equal((await app.request('owner', `/app/listening?watch=${link.watch_id}&finding=${link.id}`)).status, 200)
  const list = { action: 'list', watch_id: watch.id, limit: 1 }
  assert.equal((await person('stump.findings.work', list)).items[0].id, 'trend-two')
  const focused = await person('stump.findings.work', { ...list, finding_id: 'trend-one' })
  assert.deepEqual(focused.items.map(item => item.id), ['trend-two', 'trend-one'], 'the peak link includes its finding without displacing the ranked result')
  assert.equal((await person('stump.findings.work', { ...list, finding_id: 'trend-overlap' })).items[0].id, 'trend-two', 'a deep link cannot fetch a finding from the wrong watch')
  const blocked = await person('stump.findings.work', { action: 'list', watch_id: overlap.id, finding_id: 'trend-block' })
  assert.equal(blocked.items.some(item => item.id === 'trend-block'), false, 'a deep link honors blocks on findings without a raw payload')
})

test('public Discourse watches match topics and posts, deduplicate by post ID, wait for the forum and show when sign-in is required', async () => {
  const source = { kind: 'discourse', url: forum.url, category: 'support', tag: 'integrations' }
  const viaApp = async (tool, args) => {
    const answer = await app.action('owner', tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const create = args => viaApp('stump.watches.manage', { action: 'create', ...args })
  const read = id => viaApp('stump.findings.work', { action: 'list', watch_id: id })
  const watch = await create({ name: 'Orbit CRM on Discourse', terms: { all: ['Orbit CRM'], none: ['hiring'] }, sources: [source] })
  assert.equal(watch.last_error, null)
  assert.equal(watch.poll.added, 2)
  assert.deepEqual(watch.sources.map(({ kind, url, category, tag }) => ({ kind, url, category, tag })), [source])
  const root = `${forum.url}/t/crm-setup/30`
  const listed = await findings(watch.id)
  assert.deepEqual(await read(watch.id), listed, 'the person and MCP findings doors return the same records')
  assert.deepEqual(listed.items.map(({ kind, author, url, thread_url, category, backfill }) => ({ kind, author, url, thread_url, category, backfill })).sort((a, b) => a.author.localeCompare(b.author)), [
    { kind: 'topic', author: 'michelle', url: root, thread_url: root, category: { id: 1, slug: 'support', name: 'Support' }, backfill: true },
    { kind: 'post', author: 'sam', url: `${root}/4`, thread_url: root, category: { id: 1, slug: 'support', name: 'Support' }, backfill: true },
  ])
  assert.equal(listed.items.find(item => item.author === 'sam').text, 'Orbit CRM works for us.')
  const searched = forum.state.requests.find(request => request.path === '/search.json')
  assert.match(searched.query, /"orbit crm".*category:1.*tags:integrations/i)

  assert.ok(forum.state.requests.some(request => request.path === '/t/30/posts.json'), 'search checks the full text when the blurb is clipped')
  const empty = await create({ name: 'Discourse watch without a match', terms: { all: ['no-such-match'] }, sources: [source] })
  assert.equal(empty.last_error, null, 'Discourse omits topics from an empty search result')
  assert.equal(empty.poll.sources[0].status, 'ok')
  assert.equal((await read(empty.id)).total, 0)

  const browseStart = forum.state.requests.length
  const browse = await manage({ action: 'create', name: 'Latest Discourse topics', terms: { none: ['hiring'] }, sources: [{ ...source, category: '1' }] })
  assert.equal(browse.last_error, null)
  assert.deepEqual((await read(browse.id)).items.map(item => item.author).sort(), ['michelle', 'off-topic', 'sam'])
  const browsePaths = forum.state.requests.slice(browseStart).map(request => request.path)
  assert.ok(browsePaths.includes('/c/community/support/1/l/latest.json'), 'a subcategory uses its full path')
  assert.ok(browsePaths.includes('/t/30/posts.json'))
  assert.ok(!forum.state.requests.some(request => /^\/t\/(31|32|34)\.json$/.test(request.path)), 'filtered topics are never opened')

  const listening = await app.request('owner', `/app/listening?watch=${watch.id}`)
  assert.equal(listening.status, 200)
  assert.match(await listening.text(), /Listening/)

  forum.movePost()
  assert.equal((await manage({ action: 'poll', watch_id: watch.id })).added, 0, 'new URLs for the same post IDs are duplicates')
  assert.equal((await read(watch.id)).total, 2)
  await manage({ action: 'block_author', source: 'discourse', handle: 'sam' })
  assert.deepEqual((await read(watch.id)).items.map(item => item.author), ['michelle'])
  await manage({ action: 'unblock_author', source: 'discourse', handle: 'sam' })

  for (const category of ['team-only', 'hidden-category']) {
    const start = forum.state.requests.length
    const privateWatch = await manage({ action: 'create', name: category, terms: { all: ['Orbit CRM'] }, sources: [{ ...source, category }] })
    assert.equal(privateWatch.sources[0].last_error.kind, 'auth_required')
    assert.match(privateWatch.sources[0].last_error.message, /require sign-in/i)
    assert.deepEqual(forum.state.requests.slice(start).map(request => request.path), ['/categories.json'])
    assert.equal((await findings(privateWatch.id)).total, 0)
  }
  forum.state.redirectToLogin = true
  try {
    const start = forum.state.requests.length
    const redirected = await manage({ action: 'poll', watch_id: watch.id })
    assert.equal(redirected.sources[0].error.kind, 'auth_required')
    assert.deepEqual(forum.state.requests.slice(start).map(request => request.path), ['/categories.json'])
  } finally { forum.state.redirectToLogin = false }

  forum.state.retryAfter = '120'
  try {
    const limited = await manage({ action: 'poll', watch_id: watch.id })
    assert.equal(limited.sources[0].error.kind, 'rate_limited')
    assert.equal(limited.sources[0].error.status, 429)
    const status = await viaApp('stump.watches.manage', { action: 'get', watch_id: watch.id })
    const next = status.sources[0].next_poll_at
    assert.equal(next, limited.sources[0].error.retry_at)
    const wait = Date.parse(next) - Date.now()
    assert.ok(wait > 100_000 && wait <= 120_000, 'the source reports the forum’s retry time')
    assert.equal(status.next_poll_at, next)
    const start = forum.state.requests.length
    const deferredStatus = await viaApp('stump.watches.manage', { action: 'get', watch_id: empty.id })
    assert.equal(deferredStatus.sources[0].forum_retry_at, next, 'another watch sees the forum’s backoff before it checks again')
    assert.ok(Date.parse(deferredStatus.sources[0].next_poll_at) >= Date.parse(next))
    assert.equal(deferredStatus.next_poll_at, deferredStatus.sources[0].next_poll_at)
    const retry = await manage({ action: 'poll', watch_id: watch.id })
    const sibling = await manage({ action: 'poll', watch_id: browse.id })
    assert.equal(retry.sources[0].status, 'waiting')
    assert.equal(sibling.sources[0].status, 'waiting')
    assert.equal(retry.sources[0].next_poll_at, next)
    assert.ok(Date.parse(sibling.sources[0].next_poll_at) >= Date.parse(next))
    const deferred = await create({ name: 'Discourse watch during Retry-After', sources: [source] })
    assert.equal(deferred.poll.sources[0].status, 'waiting')
    assert.equal(deferred.sources[0].next_poll_at, next)
    assert.equal(forum.state.requests.length, start, 'no watch calls the forum again during Retry-After')
    assert.equal((await findings(watch.id)).total, 2, 'earlier findings stay visible')

    const otherForum = discourseEdge()
    const other = await stump({ edge: otherForum.edge })
    try {
      await other.owner()
      const foreign = await other.action('owner', 'stump.watches.manage', { action: 'get', watch_id: watch.id })
      assert.equal(foreign.status, 404, 'another installation cannot read the watch')
      const own = await other.action('owner', 'stump.watches.manage', { action: 'create', name: 'Other company forum watch', sources: [source] })
      assert.equal(own.status, 200)
      assert.equal(own.body.result.poll.sources[0].status, 'ok', 'another installation has its own backoff state')
    } finally { await other.stop() }
  } finally { forum.state.retryAfter = null }
  assert.ok(forum.state.requests.every(request => request.method === 'GET' && !request.authenticated))
})
