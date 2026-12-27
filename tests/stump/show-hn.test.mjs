import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const HN = 'https://news.ycombinator.com'
const RULES = `${HN}/showhn.html`
const API = 'https://hn.algolia.com/api/v1'
const itemUrl = id => `${HN}/item?id=${id}`
const launch = 'stump.launches.kit'
const check = 'stump.handoffs.check_link'
const watches = 'stump.watches.manage'
const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }

test('a Show HN brief holds signup links and gives the named maker one manual finding per comment on their verified story', async t => {
  const now = Math.floor(Date.now() / 1000)
  const title = 'Show HN: I built Timetable, a browser-based editor'
  const demo = 'https://timetable.example/editor'
  const makerHandle = 'makerTimetable'
  const seen = []
  let hits = []
  let failPoll = false

  // Shapes from Algolia's public items/50713581 and search_by_date with
  // comment,story_50713581. Substitute launch details and timestamps for this test.
  const story = { type: 'story', title, text: '<p>I built this editor.</p>', url: demo, created_at_i: now - 60, children: [] }
  const items = {
    50001: { ...story, id: 50001, author: makerHandle, text: null, url: `${demo}?utm_source=hn` },
    50002: { ...story, id: 50002, author: makerHandle.toLowerCase() },
    50003: { id: 50003, type: 'comment', title: null, author: makerHandle, text: '<p>Thanks.</p>', created_at_i: now },
    50004: { ...story, id: 50004, author: makerHandle, url: 'https://timetable.example/signup' },
    50005: { ...story, id: 50005, author: makerHandle, url: null, text: `<p>I built this editor. <a href="${demo}">Try it</a>.</p>` },
    50006: { ...story, id: 50006, author: makerHandle, title: 'Show HN: Timetable, a browser-based editor', text: null },
  }
  const hit = (id, text, storyId = 50001, parentId = storyId) => ({
    objectID: String(id), author: `reader${id}`, story_id: storyId, parent_id: parentId, story_title: title,
    comment_text: `<p>${text}</p>`, created_at_i: now - 30, _tags: ['comment', `story_${storyId}`],
  })
  const app = await stump({ edge(request) {
    if (!request.url.startsWith(API)) return null
    assert.equal(request.method, 'GET')
    const url = new URL(request.url)
    seen.push(url)
    if (url.pathname.endsWith('/search_by_date')) {
      assert.equal(url.searchParams.get('tags'), 'comment,story_50001')
      assert.equal(url.searchParams.get('query'), '')
      if (failPoll) return new Response(null, { status: 503 })
      return Response.json({ hits })
    }
    const item = items[url.pathname.split('/').at(-1)]
    return item ? Response.json(item) : new Response(null, { status: 404 })
  } })
  t.after(() => app.stop())

  const owner = await app.owner()
  const action = (tool, args) => app.action('owner', tool, args)
  const makerEmail = app.email('show-hn-maker'), otherEmail = app.email('other-poster')
  const invite = (email, name, connection = 'employee') => action('stump.team.manage', { action: 'invite', email, display_name: name, role: 'poster', connection })
  const maker = ok(await invite(makerEmail, 'Maya Chen'))
  const other = ok(await invite(otherEmail, 'Other Poster', 'contractor'))
  assert.equal(await app.signIn('maker', makerEmail), 303)
  assert.equal(await app.signIn('other', otherEmail), 303)

  const product = ok(await action('stump.brand.manage', { action: 'product_create', name: 'Timetable', tone: 'plain' }))
  const claim = ok(await action('stump.brand.manage', { action: 'claim_create', product_id: product.id, owner_id: owner.id,
    text: 'Import schedules from CSV.', kind: 'allowed', proof: { url: 'https://timetable.example/docs/import' }, review_on: '2099-01-01' }))
  const venue = ok(await action('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Hacker News', url: HN, platform: 'hn', status: 'ready' }))
  const sourced = (value, source_url = RULES) => ({ value, source_url, read_at: '2026-10-30' })
  ok(await action('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: sourced('members_only'), ai_text: sourced('banned', `${HN}/newsguidelines.html`) } }))
  ok(await action('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: maker.id, handle: makerHandle }))
  ok(await action('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: other.id, handle: 'otherMaker' }))
  const request = { action: 'show_hn', venue_id: venue.id, person_id: maker.id, product_id: product.id,
    due_at: new Date(Date.now() + 86_400_000).toISOString(), title, demo_url: demo, destination: 'try' }

  const signedOut = await app.action('anonymous', launch, request)
  assert.equal(signedOut.status, 401)
  const held = ok(await action(launch, { ...request, demo_url: 'https://timetable.example/signup' }))
  assert.equal(held.state, 'held')
  assert.equal(held.hold.rule, 'show_hn_try_it')
  assert.equal(held.hold.source_url, RULES)
  assert.equal(ok(await action(launch, { ...request, demo_url: 'https://timetable.example/%73ignup' })).state, 'held')
  const readHeld = ok(await app.action('maker', 'stump.handoffs.manage', { action: 'get', handoff_id: held.id }))
  assert.equal(readHeld.state, 'held')
  const landing = ok(await action(launch, { ...request, demo_url: 'https://timetable.example/', destination: 'signup_only' }))
  assert.equal(landing.hold.source_url, RULES)
  const record = (handoff_id, url, who = 'maker') => app.action(who, check, { action: 'record', handoff_id, url })
  assert.equal((await record(held.id, itemUrl(50001))).body.code, 'handoff_not_open')
  const outsideBrief = ok(await action(launch, { ...request, person_id: other.id }))
  assert.equal(outsideBrief.attestation_required, true)
  assert.equal((await record(outsideBrief.id, itemUrl(50001), 'other')).body.code, 'attestation_required')

  const askForVotes = await action(launch, { ...request, title: 'Show HN: Please upvote our launch' })
  assert.equal(askForVotes.body.code, 'act_refused')
  assert.equal(askForVotes.body.rule, 'D-4')
  assert.equal(askForVotes.body.source, RULES)
  const askForText = await action(launch, { ...request, generate: true })
  assert.equal(askForText.body.code, 'invalid_arguments')
  assert.equal(askForText.body.field, 'generate')
  assert.equal(seen.length, 0)

  const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
    { id: 'all', class: '*', do: 'autonomous' },
    { id: 'ask', class: 'money', do: 'approval', approver: ['role:owner'], wait: 'PT1H' },
    { id: 'human', class: 'gated', do: 'blocked' },
  ] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Launch helper' })).body
  const prepared = await app.mcp(token, launch, request)
  const brief = prepared.result.structuredContent
  assert.equal(brief.person_id, maker.id)
  assert.equal(brief.person_name, 'Maya Chen')
  assert.equal(brief.state, 'open')
  assert.equal(brief.route, 'handoff_brief')
  assert.equal(brief.draft_text, null)
  assert.equal(brief.item_id, null)
  assert.deepEqual(brief.show_hn, { title: null, demo_url: demo, destination: 'try' })
  assert.deepEqual(brief.facts.map(fact => [fact.claim_id, fact.text, fact.proof.url]), [[claim.id, claim.text, 'https://timetable.example/docs/import']])
  assert.deepEqual(prepared.result._meta['com.runeditrun/decision'].classes.map(item => item.class), ['standard'])
  assert.match(brief.step.requirement.reason, /maker writes and submits/)
  assert.equal(brief.step.requirement.source_url, RULES)
  assert.equal(brief.step.target, HN + '/submit')
  assert.equal(seen.length, 0)

  assert.equal((await record(brief.id, itemUrl(50001), 'owner')).body.code, 'forbidden')
  assert.equal((await record(brief.id, `${HN}/user?id=50001`)).body.code, 'post_not_found')
  assert.equal(seen.length, 0)
  const wrongAuthor = await record(brief.id, itemUrl(50002))
  assert.equal(wrongAuthor.body.code, 'author_mismatch')
  assert.equal(wrongAuthor.body.handle, makerHandle)
  assert.equal((await record(brief.id, itemUrl(50003))).body.code, 'post_not_found')
  assert.match((await record(brief.id, itemUrl(50004))).body.reason, /does not link to the demo/)
  assert.equal((await record(brief.id, itemUrl(50006))).body.code, 'disclosure_required')
  assert.equal(ok(await action(watches, { action: 'list' })).total, 0)

  const recorded = ok(await record(brief.id, itemUrl(50001)))
  assert.equal(recorded.state, 'posted')
  assert.equal(recorded.confirmation, 'network')
  assert.equal(recorded.url, itemUrl(50001))
  assert.ok(ok(await record(brief.id, `${itemUrl(50001)}#discussion`)).repeated)
  const [watch] = ok(await action(watches, { action: 'list' })).items
  assert.equal(watch.name, title, 'the watch uses the title observed on Hacker News')
  assert.equal(watch.sources[0].hn_story_id, '50001')
  assert.ok(Date.parse(watch.next_poll_at) <= Date.now())
  assert.equal(ok(await action(watches, { action: 'poll', watch_id: watch.id, source: 'hn' })).added, 0)

  const first = hit(50011, 'Can I import an existing spreadsheet?')
  hits = [first, first, hit(50012, 'I also have a question.', 50001, 50011), hit(50013, 'On a different launch.', 49999)]
  const poll = { action: 'poll', watch_id: watch.id }
  assert.equal((await app.action('other', watches, poll)).status, 404)
  assert.equal(ok(await app.action('maker', watches, poll)).added, 2)
  assert.equal(ok(await action(watches, { action: 'poll', watch_id: watch.id })).added, 0)
  const commentsAction = { action: 'comments', handoff_id: brief.id }
  const { items: findings, total } = ok(await app.action('maker', launch, commentsAction))
  assert.equal(total, 2)
  assert.deepEqual(findings.map(item => item.url).sort(), [itemUrl(50011), itemUrl(50012)])
  for (const comment of findings) {
    assert.equal(comment.kind, 'comment')
    assert.equal(comment.thread_url, itemUrl(50001))
    assert.deepEqual(comment.routes, ['dismiss'])
    assert.ok(comment.excerpts.length)
  }
  assert.equal((await app.action('other', launch, commentsAction)).status, 404)
  const beforeRead = seen.length
  const read = await app.mcp(token, launch, commentsAction)
  assert.deepEqual(read.result._meta['com.runeditrun/decision'].classes,
    [{ class: 'standard', rule: 'all', do: 'autonomous', facts: { measure: 0 } }])
  assert.equal(seen.length, beforeRead)
  const agentComments = read.result.structuredContent
  assert.deepEqual(agentComments.items.map(item => item.id), findings.map(item => item.id))

  failPoll = true
  assert.equal(ok(await app.action('maker', watches, poll)).sources[0].status, 'error')
  const afterFailure = ok(await app.action('maker', launch, commentsAction))
  assert.ok(afterFailure.last_error)
  assert.equal(afterFailure.total, 2)

  const textBrief = ok(await action(launch, request))
  const textRecord = ok(await record(textBrief.id, itemUrl(50005)))
  const ledger = ok(await action('stump.ledger.search', { action: 'search' }))
  assert.equal(ledger.items.find(entry => entry.id === textRecord.ledger_id).text, `${title}\n\nI built this editor. Try it.`)

  const otherCompany = await stump()
  t.after(() => otherCompany.stop())
  await otherCompany.owner()
  assert.equal((await otherCompany.action('owner', launch, commentsAction)).status, 404)
  assert.equal((await otherCompany.action('owner', watches, poll)).status, 404)
})
