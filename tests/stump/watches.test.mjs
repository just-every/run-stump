import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

// The watches flows through their public doors with only the providers faked at the network edge (tests/stump/watch-edge.mjs).
const secret = randomBytes(16).toString('hex')
const slackAddress = `https://hooks.slack.com/services/T${randomBytes(4).toString('hex')}/B${randomBytes(4).toString('hex')}/${randomBytes(12).toString('hex')}`
const fake = watchEdge({ webhookSecret: secret })
const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }

let app, token
before(async () => {
  app = await stump({ edge: fake.edge })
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

test('public Stack Exchange watches match site, tag and terms, honour API backoff, and offer a facts-only hand-off', async () => {
  const person = async (tool, args) => {
    const answer = await app.action('owner', tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const owner = await app.owner()
  const product = await person('stump.brand.manage', { action: 'product_create', name: 'Orbit' })
  const claim = await person('stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id, text: 'Orbit imports CSV records',
    kind: 'allowed', proof: { url: 'https://orbit.example/docs/import' }, review_on: '2099-01-01' })
  const venue = await person('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Stack Overflow', status: 'ready', url: 'https://stackoverflow.com/' })
  await person('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: { value: 'members_only' }, ai_text: { value: 'banned', source_url: 'https://stackoverflow.com/help/gen-ai-policy', read_at: '2026-11-01' } } })
  await person('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle: 'orbit_staff', joined_on: '2024-01-15' })

  const sources = ['stackoverflow', 'superuser'].map(site => ({ kind: 'stackexchange', site, tags: ['crm'] }))
  const watch = await person('stump.watches.manage', { action: 'create', name: 'Orbit in public Q&A', terms: { all: ['orbit'] },
    sources, product_ids: [product.id], interval_minutes: 5 })
  assert.ok(watch.poll.sources.every(source => source.status === 'ok'), JSON.stringify(watch.poll.sources))
  assert.deepEqual(watch.sources.map(({ site, tags }) => ({ site, tags })), sources.map(({ site, tags }) => ({ site, tags })))
  const listed = (await findings(watch.id)).items
  assert.deepEqual(listed.map(item => item.url).sort(), ['https://stackoverflow.com/a/21', 'https://stackoverflow.com/a/22', 'https://stackoverflow.com/q/10', 'https://superuser.com/q/10'])
  assert.deepEqual(new Set(fake.state.stackExchange.map(request => request.site)), new Set(['stackoverflow', 'superuser']))
  assert.ok(fake.state.stackExchange.every(request => !request.key && !request.authorized))
  assert.ok(fake.state.stackExchange.filter(request => ['/2.3/questions', '/2.3/search/excerpts'].includes(request.path)).every(request => request.tags === 'crm'))
  const question = listed.find(item => item.url === 'https://stackoverflow.com/q/10')
  assert.deepEqual([question.kind, question.author, question.points, question.tags], ['question', 'Ada & Co', 7, ['crm', 'csv']])
  const answer = listed.find(item => item.url === 'https://stackoverflow.com/a/22')
  assert.deepEqual([answer.kind, answer.thread_url, answer.title, answer.text, answer.author, answer.points, answer.tags],
    ['answer', 'https://stackoverflow.com/q/11', 'What is a reliable export format?', 'We export Orbit data as CSV.', 'Lin', 4, ['crm']])
  assert.deepEqual(answer.venue, { id: venue.id, name: venue.name })
  assert.deepEqual(answer.routes, ['handoff_brief', 'dismiss'])
  const lin = { source: 'stackexchange', handle: 'Lin' }
  await manage({ action: 'block_author', ...lin })
  assert.equal((await findings(watch.id)).total, listed.length - 2)
  await manage({ action: 'unblock_author', ...lin })
  assert.equal((await findings(watch.id)).total, listed.length)
  const brief = await person('stump.handoffs.prepare', { action: 'prepare', venue_id: answer.venue.id, person_id: owner.id, product_id: product.id,
    thread_url: answer.url, due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire', generate: true })
  assert.deepEqual([brief.route, brief.thread_url, brief.draft_text, brief.own_words_required], ['handoff_brief', answer.url, null, true])
  assert.deepEqual(brief.facts.map(fact => fact.claim_id), [claim.id])
  assert.ok(brief.talking_points.includes(claim.text))
  assert.equal(brief.history[0].detail.text_not_used.rule, 'D-3')
  assert.equal((await manage({ action: 'poll', watch_id: watch.id })).added, 0)
  assert.deepEqual(new Set((await findings(watch.id)).items.map(item => item.id)), new Set(listed.map(item => item.id)))

  // A success envelope may say to wait and still carry a newly matching post.
  fake.addStackAnswer(11, 23, 'Orbit also exports archived contacts.')
  fake.state.fail.stackexchange_backoff = 600
  const now = Date.now(), before = fake.state.stackExchange.length
  const poll = await manage({ action: 'poll', watch_id: watch.id })
  assert.deepEqual(poll.sources.map(source => [source.status, source.added]), [['ok', 1], ['waiting', 0]])
  assert.equal(fake.state.stackExchange.slice(before).filter(request => request.path.endsWith('/answers')).length, 1, 'backoff stops the next answers page')
  const next = Date.parse((await manage({ action: 'get', watch_id: watch.id })).next_poll_at)
  assert.ok(next >= now + 600_000 && next < Date.now() + 601_000, 'next check shows the provider delay beyond the five-minute interval')
  const afterBackoff = fake.state.stackExchange.length
  const waiting = await manage({ action: 'poll', watch_id: watch.id })
  assert.ok(waiting.sources.every(source => source.status === 'waiting'))
  assert.equal(Date.parse(waiting.next_poll_at), next)
  await manage({ action: 'update', watch_id: watch.id, sources: [] })
  const another = await manage({ action: 'create', name: 'Another watch', terms: { any: ['orbit'] }, sources: [sources[0]] })
  assert.equal(another.poll.sources[0].status, 'waiting', 'a second watch still shares the backoff after the original sources are removed')
  assert.equal(fake.state.stackExchange.length, afterBackoff, 'manual check and new watch backfill make no requests during backoff')
  assert.equal((await findings(watch.id)).total, listed.length + 1)
})

test('Stack Exchange polls serialize per installation, retry interrupted history and use its optional API key safely', async t => {
  const fixture = watchEdge({})
  const applicationKey = randomBytes(18).toString('base64url')
  fixture.addOlderStackAnswer(11, 25, 'Orbit previously exported these contacts.')
  fixture.state.fail.stackexchange_backoff = 1
  let started, resume
  const requestStarted = new Promise(resolve => { started = resolve })
  const release = new Promise(resolve => { resume = resolve })
  let held = false, redirect = false, otherRequests = 0
  const keyed = await stump({ bindings: { STUMP_STACK_EXCHANGE_KEY: applicationKey }, edge: async request => {
    const url = new URL(request.url)
    if (url.origin !== 'https://api.stackexchange.com') { otherRequests++; return null }
    assert.ok(url.searchParams.get('key') === applicationKey, 'only the installation’s fixture credential is sent')
    if (redirect) return Response.redirect('https://redirect.example.test/')
    if (!held) { held = true; started(); await release }
    return fixture.edge(request)
  } })
  t.after(() => { resume(); return keyed.stop() })
  await keyed.owner()
  const person = async (tool, args) => {
    const answer = await keyed.action('owner', tool, args)
    assert.ok(!JSON.stringify(answer).includes(applicationKey), 'the credential is absent from action responses')
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const create = name => person('stump.watches.manage', { action: 'create', name, terms: { all: ['orbit'] },
    sources: [{ kind: 'stackexchange', site: 'stackoverflow', tags: ['crm'] }, { kind: 'stackexchange', site: 'superuser', tags: ['crm'] }] })
  const creating = create('Keyed watch')
  await Promise.race([requestStarted, creating.then(watch => assert.fail(`Expected a Stack Exchange request. Poll statuses: ${watch.poll.sources.map(source => source.status).join(', ')}`))])
  let competing
  try { competing = await create('Concurrent watch') } finally { resume() }
  assert.ok(competing.poll.sources.every(source => source.status === 'waiting'), 'a second watch cannot poll the provider while a request is in flight')
  const watch = await creating
  assert.deepEqual(watch.poll.sources.map(source => source.status), ['ok', 'waiting'])
  assert.equal(watch.sources[0].backfilled_at, null, 'a backoff between pages leaves the backfill pending')
  assert.ok(fixture.state.stackExchange.every(request => request.key && !request.authorized))

  const wait = Math.max(0, Date.parse(watch.poll.sources[1].next_poll_at) - Date.now())
  // The successful source still has a regular interval. A manual check only waits for provider backoff.
  await new Promise(resolve => setTimeout(resolve, Math.min(wait + 50, 1_100)))
  fixture.state.fail.stackexchange_backoff = 0
  const check = () => person('stump.watches.manage', { action: 'poll', watch_id: watch.id })
  const read = () => person('stump.findings.work', { action: 'list', watch_id: watch.id })
  await check()
  const items = (await read()).items
  const recovered = items.find(item => item.url === 'https://stackoverflow.com/a/25')
  assert.ok(recovered?.backfill, 'the older answer missed during backoff is collected as history')
  assert.equal((await check()).added, 0)

  fixture.addIndexedStackAnswer(13, 26, 'Orbit can index PDF attachments.')
  const manyTerms = await person('stump.watches.manage', { action: 'create', name: 'Many terms', terms: { any: ['absent', 'unknown', 'orbit'] },
    sources: [{ kind: 'stackexchange', site: 'stackoverflow', tags: ['crm'] }] })
  const readMany = () => person('stump.findings.work', { action: 'list', watch_id: manyTerms.id })
  assert.ok(!(await readMany()).items.some(item => item.url === 'https://stackoverflow.com/a/26'))
  await person('stump.watches.manage', { action: 'poll', watch_id: manyTerms.id })
  const matched = (await readMany()).items
  assert.ok(matched.some(item => item.url === 'https://stackoverflow.com/a/26'), 'later terms reach indexed answers outside the recent questions page')

  const erased = await person('stump.data.erase', { action: 'erase', subject: { kind: 'engager', handles: { stackexchange: 'stackoverflow.com:12' } } })
  assert.equal(erased.removed.findings, 2)
  await person('stump.watches.manage', { action: 'backfill', watch_id: watch.id })
  const remaining = (await read()).items.map(item => item.url)
  assert.ok(!remaining.includes('https://stackoverflow.com/q/10') && remaining.includes('https://superuser.com/q/10'))

  redirect = true
  const othersBefore = otherRequests
  const redirected = await check()
  assert.ok(redirected.sources.every(source => source.error?.status === 302))
  assert.equal(otherRequests, othersBefore, 'a response redirect cannot send a keyed request to another host')

  redirect = false
  fixture.state.fail.stackexchange_quota = true
  const beforeQuota = fixture.state.stackExchange.length, quotaStart = Date.now()
  const exhausted = await check()
  assert.deepEqual(exhausted.sources.map(source => source.status), ['ok', 'waiting'])
  assert.ok(Date.parse(exhausted.next_poll_at) >= quotaStart + 86_400_000)
  assert.ok((await check()).sources.every(source => source.status === 'waiting'))
  assert.equal(fixture.state.stackExchange.length, beforeQuota + 1, 'the quota applies to subsequent requests on both sites')
})
