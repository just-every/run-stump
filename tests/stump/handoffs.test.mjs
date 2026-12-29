import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { jpeg } from './local-week/meta.mjs'

// The company's AI provider and Bluesky's public AppView, faked at the network
// edge in their published shapes; every request is kept so the test can see that
// none reached Reddit. Everything else runs through Stump's own doors.
const AI = 'https://ai.synthetic-stump.example'
const seen = []
const posts = new Map()
const mastodon = 'https://mastodon.synthetic-stump.example'
const statuses = new Map()
const embeds = new Map()
const handles = new Map([['someone.bsky.social', 'did:plc:someone'], ['maya.synthetic.bsky.social', 'did:plc:maya'], ['synthetic-builders.bsky.social', 'did:plc:venue']])
async function edge(request) {
  seen.push(request.url)
  if (request.url === `${AI}/v1/chat/completions`) {
    const body = await request.json(), brief = JSON.parse(body.messages.at(-1).content)
    const content = JSON.stringify({ text: `Recurring bookings landed in ${brief.product?.name ?? 'Brightwell'} 3.2. https://brightwell.example/changelog/3-2` })
    return Response.json({ object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content } }], usage: { prompt_tokens: 90, completion_tokens: 20 } })
  }
  const url = new URL(request.url)
  if (url.origin === 'https://public.api.bsky.app' && url.pathname === '/xrpc/app.bsky.feed.getPostThread') {
    const post = posts.get(url.searchParams.get('uri'))
    return post ? Response.json({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post } }) : Response.json({ error: 'NotFound', message: 'Post not found' }, { status: 400 })
  }
  if (url.origin === 'https://public.api.bsky.app' && url.pathname === '/xrpc/com.atproto.identity.resolveHandle') {
    const did = handles.get(url.searchParams.get('handle'))
    return did ? Response.json({ did }) : Response.json({ error: 'InvalidRequest', message: 'Unable to resolve handle' }, { status: 400 })
  }
  if (url.origin === mastodon && url.pathname.startsWith('/api/v1/statuses/')) {
    return Response.json(statuses.get(url.pathname) ?? { error: 'Record not found' }, { status: statuses.has(url.pathname) ? 200 : 404 })
  }
  if (url.origin === 'https://publish.twitter.com' && url.pathname === '/oembed') {
    return Response.json(embeds.get(url.searchParams.get('url')) ?? { error: 'Not found' })
  }
  return null
}

let app
before(async () => { app = await stump({ bindings: { AI_ENABLED: 'true', AI_BASE_URL: `${AI}/v1`, AI_API_KEY: `synthetic-stump-${Date.now()}`, AI_MODEL: 'synthetic-stump-model' }, edge }) })
after(() => app?.stop())

const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
const sourced = value => ({ value, source_url: 'https://synthetic-stump-1.example/rules', read_at: '2026-10-28' })
const DAY = 86_400_000
const week = n => { const now = new Date(), monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - ((now.getUTCDay() + 6) % 7) * DAY; return monday + n * 7 * DAY }

/** The owner, people who post by hand, a product with a claim, and the company's link rules. */
async function team(labels) {
  const owner = await app.owner()
  ok(await app.action('owner', 'stump.team.manage', { action: 'update', person_id: owner.id, connection: 'founder' }))
  const people = {}
  for (const [label, name, connection] of labels) {
    const email = app.email(label)
    people[label] = ok(await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: name, role: 'poster', connection }))
    assert.equal(await app.signIn(label, email), 303)
  }
  const product = ok(await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: `Brightwell ${labels[0][0]}`, tone: 'plain' }))
  const claim = ok(await app.action('owner', 'stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id, text: 'Recurring bookings in 3.2', kind: 'allowed', proof: { url: 'https://brightwell.example/changelog/3-2' }, review_on: '2099-01-01' }))
  ok(await app.action('owner', 'stump.links.manage', { action: 'set_rules', own_domains: ['brightwell.example'], mediums: { published: 'social', handoff: 'community' } }))
  return { owner, people, product, claim }
}
async function venue(fields, rules, members = [], limit = null) {
  const made = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', status: 'ready', ...fields }))
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: made.id, rules }))
  if (limit) ok(await app.action('owner', 'stump.venues.fit', { action: 'set_limit', venue_id: made.id, limit }))
  for (const [person, handle] of members) ok(await app.action('owner', 'stump.venues.members', { action: 'add', venue_id: made.id, person_id: person.id, handle, joined_on: '2024-01-15', karma: 500 }))
  return made
}

test('a member gets a brief and a draft for a venue that keeps posting for its members, and the link they post is checked onto the ledger', async () => {
  const { people: { maya, priya }, product, claim } = await team([['maya', 'Maya Chen', 'employee'], ['priya', 'Priya Nair', 'friend']])
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Wren' })).body
  const thread = 'https://www.reddit.com/r/synthetic1/comments/abc123/weekly_thread/'
  const subreddit = await venue({ kind: 'subreddit', name: 'r/synthetic1', url: 'https://www.reddit.com/r/synthetic1/', platform: 'reddit' },
    { posting: sourced('members_only'), ai_text: sourced('allowed_with_disclosure'), self_promotion: { ...sourced('thread'), thread_url: thread } }, [[maya, 'maya_bw'], [priya, 'priya_n']], { posts: 1, per: 'week' })
  const noAi = await venue({ kind: 'forum', name: 'Synthetic makers', url: 'https://synthetic-stump-makers.example/' }, { posting: sourced('members_only'), ai_text: sourced('banned'), gates: sourced({ approval: true }) })
  const bluesky = await venue({ kind: 'forum', name: 'Synthetic builders on Bluesky', url: 'https://bsky.app/profile/synthetic-builders.bsky.social', platform: 'bluesky' }, { posting: sourced('members_only'), ai_text: sourced('allowed') }, [[maya, 'maya.synthetic.bsky.social']])
  const prepare = (who, args) => app.action(who, 'stump.handoffs.prepare', { action: 'prepare', product_id: product.id, lapse: 'expire', ...args })

  // The agent prepares Maya's draft in her voice, with the facts, her disclosure and the venue's rules; only generation reaches the AI provider.
  const drafted = await app.mcp(token, 'stump.handoffs.prepare', { action: 'prepare', venue_id: subreddit.id, person_id: maya.id, product_id: product.id, thread_url: thread, due_at: new Date(week(1) + 3 * DAY).toISOString(), lapse: 'expire', generate: true, campaign: 'launch' })
  const handoff = drafted.result.structuredContent
  assert.equal(handoff.state, 'open'); assert.equal(handoff.route, 'handoff_draft')
  // Its draft is aimed at the venue's weekly thread, so the self-promotion rule holds neither the hand-off nor its draft.
  assert.ok(!handoff.flags.some(flag => flag.code === 'venue_rule'), JSON.stringify(handoff.flags))
  assert.ok(handoff.draft_text.startsWith(handoff.disclosure_line), handoff.draft_text)
  assert.match(handoff.draft_text, /brightwell\.example\/changelog\/3-2\?[^ ]*utm_medium=community/)
  assert.deepEqual(handoff.facts.map(fact => fact.claim_id), [claim.id])
  assert.deepEqual(drafted.result._meta['com.runeditrun/decision'].classes.map(({ class: kind, facts }) => [kind, facts]),
    [['external', { measure: 1, provider: new URL(AI).hostname, counterparty: 'known' }]])
  assert.match(handoff.delivery.step, /by hand/)
  assert.equal(handoff.delivery.source_url, sourced().source_url)

  // Where AI text is banned, asking for a draft gets the brief: no AI call, talking points and facts, and someone not yet a member joins first.
  const asked = seen.length
  const brief = ok(await prepare('owner', { venue_id: noAi.id, person_id: maya.id, due_at: new Date(week(1)).toISOString(), generate: true }))
  assert.ok(!seen.slice(asked).some(url => url.startsWith(AI)))
  assert.equal(brief.state, 'join_first'); assert.equal(brief.draft_text, null); assert.ok(brief.talking_points.length && brief.join_steps.length && brief.own_words_required)
  assert.equal(brief.history[0].detail.text_not_used.rule, 'D-3')
  // A friend recommending the product gets talking points only and must attest, with no AI call.
  const friend = ok(await prepare('owner', { venue_id: subreddit.id, person_id: priya.id, thread_url: thread, due_at: new Date(week(2) + 2 * DAY).toISOString(), recommends: true, generate: true }))
  assert.equal(friend.attestation_required, true); assert.equal(friend.draft_text, null); assert.equal(friend.history[0].detail.text_not_used.rule, 'D-8')
  assert.ok(!seen.slice(asked).some(url => url.startsWith(AI)))
  // The venue's shared limit counts across people and products: a full week holds the hand-off with the next open date.
  const full = ok(await prepare('owner', { venue_id: subreddit.id, person_id: priya.id, thread_url: thread, due_at: new Date(week(1) + 4 * DAY).toISOString() }))
  assert.deepEqual([full.state, full.hold.rule, full.next_open_at], ['held', 'shared_limit', new Date(week(3)).toISOString()])
  // Skipping records the reason and frees the place; the hand-off the limit held is back in the queue.
  const spare = ok(await prepare('owner', { venue_id: subreddit.id, person_id: maya.id, thread_url: thread, due_at: new Date(week(3) + DAY).toISOString() }))
  const waiting = ok(await prepare('owner', { venue_id: subreddit.id, person_id: priya.id, thread_url: thread, due_at: new Date(week(3) + 2 * DAY).toISOString() }))
  assert.deepEqual([waiting.state, waiting.hold.rule], ['held', 'shared_limit'])
  assert.equal(ok(await app.action('maya', 'stump.handoffs.manage', { action: 'skip', handoff_id: spare.id, reason: 'Nothing new that week.' })).history.at(-1).detail.reason, 'Nothing new that week.')
  assert.equal(ok(await app.action('owner', 'stump.handoffs.manage', { action: 'get', handoff_id: waiting.id })).state, 'open')

  // Maya's queue holds only her own, by due date; the disclosure cannot be edited out of her draft.
  const queue = ok(await app.action('maya', 'stump.handoffs.manage', { action: 'queue' })).items.filter(item => item.state !== 'skipped')
  assert.ok(queue.every(item => item.person_id === maya.id) && queue.every((item, index) => index === 0 || item.due_at >= queue[index - 1].due_at), JSON.stringify(queue.map(item => item.due_at)))
  const edited = await app.action('maya', 'stump.handoffs.manage', { action: 'edit', handoff_id: handoff.id, draft_text: 'Recurring bookings landed in Brightwell maya 3.2.' })
  assert.deepEqual([edited.body.code, edited.body.rule], ['disclosure_required', 'D-2'])

  // Only Maya records, with a link in the venue; Reddit is confirmed by her, with no request to reddit.com.
  const record = (who, args) => app.action(who, 'stump.handoffs.check_link', { action: 'record', ...args })
  assert.equal((await record('maya', { handoff_id: handoff.id, url: 'https://www.reddit.com/r/other/comments/zz/post/' })).body.code, 'link_not_on_venue')
  const url = `${thread}c1/`
  assert.equal((await record('owner', { handoff_id: handoff.id, url })).body.code, 'forbidden')
  assert.equal((await record('maya', { handoff_id: handoff.id, url: 'https://www.reddit.com/r/synthetic1/comments/other/a_thread/c1/' })).body.code, 'link_not_on_venue')
  assert.equal((await record('maya', { handoff_id: handoff.id, url: thread })).body.code, 'link_not_on_venue')
  const mayaAgent = (await app.json('maya', '/app/api/agent-credentials', { name: 'Synthetic Recorder' })).body.token
  const before = seen.length
  const receipt = { action: 'record', handoff_id: handoff.id, url }
  const submitted = await app.mcp(mayaAgent, 'stump.handoffs.check_link', receipt)
  assert.equal(submitted.error, null, JSON.stringify(submitted.error))
  const posted = submitted.result.structuredContent
  assert.deepEqual([posted.state, posted.confirmation], ['posted', 'person'])
  const ledger = async (entry_id, who = 'owner') => ok(await app.action(who, 'stump.ledger.search', { action: 'get', entry_id }))
  const entry = await ledger(posted.ledger_id, 'maya')
  assert.deepEqual([entry.route, entry.person_id, entry.venue_id, entry.by], ['handed_off', maya.id, subreddit.id, 'Wren for Maya Chen'])
  assert.equal(entry.text, null)
  assert.equal(entry.handoff_proof.text.source, 'unknown')
  assert.equal(entry.handoff_proof.link.agent.name, 'Synthetic Recorder')
  assert.equal(entry.handoff_proof.prepared.handoff_revision, handoff.revision)
  assert.equal(entry.handoff_proof.prepared.item_revision, entry.revision)
  assert.equal(entry.handoff_proof.prepared.text.includes('Recurring bookings landed'), true)
  assert.equal(ok(await record('maya', { ...receipt, url: 'https://old.reddit.com/r/SYNTHETIC1/comments/abc123/another_title/c1?utm_medium=receipt' })).ledger_id, posted.ledger_id)
  assert.equal((await record('maya', { ...receipt, url: `${thread}c2/` })).body.code, 'link_conflict')
  assert.equal((await record('maya', { ...receipt, own_words: 'Recurring bookings landed in Brightwell maya.' })).body.rule, 'D-2')
  assert.equal((await app.mcp(mayaAgent, 'stump.handoffs.check_link', { ...receipt, own_words: 'I wrote this.' })).error.rule, 'D-1')
  assert.equal((await app.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: entry.id, text: 'Unattested replacement', note: 'Accuracy' })).body.code, 'conflict')
  assert.equal((await app.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: entry.id, url: `${thread}c2/`, note: 'Move' })).body.code, 'conflict')
  const actual = `${handoff.draft_text}\n`
  const retries = await Promise.all([record('maya', { ...receipt, own_words: actual }), record('maya', { ...receipt, own_words: actual })])
  assert.deepEqual(retries.map(answer => ok(answer).text_updated === true).sort(), [false, true])
  const amended = await ledger(entry.id)
  assert.equal(amended.text, actual)
  assert.equal(amended.handoff_proof.text.person_id, maya.id)
  assert.deepEqual(amended.versions.map(version => version.text), [null, actual])
  assert.deepEqual(seen.slice(before), [])

  // The friend attests herself; her agent cannot.
  const priyaAgent = (await app.json('priya', '/app/api/agent-credentials', { name: 'Priya agent' })).body.token
  assert.equal((await app.mcp(priyaAgent, 'stump.handoffs.check_link', { action: 'record', handoff_id: friend.id, url: `${thread}c3/` })).error?.rule, 'D-8')
  assert.equal((await record('priya', { handoff_id: friend.id, url: `${thread}c3/`, own_words: 'Disclosure: I am a friend of the team. It saved our desk an hour a day.' })).body.code, 'attestation_required')
  const friendReceipt = { handoff_id: friend.id, url: `${thread}c3/`, own_words: 'Disclosure: I am a friend of the team. It saved our desk an hour a day.', attest_own_words: true }
  const friendPost = ok(await record('priya', friendReceipt))
  assert.equal(friendPost.state, 'posted')
  const friendCorrection = 'Disclosure: I am a friend of the team. It saved us time when scheduling.'
  assert.equal((await record('priya', { ...friendReceipt, own_words: friendCorrection, attest_own_words: false })).body.rule, 'D-8')
  assert.equal(ok(await record('priya', { ...friendReceipt, own_words: friendCorrection })).text_updated, true)
  const friendEntry = await ledger(friendPost.ledger_id)
  assert.deepEqual(friendEntry.versions.map(version => version.text), [friendReceipt.own_words, friendCorrection])
  assert.equal(friendEntry.handoff_proof.text.own_words_attested, true)

  // A draft that nearly repeats the posted one is held, naming the ledger entry and the hand-off that posted it, until Maya rewrites it (STUMP-TRUTH-004).
  const root = 'https://bsky.app/profile/synthetic-builders.bsky.social/post/thread'
  const repeat = ok(await prepare('owner', { venue_id: bluesky.id, person_id: maya.id, due_at: new Date(week(1)).toISOString(), generate: true, thread_url: root }))
  assert.deepEqual([repeat.state, repeat.hold.rule, repeat.hold.matches.map(match => [match.id, match.url, match.handoff_id])], ['held', 'STUMP-TRUTH-004', [[posted.ledger_id, posted.url, handoff.id]]])
  assert.deepEqual([repeat.hold.window_days, repeat.hold.change_window.action, typeof repeat.hold.matches[0].posted_at], [30, 'set_duplicate_window', 'string'])
  const sky = ok(await app.action('maya', 'stump.handoffs.manage', { action: 'edit', handoff_id: repeat.id, draft_text: `${repeat.disclosure_line} We moved our standing appointments over this week and nothing double-booked.` }))
  assert.deepEqual([sky.state, sky.hold], ['open', null])

  // Bluesky is read back from the AppView: its author must be Maya's handle, and the ledger keeps the text as posted.
  posts.set('at://did:plc:someone/app.bsky.feed.post/3kaa', { uri: 'at://did:plc:someone/app.bsky.feed.post/3kaa', author: { did: 'did:plc:someone', handle: 'someone.bsky.social' }, record: { text: 'Not Maya.', createdAt: new Date().toISOString() } })
  assert.equal((await record('maya', { handoff_id: sky.id, url: 'https://bsky.app/profile/someone.bsky.social/post/3kaa' })).body.code, 'author_mismatch')
  const skyBase = 'https://bsky.app/profile/maya.synthetic.bsky.social/post/'
  const skyUri = key => `at://did:plc:maya/app.bsky.feed.post/${key}`
  const parent = { uri: 'at://did:plc:venue/app.bsky.feed.post/thread' }
  const networkText = 'I work at Brightwell. Recurring bookings are here.\n'
  const createdAt = new Date().toISOString()
  const post = { uri: skyUri('3kbb'), author: { did: 'did:plc:maya', handle: 'maya.synthetic.bsky.social' },
    record: { $type: 'app.bsky.feed.post', text: networkText, createdAt, reply: { parent, root: parent } } }
  posts.set(skyUri('wrongid'), post)
  assert.equal((await record('maya', { handoff_id: sky.id, url: `${skyBase}wrongid` })).body.code, 'post_not_found')
  posts.set(skyUri('wrongthread'), { ...post, uri: skyUri('wrongthread'), record: { ...post.record, reply: { parent: { uri: `${parent.uri}2` }, root: { uri: `${parent.uri}2` } } } })
  assert.equal((await record('maya', { handoff_id: sky.id, url: `${skyBase}wrongthread` })).body.code, 'link_not_on_venue')
  posts.set(skyUri('undisclosed'), { ...post, uri: skyUri('undisclosed'), record: { ...post.record, text: 'Recurring bookings are here in Brightwell maya.' } })
  assert.equal((await record('maya', { handoff_id: sky.id, url: `${skyBase}undisclosed` })).body.rule, 'D-2')
  posts.set(skyUri('3kbb'), post)
  const checked = ok(await record('maya', { handoff_id: sky.id, url: `${skyBase}3kbb` }))
  const skyEntry = await ledger(checked.ledger_id)
  assert.deepEqual([checked.confirmation, skyEntry.network_id, skyEntry.posted_at, skyEntry.text], ['network', post.uri, createdAt, networkText])
  assert.equal(skyEntry.handoff_proof.link.network_author, post.author.did)
  assert.equal(skyEntry.handoff_proof.text.source, 'network')
  const readCount = seen.length
  assert.equal((await record('maya', { handoff_id: sky.id, url: `${skyBase}3kbb`, own_words: 'A different version.' })).body.code, 'text_conflict')
  assert.equal(ok(await record('maya', { handoff_id: sky.id, url: `${skyBase}3kbb?utm_medium=social` })).repeated, true)
  assert.equal(seen.length, readCount)
  assert.equal((await ledger(skyEntry.id)).versions.length, 1)

  const corrected = 'I work at Brightwell. Our studio kept its schedule after we moved the recurring bookings.'
  assert.equal(ok(await record('maya', { ...receipt, own_words: corrected })).text_updated, true)
  assert.equal(ok(await record('maya', { ...receipt, own_words: actual })).repeated, true)
  const revised = await ledger(entry.id)
  assert.deepEqual(revised.versions.map(version => version.text), [null, actual, corrected])
  assert.deepEqual(revised.handoff_proof.prepared, entry.handoff_proof.prepared)
  const { csv, rows } = ok(await app.action('owner', 'stump.ledger.search', { action: 'export_csv', venue_id: subreddit.id, person_id: maya.id }))
  assert.equal(rows, 1)
  assert.match(csv, /Wren for Maya Chen/)
  assert.match(csv, /Our studio kept its schedule/)
  ok(await app.action('owner', 'stump.ledger.correct', { action: 'mark_removed', entry_id: entry.id, reason: 'Moderator removed it' }))
  assert.equal((await record('maya', { ...receipt, own_words: 'A new account of the words.' })).body.code, 'conflict')
  assert.equal((await ledger(entry.id)).state, 'removed')

  // Two briefs can answer one comment. Each needs its own reply, even if the link changes shape.
  const beforeReplies = seen.length
  const home = 'https://www.reddit.com/r/synthetic_replies/'
  const place = await venue({ kind: 'subreddit', name: 'r/synthetic_replies', url: home, platform: 'reddit' },
    { posting: sourced('members_only'), ai_text: sourced('allowed') }, [[maya, 'maya_bw']])
  const submission = home + 'comments/abc123/c4/', target = submission + 'c1/'
  const alias = id => `https://old.reddit.com/r/SYNTHETIC_REPLIES/comments/ABC123/different_title/${id}?context=3`
  const briefFor = async (day, thread_url) => ok(await prepare('owner', { venue_id: place.id, person_id: maya.id,
    due_at: new Date(week(1) + day * DAY).toISOString(), ...(thread_url ? { format: 'reply', thread_url } : { format: 'post' }) }))
  const first = await briefFor(1, target), second = await briefFor(2, target)
  const save = (brief, url) => record('maya', { handoff_id: brief.id, url })
  for (const url of [target, alias('C1'), submission]) assert.equal((await save(first, url)).body.code, 'link_not_on_venue')
  // The title of the original submission happens to match the reply id.
  const original = ok(await save(await briefFor(3), submission))
  const reply = ok(await save(first, submission + 'c4/?context=1#answer'))
  const again = ok(await save(first, alias('C4')))
  assert.deepEqual([reply.confirmation, again.repeated, again.ledger_id], ['person', true, reply.ledger_id])
  assert.equal((await save(second, alias('C4'))).body.code, 'link_conflict')
  const words = { handoff_id: second.id, url: submission + 'c5/', own_words: 'I found the date on the back of the label.' }
  const pair = (await Promise.all([record('maya', words), record('maya', words)])).map(ok)
  assert.equal(pair.filter(result => result.repeated).length, 1)
  assert.equal(pair[0].ledger_id, pair[1].ledger_id)
  const saved = ok(await app.action('owner', 'stump.ledger.search', { action: 'search', venue_id: place.id, route: 'handed_off' }))
  assert.deepEqual(saved.items.map(row => row.id).sort(), [original.ledger_id, reply.ledger_id, pair[0].ledger_id].sort())
  assert.deepEqual((await ledger(pair[0].ledger_id)).versions.map(version => version.text), [words.own_words])
  assert.equal(seen.length, beforeReplies)
})

test('a hand-off never waits in silence: a hold runs its lapse at its review date, a rule change holds it, and removing a person moves it on', async () => {
  const { people: { jo, sam }, product } = await team([['jo', 'Jo Park', 'employee'], ['sam', 'Sam Ortiz', 'employee']])
  const slack = await venue({ kind: 'slack', name: 'Synthetic ops Slack', url: 'https://synthetic-ops.slack.com/', platform: 'slack' }, { posting: sourced('members_only'), ai_text: sourced('allowed') }, [[jo, 'jo-p'], [sam, 'sam-o']])
  const prepare = async (person, due, lapse) => ok(await app.action('owner', 'stump.handoffs.prepare', { action: 'prepare', venue_id: slack.id, person_id: person.id, product_id: product.id, due_at: new Date(due).toISOString(), lapse, generate: true }))
  const first = await prepare(jo, week(2), 'next_slot'), second = await prepare(jo, week(2) + DAY, 'expire')

  // Jo holds one until a review date; at that date its lapse action runs and is logged: next_slot moves it to the venue's next opening.
  const held = ok(await app.action('jo', 'stump.handoffs.manage', { action: 'hold', handoff_id: first.id, reason: 'After the release.', review_at: new Date(Date.now() + 1500).toISOString() }))
  assert.deepEqual([held.state, held.hold.by, held.hold.reason], ['held', jo.id, 'After the release.'])
  await new Promise(resolve => setTimeout(resolve, 2000))
  const back = ok(await app.action('jo', 'stump.handoffs.manage', { action: 'get', handoff_id: first.id }))
  assert.deepEqual([back.state, back.history.at(-1).action, back.history.at(-1).detail.trigger, back.history.at(-1).detail.lapse], ['open', 'lapsed', 'review_date', 'next_slot'])
  assert.ok(back.due_at !== first.due_at && Date.parse(back.due_at) > Date.now(), back.due_at)

  // A rule change that forbids the draft holds it, naming the rule; changing it back releases it.
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: slack.id, rules: { ai_text: sourced('banned') } }))
  const ruled = ok(await app.action('jo', 'stump.handoffs.manage', { action: 'get', handoff_id: second.id }))
  assert.deepEqual([ruled.state, ruled.hold.rule], ['held', 'ai_text'])
  assert.equal((await app.action('jo', 'stump.handoffs.manage', { action: 'release', handoff_id: second.id })).body.code, 'rule_hold')
  ok(await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: slack.id, rules: { ai_text: sourced('allowed') } }))
  assert.equal(ok(await app.action('jo', 'stump.handoffs.manage', { action: 'get', handoff_id: second.id })).state, 'open')

  // Removing Jo answers both: each moves to Sam, the venue's other member, with its history, and none is lost.
  const removed = ok(await app.action('owner', 'stump.team.manage', { action: 'remove', person_id: jo.id }))
  assert.deepEqual(removed.handoffs_answered.map(item => [item.handoff_id, item.outcome, item.person_id]).sort(), [[first.id, 'reassigned', sam.id], [second.id, 'reassigned', sam.id]].sort())
  const queue = ok(await app.action('sam', 'stump.handoffs.manage', { action: 'queue' }))
  assert.deepEqual(queue.items.map(item => item.id).sort(), [first.id, second.id].sort())
  assert.ok(queue.items.every(item => item.history.at(-1).action === 'person_removed' && item.history.at(-1).detail.from_person_id === jo.id))

  // The company's own Instagram, connected to nothing here: a prepared post goes to a person without a venue rule to cite, once Instagram would take it. A draft written for somebody else says so.
  const insta = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', status: 'ready', kind: 'own_channel', name: 'Synthetic Instagram', url: 'https://www.instagram.com/synthetic.studio/' }))
  ok(await app.action('owner', 'stump.venues.members', { action: 'add', venue_id: insta.id, person_id: sam.id, handle: 'synthetic.studio' }))
  const photo = person_id => app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', venue_id: insta.id, person_id, product_id: product.id, text: `Forty tiles, ${person_id === sam.id ? 'one wrong on purpose' : 'drying'}.` }).then(ok)
  const hand = item => app.action('owner', 'stump.handoffs.prepare', { action: 'prepare', venue_id: insta.id, person_id: sam.id, product_id: product.id, due_at: new Date(week(2)).toISOString(), lapse: 'expire', item_id: item.id })
  const other = await hand(await photo((await app.owner()).id))
  assert.deepEqual([other.body.code, other.body.fields], ['variant_mismatch', ['person_id']])
  const tiles = await photo(sam.id)
  const bare = (await hand(tiles)).body
  assert.deepEqual([bare.code, bare.problems?.map(row => row.code)], ['not_publishable', ['picture_required']])
  ok(await app.action('owner', 'stump.items.media', { action: 'attach', item_id: tiles.id, alt: 'Forty blue tiles', file: { name: 'tiles.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) } }))
  const own = ok(await hand(tiles))
  assert.deepEqual([own.state, own.draft_text], ['open', 'Forty tiles, one wrong on purpose.'])
  const brief = ok(await app.action('sam', 'stump.handoffs.manage', { action: 'get', handoff_id: own.id }))
  assert.deepEqual([brief.step.may_post, brief.media.map(row => row.alt)], [true, ['Forty blue tiles']], 'the person who posts it can copy the words and take the picture')
  // Stump publishes to a member's LinkedIn profile and to no page, so a page goes the same way.
  const page = ok(await app.action('owner', 'stump.venues.manage', { action: 'create', status: 'ready', kind: 'own_channel', name: 'Synthetic page', url: 'https://www.linkedin.com/company/synthetic-studio/' }))
  ok(await app.action('owner', 'stump.venues.members', { action: 'add', venue_id: page.id, person_id: sam.id, handle: 'synthetic-studio' }))
  const update = ok(await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', venue_id: page.id, person_id: sam.id, product_id: product.id, text: 'We are looking for a joiner in spring.' }))
  assert.equal(ok(await app.action('owner', 'stump.handoffs.prepare', { action: 'prepare', venue_id: page.id, person_id: sam.id, product_id: product.id, due_at: new Date(week(2)).toISOString(), lapse: 'expire', item_id: update.id })).state, 'open')
})


test('a growth receipt verifies Mastodon account identity and the permalink returned by X oEmbed', async () => {
  const { people: { 'receipt-sam': person }, product } = await team([['receipt-sam', 'Synthetic Sam', 'employee']])
  const rules = { posting: sourced('members_only'), ai_text: sourced('allowed') }
  const prepare = async (place, text) => ok(await app.action('owner', 'stump.handoffs.prepare', { action: 'prepare', venue_id: place.id, person_id: person.id,
    product_id: product.id, due_at: new Date(week(2)).toISOString(), lapse: 'expire', text }))
  const record = (handoff, url) => app.action('receipt-sam', 'stump.handoffs.check_link', { action: 'record', handoff_id: handoff.id, url })
  const ledger = async entry_id => ok(await app.action('owner', 'stump.ledger.search', { action: 'get', entry_id }))
  const instance = await venue({ kind: 'forum', name: 'Synthetic Mastodon venue', url: mastodon, platform: 'mastodon' }, rules, [[person, 'sam']])
  const toot = await prepare(instance, 'A draft for the local discussion.')
  const permalink = `${mastodon}/@sam/64`, endpoint = '/api/v1/statuses/64'
  const status = { id: '64', url: permalink, visibility: 'public', account: { acct: 'sam@other.synthetic.example' } }
  statuses.set(endpoint, status)
  assert.equal((await record(toot, permalink)).body.code, 'author_mismatch')
  statuses.set(endpoint, { ...status, id: '65', account: { acct: 'sam' } })
  assert.equal((await record(toot, permalink)).body.code, 'post_not_found')
  statuses.set(endpoint, { ...status, account: { acct: 'sam' } })
  const recorded = ok(await record(toot, permalink))
  assert.equal(recorded.confirmation, 'network')
  assert.equal((await ledger(recorded.ledger_id)).text, null)

  const x = await venue({ kind: 'forum', name: 'Synthetic X venue', url: 'https://x.com/synthetic_sam', platform: 'x' }, rules, [[person, 'synthetic_sam']])
  const handoff = await prepare(x, 'A draft for the community.')
  const url = 'https://x.com/synthetic_sam/status/12345'
  const embed = (author, id) => ({ author_url: `https://twitter.com/${author}`,
    html: `<blockquote><p>Observed wording</p> &mdash; Synthetic (@${author}) <a href="https://twitter.com/${author}/status/${id}?ref_src=x">October 22, 2026</a></blockquote>` })
  embeds.set(url, embed('synthetic_sam', '54321'))
  assert.equal((await record(handoff, url)).body.code, 'post_not_found')
  const other = 'https://x.com/synthetic_other/status/12346'
  embeds.set(other, embed('synthetic_other', '12346'))
  assert.equal((await record(handoff, other)).body.code, 'author_mismatch')
  embeds.set(url, embed('synthetic_sam', '12345'))
  const result = ok(await record(handoff, url))
  assert.equal((await ledger(result.ledger_id)).text, 'Observed wording')

  const forum = await venue({ kind: 'forum', name: 'Synthetic forum', url: 'https://forum.synthetic-stump.example/' }, rules, [[person, 'sam']])
  const forumHandoff = await prepare(forum, 'A draft for the workshop.')
  const readCount = seen.length
  const forumReceipt = ok(await record(forumHandoff, 'https://forum.synthetic-stump.example/@sam/64'))
  assert.deepEqual([forumReceipt.confirmation, (await ledger(forumReceipt.ledger_id)).text], ['person', null])
  const withdrawn = await prepare(forum, 'A different draft for the evening workshop.')
  const link = 'https://forum.synthetic-stump.example/@sam/65'
  assert.equal(ok(await app.action('receipt-sam', 'stump.handoffs.manage', { action: 'skip', handoff_id: withdrawn.id, reason: 'The window closed.' })).state, 'skipped')
  const draft = async job => ok(await app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: job.item_id }))
  assert.equal((await draft(withdrawn)).state, 'cancelled')
  assert.equal((await record(withdrawn, link)).body.code, 'handoff_not_open')
  const late = ok(await app.action('receipt-sam', 'stump.handoffs.check_link', { action: 'record', handoff_id: withdrawn.id, url: link, late_evidence: true }))
  const entry = await ledger(late.ledger_id)
  assert.deepEqual([entry.text, entry.posted_at, entry.handoff_proof.link.recorded_after], [null, null, 'skipped'])
  const history = ok(await app.action('receipt-sam', 'stump.handoffs.manage', { action: 'get', handoff_id: withdrawn.id })).history
  assert.deepEqual(history.slice(-2).map(event => event.action), ['skipped', 'late_receipt'])

  // The same words saved again do not establish which revision an unpinned job covered.
  const earlier = await prepare(forum, 'We packed the tools for the school visit.')
  assert.deepEqual([earlier.item_revision, earlier.checked_revision, earlier.step.may_post], [null, 1, true])
  assert.ok(earlier.link)
  const saved = ok(await app.action('owner', 'stump.drafts.revise', { action: 'save', item_id: earlier.item_id, expected_revision: 1, text: earlier.draft_text }))
  const manage = args => app.action('receipt-sam', 'stump.handoffs.manage', { handoff_id: earlier.id, ...args })
  const withdrawnCopy = ok(await manage({ action: 'get' }))
  assert.deepEqual([withdrawnCopy.item_revision, withdrawnCopy.current_item_revision, withdrawnCopy.checked_revision, withdrawnCopy.step.may_post],
    [null, 2, null, false])
  assert.ok(withdrawnCopy.withdrawal)
  assert.deepEqual([withdrawnCopy.draft_text, withdrawnCopy.link, withdrawnCopy.media, withdrawnCopy.own_words_required], [null, null, [], false])
  assert.equal((await manage({ action: 'edit', expected_revision: withdrawnCopy.revision, draft_text: 'Another version.' })).body.code, 'revision_conflict')
  const skipped = ok(await manage({ action: 'skip', expected_revision: withdrawnCopy.revision, reason: 'The member confirmed nothing went out.' }))
  const kept = await draft(earlier)
  assert.deepEqual([kept.state, kept.revision, kept.delivery_reserved, kept.revisions], ['draft', 2, false, saved.revisions])
  assert.deepEqual([skipped.item_revision, skipped.current_item_revision], [null, 2])
  const receipt = ok(await app.action('receipt-sam', 'stump.handoffs.check_link', { action: 'record', handoff_id: earlier.id,
    url: 'https://forum.synthetic-stump.example/@sam/66', late_evidence: true }))
  const proof = await ledger(receipt.ledger_id)
  assert.deepEqual([proof.revision, proof.handoff_proof.prepared.item_revision, proof.handoff_proof.prepared.text, proof.text],
    [null, null, earlier.draft_text, null])
  assert.equal(seen.length, readCount)
})
