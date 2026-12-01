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
const person = async (who, tool, args) => {
  const answer = await app.action(who, tool, args)
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  return answer.body.result
}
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

test('a Hacker News opportunity stays brief-only and opens its exact Ledger entry after reload', async () => {
  const work = 'stump.findings.work'
  const owner = await app.owner()
  const memberEmail = app.email('listening')
  const member = await person('owner', 'stump.team.manage', { action: 'invite', role: 'contributor', connection: 'employee', email: memberEmail, display_name: 'Listening member' })
  assert.equal(await app.signIn('listening', memberEmail), 303)
  const product = await person('owner', 'stump.brand.manage', { action: 'product_create', name: 'Opportunity fixture', tone: 'plain' })
  const venue = await person('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', name: 'Hacker News', url: 'https://news.ycombinator.com/', platform: 'hn', status: 'ready' })
  await person('owner', 'stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: { value: 'api' }, ai_text: { value: 'allowed' } } })
  await person('owner', 'stump.venues.members', { action: 'add', venue_id: venue.id, person_id: member.id, handle: 'listeningmember', joined_on: '2024-01-15' })
  const watch = await manage({ action: 'create', name: 'Listening opportunity', terms: { any: ['five person team'] }, sources: [{ kind: 'hn' }], product_ids: [product.id] })
  const finding = (await findings(watch.id)).items.find(item => item.author === 'devfounder')
  assert.ok(finding)
  const assignment = { action: 'assign', finding_id: finding.id, owner_id: member.id, due_at: new Date(Date.now() + 86_400_000).toISOString() }
  for (const route of ['handoff_draft', 'publish']) {
    const disallowed = await app.mcp(token, work, { ...assignment, owner_id: owner.id, route })
    assert.equal(disallowed.error?.code, 'route_closed')
  }
  const asContributor = await app.action('listening', work, { ...assignment, owner_id: owner.id, route: 'handoff_brief' })
  assert.equal(asContributor.body.code, 'forbidden')
  const assigned = await person('listening', work, { ...assignment, route: 'handoff_brief' })
  assert.equal((await ok(app.mcp(token, work, { ...assignment, route: 'handoff_brief' }))).id, assigned.id)
  assert.deepEqual([assigned.id, assigned.owner_id, assigned.due_at, assigned.route, assigned.state, assigned.ledger_id],
    [finding.id, member.id, assignment.due_at, 'handoff_brief', 'assigned', null])
  const apiReply = await app.action('owner', 'stump.drafts.write', { action: 'create', opportunity_id: assigned.id, format: 'reply', text: 'Disallowed reply' })
  assert.equal(apiReply.body.code, 'route_closed')

  const handoffArgs = { action: 'prepare', opportunity_id: assigned.id, product_id: product.id, lapse: 'expire', generate: true }
  assert.equal((await app.action('owner', 'stump.handoffs.prepare', { ...handoffArgs, person_id: owner.id })).body.field, 'person_id')
  const brief = await person('owner', 'stump.handoffs.prepare', handoffArgs)
  assert.deepEqual([brief.route, brief.person_id, brief.due_at, brief.thread_url, brief.draft_text, brief.opportunity_id, brief.state],
    ['handoff_brief', member.id, assigned.due_at, finding.url, null, assigned.id, 'open'])
  assert.ok(brief.talking_points.length)
  assert.equal(brief.history[0].detail.text_not_used.field, 'generate')
  assert.equal((await person('owner', 'stump.handoffs.prepare', handoffArgs)).id, brief.id, 'a retry opens the same hand-off')

  const posted = await person('listening', 'stump.handoffs.check_link', { action: 'record', handoff_id: brief.id, url: 'https://news.ycombinator.com/item?id=9191' })
  assert.deepEqual([posted.state, posted.confirmation], ['posted', 'network'])
  const listeningUrl = `/app/listening?watch=${watch.id}&finding=${finding.id}`
  for (let reload = 0; reload < 2; reload++) {
    assert.equal((await app.request('owner', listeningUrl)).status, 200)
    const fresh = await person('owner', work, { action: 'list', watch_id: watch.id, finding_id: assigned.id, limit: 1 })
    const opportunity = fresh.items.find(item => item.id === assigned.id).opportunity
    assert.deepEqual([opportunity.id, opportunity.state, opportunity.handoff_id, opportunity.ledger_id], [assigned.id, 'completed', brief.id, posted.ledger_id])
  }
  assert.equal((await app.request('owner', `/app/ledger?entry=${posted.ledger_id}`)).status, 200)
  const entry = await person('owner', 'stump.ledger.search', { action: 'get', entry_id: posted.ledger_id })
  assert.deepEqual([entry.id, entry.url, entry.opportunity], [posted.ledger_id, posted.url, { watch_id: watch.id, finding_id: assigned.id }])
})

test('an assigned Bluesky reply uses the finding as its target and tracks the published Ledger outcome', async () => {
  const owner = await app.owner()
  const venue = await person('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', name: 'Bluesky', url: 'https://bsky.app/', platform: 'bluesky', status: 'ready' })
  await person('owner', 'stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: { value: 'api' } } })
  const watch = await manage({ action: 'create', name: 'Bluesky opportunity', terms: { any: ['recommendations'] }, sources: [{ kind: 'bluesky' }] })
  const finding = (await findings(watch.id)).items.find(item => item.source === 'bluesky')
  assert.ok(finding?.routes.includes('publish'))
  const accountTool = 'stump.accounts.connect'
  const connection = await person('owner', accountTool, { action: 'start', network: 'bluesky', owner: 'company', handle: fake.did })
  const { account } = await person('owner', accountTool, { action: 'complete', connection_id: connection.connection_id, app_password: randomBytes(12).toString('hex') })
  const opportunity = await person('owner', 'stump.findings.work', { action: 'assign', finding_id: finding.id, owner_id: owner.id,
    due_at: new Date(Date.now() + 86_400_000).toISOString(), route: 'publish' })
  const args = { action: 'create', format: 'reply', opportunity_id: opportunity.id, account_id: account.id,
    text: 'Decide first which customer tasks should take fewer steps.' }
  const wrongThread = await app.action('owner', 'stump.drafts.write', { ...args, reply_to: { url: 'https://bsky.app/profile/unrelated.example/post/123' } })
  assert.equal(wrongThread.body.field, 'reply_to')
  const [draft, repeated] = await Promise.all([person('owner', 'stump.drafts.write', args), person('owner', 'stump.drafts.write', args)])
  assert.equal(draft.id, repeated.id)
  assert.equal(draft.reply_to.url, finding.url)
  const published = await person('owner', 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id: account.id })
  assert.equal(published.outcome, 'posted', JSON.stringify(published.item.error))
  assert.equal(fake.written.size, 1)
  assert.equal(fake.written.values().next().value.value.reply.parent.uri, 'at://did:plc:aaa/app.bsky.feed.post/3kaaa')

  const fresh = (await findings(watch.id)).items.find(item => item.id === finding.id).opportunity
  assert.deepEqual([fresh.id, fresh.state, fresh.reply_item_id], [opportunity.id, 'completed', draft.id])
  const exact = await person('owner', 'stump.ledger.search', { action: 'get', entry_id: fresh.ledger_id })
  assert.deepEqual([exact.url, exact.opportunity], [published.item.url, { watch_id: watch.id, finding_id: opportunity.id }])
})
