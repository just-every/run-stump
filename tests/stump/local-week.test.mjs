import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump, wallTime } from './instance.mjs'
import { APP, INSTAGRAM, jpeg, meta, OTHER_PAGE, PAGE, PNG } from './local-week/meta.mjs'

// A plumber's week on Facebook and Instagram, and a Google update by hand. The agent makes every call through the MCP
// door; `owner` marks the owner's own steps. Only Meta stands in at the network edge, in its documented shapes.
let now = Date.parse('2027-01-10T18:00:00Z'), app, token
const at = iso => { now = Date.parse(iso) }
const network = meta({ now: () => now, picture: url => { assert.equal(new URL(url).origin, app.origin); return app.request('meta', new URL(url).pathname) } })
before(async () => { app = await stump({ edge: network.edge, clock: () => now }) })
after(() => app?.stop())

const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
const owner = (tool, args) => app.action('owner', `stump.${tool}`, args)
/** The agent's call: its answer, or what it was refused with. */
async function agent(tool, args) {
  now += 1000
  const got = await app.mcp(token, `stump.${tool}`, { idempotency_key: randomUUID(), ...args }), waits = got.result?._meta?.['com.runeditrun/approval']
  if (waits) return { refused: 'waits', waits, words: got.result.content?.[0]?.text }
  return got.result && !got.result.isError ? got.result.structuredContent : { refused: got.error?.code ?? JSON.stringify(got.rpcError ?? got.result), words: got.result?.content?.[0]?.text, meta: got.error }
}
async function done(tool, args) { const answer = await agent(tool, args); assert.ok(!answer.refused, answer.words ?? answer.refused); return answer }
/** The owner opens what waits for them and says yes: what the page showed, and what it says became of it. */
async function yes({ waits, words }, how) {
  assert.ok(waits, words)
  const path = `/agents/api/approvals/${waits.id}`, { approval: shown } = (await app.json('owner', path)).body
  const after = await app.json('owner', `${path}/approve`, { revision: shown.revision, summary_sha256: shown.summary_sha256, yes: how })
  assert.equal(after.body.approval?.state, 'executed', JSON.stringify(after.body))
  return { kind: shown.standing?.surface, ...shown.summary, after: after.body.approval.links }
}
/** The installation's own schedule, every five minutes up to a time. */
async function until(iso) { for (const end = Date.parse(iso); now < end;) { now = Math.min(end, (Math.floor(now / 300_000) + 1) * 300_000); await app.scheduled(now) } }
const item = id => done('drafts.revise', { action: 'get', item_id: id })
const picture = (name, type, base64) => ({ name, type, base64 })
/** The owner at Meta's consent screen, sent back to Stump with a code. */
async function consent(started) {
  const url = new URL(started.consent_url)
  assert.equal(url.origin + url.pathname, 'https://www.facebook.com/v27.0/dialog/oauth')
  const callback = new URL(url.searchParams.get('redirect_uri'))
  const back = await app.request('owner', `${callback.pathname}?${new URLSearchParams({ code: randomUUID(), state: url.searchParams.get('state') })}`)
  assert.equal(back.status, 303)
  assert.ok(!back.headers.get('location').includes('code='))
}

test('a plumber posts to Facebook and Instagram for a week, and each post, comment and result is what Meta itself shows', async () => {
  const person = await app.owner()
  const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'rest', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  token = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body.token
  const product = await done('brand.manage', { action: 'product_create', name: 'Harbor Plumbing', description: 'Plumbing repairs', urls: ['https://harbor.example/'], tone: 'plain' })
  await done('links.manage', { action: 'set_rules', own_domains: ['harbor.example'], mediums: { published: 'social', handoff: 'community' } })

  // Sunday. Nothing is connected: each post is ready for a person, and what a network would refuse is said now.
  const places = {}
  for (const [name, url] of [['Facebook', `https://www.facebook.com/${PAGE.username}`], ['Instagram', `https://www.instagram.com/${INSTAGRAM.username}/`], ['Google', 'https://www.google.com/maps/place/Harbor+Plumbing']]) {
    const venue = await done('venues.manage', { action: 'propose', url, name: `Harbor Plumbing on ${name}`, products: [{ product_id: product.id }] }), rule = value => ({ value, source_url: 'https://harbor.example/terms', read_at: '2027-01-10' })
    await done('venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: rule('company_account'), ai_text: rule('allowed'), self_promotion: rule('allowed'), links: rule('allowed') } })
    await done('venues.members', { action: 'add', venue_id: venue.id, person_id: person.id, handle: 'harborplumbing', joined_on: '2020-01-01' })
    places[name] = venue.id
  }
  const byHand = (place, more) => agent('handoffs.prepare', { action: 'prepare', venue_id: places[place], person_id: person.id, product_id: product.id, due_at: '2027-01-11T17:00:00Z', lapse: 'expire', ...more })
  const update = await done('drafts.write', { action: 'create', format: 'post', venue_id: places.Google, person_id: person.id, product_id: product.id, text: 'Frost is due on Tuesday. Leave the tap furthest from the meter on a slow drip overnight.' })
  await done('items.media', { action: 'attach', item_id: update.id, file: picture('van.jpg', 'image/jpeg', jpeg(1200, 900)), alt: 'The Harbor van in the frost' })
  const google = await byHand('Google', { item_id: update.id })
  assert.equal(google.state, 'open', google.words); assert.equal(google.step.may_post, true)
  assert.match(google.delivery.reason, /Google grants/)
  const square = await done('drafts.write', { action: 'create', format: 'post', venue_id: places.Instagram, person_id: person.id, product_id: product.id, text: 'Frost is due on Tuesday.' })
  assert.deepEqual(square.flags.map(flag => [flag.code, flag.blocking]), [['picture_required', false]])
  const wordsOnly = await byHand('Instagram', { item_id: square.id })
  assert.equal(wordsOnly.refused, 'not_publishable'); assert.match(wordsOnly.words, /Attach a JPEG/)
  const posted = ok(await owner('handoffs.check_link', { action: 'record', handoff_id: google.id, url: 'https://share.google/abcDEF123' }))
  assert.deepEqual([posted.state, posted.confirmation], ['posted', 'person'])

  // The owner's one-off step at Meta: the company's app keys and one consent for each network. Two Pages came back, so they choose.
  // An agent asking to connect first is told that the app is missing, not left waiting for a yes, and gets the pages to pass on.
  assert.equal((await agent('accounts.connect', { action: 'start', network: 'instagram', owner: 'company' })).refused, 'app_not_set')
  const pages = await done('accounts.connect', { action: 'list' })
  assert.deepEqual([pages.accounts_url, pages.apps_url], [`${app.origin}/app/settings/accounts`, `${app.origin}/app/settings/publishing`])
  assert.match(ok(await owner('setup.apps', { action: 'list' })).items.find(row => row.network === 'facebook').warning, /public address/)
  ok(await owner('setup.apps', { action: 'set', network: 'facebook', client_id: APP.id, client_secret: APP.secret }))
  const started = ok(await owner('accounts.connect', { action: 'start', network: 'facebook', owner: 'company' }))
  await consent(started)
  const waiting = ok(await owner('accounts.connect', { action: 'list', connection_id: started.connection_id })).connection.outcome
  assert.deepEqual([waiting.code, waiting.pages.map(page => page.page_id)], ['choose_page', [PAGE.id, OTHER_PAGE.id]])
  const facebook = ok(await owner('accounts.connect', { action: 'complete', connection_id: started.connection_id, page_id: PAGE.id })).account.id
  await consent(ok(await owner('accounts.connect', { action: 'start', network: 'instagram', owner: 'company' })))
  const instagram = (await done('accounts.connect', { action: 'list' })).items.find(row => row.network === 'instagram').id
  const kept = JSON.stringify((await app.db.prepare('SELECT * FROM stump_accounts').all()).results) + JSON.stringify((await app.db.prepare('SELECT * FROM stump_connections').all()).results)
  for (const secret of [...network.tokens.keys(), APP.secret]) assert.ok(!kept.includes(secret), 'no Meta token is kept in the open')

  /** Draft, make its link countable, attach, check and schedule. */
  async function plan(account_id, time, text, pictures = []) {
    const draft = await done('drafts.write', { action: 'create', format: 'post', account_id, product_id: product.id, campaign: 'frost', text })
    const destination = (await done('drafts.check', { action: 'run', item_id: draft.id })).link_results?.shorten?.[0]
    const short = destination && (await done('links.manage', { action: 'shorten', destination: destination.destination })).short_url
    if (short) await done('drafts.revise', { action: 'save', item_id: draft.id, expected_revision: draft.revision, text: text.replace(destination.original, short) })
    for (const [file, alt] of pictures) await done('items.media', { action: 'attach', item_id: draft.id, file, alt })
    const planned = await agent('items.schedule', { action: 'schedule', item_id: draft.id, account_id, at: time })
    return { id: draft.id, short, planned }
  }
  const van = [picture('van.jpg', 'image/jpeg', jpeg(1080, 1080)), 'The Harbor van in the frost'], tap = [picture('tap.jpg', 'image/jpeg', jpeg(1080, 1080)), 'A dripping tap']

  // Monday. A link with its tags on Facebook, and a picture Instagram will not take, said before its day with what to do.
  at('2027-01-11T08:00:00Z')
  const linked = await plan(facebook, '2027-01-11T10:00:00Z', 'Frost is due on Tuesday. How to keep pipes from freezing: https://harbor.example/frost')
  // An agent's first post waits for the owner, who reads every word, the Page and the time, and lets later posts go too.
  const asked1 = await yes(linked.planned, 'standing')
  assert.deepEqual([asked1.kind, asked1.recipients], ['stump.post', [`Everyone, on facebook ${PAGE.username}`]])
  assert.match(asked1.text, /^Frost is due on Tuesday\. How to keep pipes from freezing: https:/); assert.ok(asked1.items[0].includes(`for ${wallTime('2027-01-11T10:00:00Z', 'UTC')}`))
  assert.match(asked1.after[0].name, /^Scheduled on facebook for Mon 11 Jan 2027, 10:00 \(UTC\)$/)
  const both =await plan(facebook, '2027-01-12T10:00:00Z', 'Two things to do before a frost: lag the outside tap, and find your stopcock.', [van, tap])
  const wrong = await plan(instagram, '2027-01-11T11:00:00Z', 'Lag the outside tap before the frost.', [[picture('tap.png', 'image/png', PNG), 'A lagged tap']])
  assert.match(wrong.planned.words, /takes JPEG only.*replaces/)
  await done('items.media', { action: 'attach', item_id: wrong.id, file: tap[0], alt: tap[1], replaces: wrong.planned.meta.flags.find(flag => flag.code === 'picture_type').media_id })
  await done('items.schedule', { action: 'schedule', item_id: wrong.id, account_id: instagram, at: '2027-01-11T11:00:00Z' })
  const wide = await done('drafts.write', { action: 'create', format: 'post', account_id: instagram, product_id: product.id, text: 'Our van, ready for the frost.' })
  const heavy = await agent('items.media', { action: 'attach', item_id: wide.id, file: picture('big.jpg', 'image/jpeg', jpeg(6000, 4000, 2_600_000)), alt: 'The van' })
  assert.equal(heavy.refused, 'media_too_large'); assert.match(heavy.words, /1900000 byte limit.*[Rr]esize/s)
  await done('items.media', { action: 'attach', item_id: wide.id, file: picture('wide.jpg', 'image/jpeg', jpeg(3000, 1000)), alt: 'The van' })
  const shape = (await done('drafts.check', { action: 'run', item_id: wide.id })).flags.find(flag => flag.code === 'picture_shape')
  assert.equal(shape.blocking, true); assert.match(shape.reason, /1\.91 by 1/)
  await until('2027-01-11T11:05:00Z')
  const first = await item(linked.id), post = network.posts.get(first.network_id)
  assert.equal(first.state, 'posted'); assert.equal(first.url, `https://www.facebook.com/${PAGE.username}/posts/${first.network_id.split('_')[1]}`)
  assert.ok(post.text.includes(linked.short))
  const tagged = new URL((await app.request('neighbour', new URL(linked.short).pathname)).headers.get('location'))
  assert.deepEqual(['utm_source', 'utm_medium', 'utm_campaign'].map(name => tagged.searchParams.get(name)), ['facebook', 'social', 'frost'])
  const onInstagram = await item(wrong.id)
  assert.equal(onInstagram.state, 'posted'); assert.equal(network.media.get(onInstagram.network_id).pictures[0].alt, 'A dripping tap')
  const address = new URL(network.media.get(onInstagram.network_id).pictures[0].url)
  at('2027-01-11T12:00:00Z'); assert.equal((await app.request('meta', address.pathname)).status, 404, 'the picture\'s public address has ended')

  // Tuesday. Facebook takes two pictures and its answer is lost; Stump finds the post and sends nothing twice. A neighbour asks something.
  network.next.facebook = 'lost'
  await until('2027-01-12T10:05:00Z')
  const found = await item(both.id)
  assert.equal(found.state, 'posted', JSON.stringify(found.hold))
  assert.equal([...network.posts.values()].filter(row => row.text.startsWith('Two things')).length, 1)
  assert.deepEqual(network.posts.get(found.network_id).photos.map(photo => photo.alt), ['The Harbor van in the frost', 'A dripping tap'])
  const asked = network.comment(first.network_id, 'Ines Moreau', 'Do you come out to Eastport?')
  const entries = async () => (await done('ledger.search', { action: 'search', state: 'posted' })).items, entry = async id => (await entries()).find(row => row.network_id === id)
  await done('inbox.read', { action: 'poll', account_id: facebook, entry_id: (await entry(first.network_id)).id })
  const [comment] = (await done('inbox.read', { action: 'list', account_id: facebook })).items
  assert.deepEqual([comment.author, comment.text], ['Ines Moreau', 'Do you come out to Eastport?'])
  // The yes to posts does not cover answering people: that is asked on its own, and the approval then leads to the answer.
  const answered = await yes(await agent('inbox.reply', { action: 'reply', inbox_item_id: comment.id, account_id: facebook, text: 'We do, on Tuesdays and Fridays.' }), 'once')
  assert.deepEqual([answered.kind, answered.text, answered.recipients, answered.after[0].name], ['stump.reply', 'We do, on Tuesdays and Fridays.', ['Ines Moreau', comment.url], 'Posted on facebook'])
  assert.equal((await agent('inbox.reply', { action: 'reply', inbox_item_id: comment.id, account_id: facebook, text: 'And on Mondays.' })).refused, 'act_refused')
  assert.deepEqual([...network.comments.values()].filter(row => row.on === asked).map(row => row.text), ['We do, on Tuesdays and Fridays.'])

  // Wednesday. The owner pauses over a burst main; nothing goes out until they resume. Then Instagram is busy, and the post waits.
  const quiet = await plan(facebook, '2027-01-13T10:00:00Z', 'Book your boiler service for February.'), pair = await plan(instagram, '2027-01-13T15:00:00Z', 'Before and after: a leaking joint in Eastport. More at harbor.example/joints', [van, tap])
  assert.match((await done('drafts.check', { action: 'run', item_id: pair.id })).link_results.message, /cannot be tapped/)
  at('2027-01-13T09:00:00Z'); ok(await owner('calendar.pause', { action: 'pause', scope: 'all' }))
  await until('2027-01-13T12:00:00Z')
  assert.equal((await item(quiet.id)).state, 'paused')
  assert.deepEqual((await done('calendar.plan', { action: 'range', from: '2027-01-13', to: '2027-01-14' })).paused, [{ scope: 'all', account_id: null }])
  assert.equal((await agent('items.schedule', { action: 'publish', item_id: quiet.id, account_id: facebook })).refused, 'publishing_paused')
  const resumed = ok(await owner('calendar.pause', { action: 'resume', scope: 'all' }))
  assert.deepEqual([resumed.will_post.map(row => row.item_id), resumed.held_overdue.map(row => row.item_id)], [[pair.id], [quiet.id]])
  assert.equal(network.posts.size, 2)
  network.next.container = 'busy'
  await until('2027-01-13T15:20:00Z')
  const held = await item(pair.id)
  assert.deepEqual([held.state, held.hold.kind], ['held', 'rate_limit']); assert.equal(network.media.size, 1)
  await until('2027-01-13T15:40:00Z')
  const carousel = await item(pair.id)
  assert.equal(carousel.state, 'posted', JSON.stringify(carousel.hold)); assert.equal(network.media.get(carousel.network_id).pictures.length, 2)
  assert.match(network.media.get(carousel.network_id).caption, /More at harbor\.example\/joints$/, 'an address nobody can tap stays as it was written')

  // Thursday. Meta ends the sign-in: the post waits and says so, the owner signs in again, and it goes out once.
  // From now on the owner wants to say yes to every post. One was scheduled before that, and nobody was asked about it.
  const unasked = await plan(facebook, '2027-01-15T11:30:00Z', 'Bleed a radiator that stays cold at the top.')
  const setPolicy = async document => assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  await setPolicy({ ...policy, rules: [...policy.rules, { id: 'sends', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] })
  const hose = await plan(facebook, '2027-01-15T09:00:00Z', 'Drain the garden hose before the weekend.', [van]), loft = await plan(facebook, '2027-01-15T10:00:00Z', 'Is the lid still on your loft tank?')
  const closed = await plan(facebook, '2027-01-15T11:00:00Z', 'The office stays closed on Monday. Call the mobile for a burst pipe.')
  quiet.planned = await agent('items.schedule', { action: 'schedule', item_id: quiet.id, account_id: facebook, at: '2027-01-14T10:00:00Z' })
  for (const { planned } of [quiet, hose, loft, closed]) await yes(planned)
  network.expired = true
  await until('2027-01-14T10:05:00Z')
  assert.deepEqual([(await item(quiet.id)).state, (await item(quiet.id)).hold.kind], ['held', 'reconnect'])
  assert.equal((await done('accounts.connect', { action: 'list' })).items.find(row => row.id === facebook).state, 'expired')
  network.expired = false
  await consent(ok(await owner('accounts.connect', { action: 'reconnect', account_id: facebook })))
  assert.match((await item(quiet.id)).hold.reason, /is connected again\. Schedule this post again/)
  // Four more waited for Friday. Meanwhile the agent changed the words of one and the owner put one up by hand. One yes puts back the
  // one that is still what was approved, and the owner reads which stay and why.
  const lid = await item(loft.id)
  await done('drafts.revise', { action: 'save', item_id: loft.id, expected_revision: lid.revision, text: 'Is the lid still on your loft tank? Mice like it open.' })
  network.posts.set(`${PAGE.id}_777`, { id: `${PAGE.id}_777`, text: 'The office stays closed on Monday. Call the mobile for a burst pipe!', network: 'facebook', at: now, photos: [] })
  const back = () => agent('items.schedule', { action: 'put_back', account_id: facebook }), early = await back()
  assert.ok(early.waits, JSON.stringify(early))
  // The sign-in ends once more before the owner answers: that yes was for the connection before.
  network.expired = true
  await agent('inbox.read', { action: 'poll', account_id: facebook, entry_id: (await done('ledger.search', { action: 'search', state: 'posted' })).items.find(row => row.network_id === first.network_id).id })
  network.expired = false
  await consent(ok(await owner('accounts.connect', { action: 'reconnect', account_id: facebook })))
  const stale = `/agents/api/approvals/${early.waits.id}`, { approval: read0 } = (await app.json('owner', stale)).body
  assert.notEqual((await app.json('owner', `${stale}/approve`, { revision: read0.revision, summary_sha256: read0.summary_sha256 })).body.approval?.state, 'executed')
  assert.equal((await item(hose.id)).state, 'held')
  const said = await yes(await back(), 'once')
  assert.match(said.target.name, /^Put back 1 post held on facebook/); assert.equal(said.text, 'Drain the garden hose before the weekend.')
  assert.deepEqual(said.items.filter(line => line.startsWith('Not put back')).map(line => line.replace(/^.*?UTC\)\. /, '')), ['Its time has passed. Give it a new one.',
    'Its words, pictures or settings were changed after it was approved. Schedule it by itself.', `It is already on Facebook, put up by hand: https://www.facebook.com/${PAGE.username}/posts/777. Discard this copy.`,
    'An agent scheduled it without anybody\'s yes, and company policy asks for one now. Schedule it by itself.'])
  assert.deepEqual([await item(hose.id), await item(loft.id), await item(closed.id), await item(unasked.id)].map(row => [row.state, row.scheduled_at]),
    [['scheduled', '2027-01-15T09:00:00.000Z'], ['draft', '2027-01-15T10:00:00.000Z'], ['held', '2027-01-15T11:00:00.000Z'], ['held', '2027-01-15T11:30:00.000Z']])
  assert.equal((await back()).refused, 'conflict')
  await setPolicy(policy)
  assert.equal((await done('items.schedule', { action: 'publish', item_id: quiet.id, account_id: facebook })).outcome, 'posted')
  assert.equal([...network.posts.values()].filter(row => row.text.startsWith('Book your')).length, 1)

  // That evening an answer is lost and the Page does not list the post yet. Asked again at once, Stump sends nothing; a little later it finds the post.
  const late = await plan(facebook, '2027-01-14T18:00:00Z', 'Three signs a boiler wants a visit.')
  network.next.facebook = 'lost'; network.lists_late = true
  await until('2027-01-14T18:00:00Z')
  const again = async () => ok(await owner('items.schedule', { action: 'resolve', item_id: late.id, decision: 'retry' }))
  assert.equal((await item(late.id)).state, 'uncertain')
  now += 60_000; await again()
  assert.deepEqual([(await item(late.id)).state, (await item(late.id)).error.code], ['uncertain', 'not_shown_yet'])
  now += 300_000; await again()
  // Found later, it still went out when Facebook says it did, and its history says that nothing was sent again.
  const settled = await item(late.id)
  assert.deepEqual([settled.state, (await entry(settled.network_id)).posted_at], ['posted', '2027-01-14T18:00:00.000Z']); assert.ok(settled.history.some(row => /^found on the network.*nothing was sent again$/.test(row.reason)), JSON.stringify(settled.history))
  assert.equal([...network.posts.values()].filter(row => row.text.startsWith('Three signs')).length, 1)

  // Friday. The owner deleted Tuesday's post on Facebook. Its results are unknown, not zero; the others carry Meta's own counts.
  network.posts.get(found.network_id).deleted = true
  at('2027-01-15T12:00:00Z'); await app.scheduled(now)
  const read = async id => done('ledger.search', { action: 'get', entry_id: (await entry(id)).id }), counts = row => { const { likes, reposts, replies } = row.performance.at(-1); return [likes, reposts, replies] }
  const links = await read(first.network_id), pictures = await read(found.network_id), grams = await read(onInstagram.network_id)
  assert.deepEqual([counts(links), links.traffic.clicks], [[11, null, 1], 1])
  assert.deepEqual([counts(pictures), pictures.performance[0].likes], [[null, null, null], 11])
  assert.match(pictures.performance_note, /may have been removed/); assert.equal(links.performance_note, undefined)
  const missing = await agent('inbox.read', { action: 'poll', account_id: facebook, entry_id: (await entry(found.network_id)).id })
  assert.equal(missing.refused, 'post_not_found'); assert.match(missing.words, /may have been removed.*Do not post it again unasked/s)
  assert.deepEqual(counts(grams), [23, null, 0])

  // Later the owner removes the app at Meta and asks for deletion. A request Meta did not sign changes nothing.
  const asks = signed_request => app.request('meta', '/meta/data-deletion', { method: 'POST', type: 'application/x-www-form-urlencoded', body: new URLSearchParams({ signed_request }).toString() })
  assert.equal((await asks(network.signedRequest(undefined, 'f'.repeat(32)))).status, 400)
  const request = network.signedRequest(), deletion = await asks(request), answer = await deletion.json()
  assert.equal(deletion.status, 200, JSON.stringify(answer))
  assert.match(await (await app.request('visitor', answer.url.replace(app.origin, ''))).text(), /2 connected accounts were disconnected/)
  assert.deepEqual((await app.db.prepare('SELECT state,credentials FROM stump_accounts ORDER BY id').all()).results, [{ state: 'disconnected', credentials: null }, { state: 'disconnected', credentials: null }])
  assert.equal((await agent('items.schedule', { action: 'publish', item_id: wide.id, account_id: facebook })).refused, 'account_not_connected')
  // The owner signs in again later, and the old request sent once more ends nothing new.
  now += 86_400_000
  await consent(ok(await owner('accounts.connect', { action: 'start', network: 'instagram', owner: 'company' })))
  assert.equal((await (await asks(request)).json()).confirmation_code, answer.confirmation_code)
  assert.equal((await app.db.prepare("SELECT COUNT(*) AS n FROM stump_accounts WHERE state='connected'").first()).n, 1)

  // February is planned: 75 posts with a link of their own and pictures, one of them a picture and a link without words. Then the sign-in ends.
  const february = ok(await owner('accounts.connect', { action: 'start', network: 'facebook', owner: 'company' }))
  await consent(february)
  const facebookAgain = ok(await owner('accounts.connect', { action: 'complete', connection_id: february.connection_id, page_id: PAGE.id })).account.id, planned = []
  const syllables = 'ba ce di fo gu ha je ki lo mu na pe ri so tu va we xi yo zu'.split(' ')
  // Made-up words, so that no post nearly repeats another.
  const words = index => Array.from({ length: 8 }, (_, word) => { const n = index * 8 + word; return syllables[n % 20] + syllables[(n * 7 + index) % 20] + syllables[Math.floor(n / 20) % 20] }).join(' ')
  for (let index = 0; index < 75; index++) {
    const { short_url } = ok(await owner('links.manage', { action: 'shorten', destination: `https://harbor.example/february/${index}?utm_source=facebook&utm_medium=social&utm_content=post${index}` }))
    const { id } = ok(await owner('drafts.write', { action: 'create', format: 'post', account_id: facebookAgain, network: 'facebook', text: index === 3 ? short_url : `${words(index)}. ${short_url}` }))
    for (const [file, alt] of index % 2 ? [van, tap] : [van]) ok(await owner('items.media', { action: 'attach', item_id: id, file, alt }))
    planned.push({ id, at: new Date(Date.parse('2027-02-01T09:00:00Z') + index * 3_600_000).toISOString(), text: `${words(index)}.` })
  }
  // Somebody puts one up by hand before it is approved, which counts just the same.
  now += 60_000; network.posts.set(`${PAGE.id}_901`, { id: `${PAGE.id}_901`, text: planned[5].text, network: 'facebook', at: now, photos: [] }); now += 300_000
  // The first one was planned in another time zone than the rest. Its time passes before the yes, which holds for the others all the same.
  for (const [index, { id, at: time }] of planned.entries()) ok(await owner('items.schedule', { action: 'schedule', item_id: id, account_id: facebookAgain, at: time, ...(index ? {} : { time_zone: 'Asia/Kolkata' }) }))
  const ends = ok(await owner('drafts.write', { action: 'create', format: 'post', account_id: facebookAgain, network: 'facebook', text: 'Our phones are back.' }))
  network.expired = true
  await owner('items.schedule', { action: 'publish', item_id: ends.id, account_id: facebookAgain })
  network.expired = false
  await consent(ok(await owner('accounts.connect', { action: 'reconnect', account_id: facebookAgain })))
  // One is reworded while it waits: nobody approved it as it is now.
  ok(await owner('drafts.revise', { action: 'save', item_id: planned[7].id, text: `${planned[7].text} From today.` }))
  await setPolicy({ ...policy, rules: [...policy.rules, { id: 'sends', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P30D' }] })
  // What the agent reads, what the owner is secondAsk and what a yes does name the same posts, and the yes stays far from the 1,000 statements one request may send.
  const ask = () => agent('items.schedule', { action: 'put_back', account_id: facebookAgain }), preview = () => done('items.schedule', { action: 'put_back_preview', account_id: facebookAgain })
  const shown = async ({ waits, words: why }) => { assert.ok(waits, why); return (await app.json('owner', `/agents/api/approvals/${waits.id}`)).body.approval }
  const press = async ({ id, revision, summary_sha256 }) => {
    const answer = await app.request('owner', `/agents/api/approvals/${id}/approve`, { method: 'POST', body: JSON.stringify({ revision, summary_sha256, yes: 'once' }) })
    return { statements: Number(answer.headers.get('stump-test-statements')), body: await answer.json() }
  }
  // The pictures one call opens are limited: the last post's are recorded as large as that, so it waits for the next call.
  await app.db.prepare('UPDATE stump_media SET size=30000000 WHERE item_id=?').bind(planned[74].id).run()
  network.more_posts = true
  assert.match((await preview()).notes[0], /^Look at .* on Facebook first\. It has more recent posts than Stump could read/)
  network.more_posts = false
  // While the request waits, the first post's time passes, one is reworded and one is taken off: the yes serves all the others.
  const secondAsk = await shown(await ask())
  now = Date.parse(planned[0].at) + 60_000
  ok(await owner('drafts.revise', { action: 'save', item_id: planned[8].id, text: `${planned[8].text} From today.` }))
  ok(await owner('drafts.revise', { action: 'discard', item_id: planned[9].id }))
  const look = await preview()
  // The store breaks off at the last one: the ones before it are back, and the next yes takes it.
  await app.db.prepare(`CREATE TRIGGER breaks BEFORE UPDATE OF state ON stump_items WHEN OLD.id='${planned[73].id}' BEGIN SELECT RAISE(ABORT,'the store broke off'); END`).run()
  const pressed = await press(secondAsk)
  await app.db.prepare('DROP TRIGGER breaks').run()
  assert.equal(pressed.body.approval.state, 'executed', JSON.stringify(pressed.body))
  const going = planned.filter((_, index) => ![0, 5, 7, 8, 9, 74].includes(index)), stays = [[planned[0].id, 'time_passed'], [planned[5].id, 'out_by_hand'], [planned[7].id, 'changed'], [planned[8].id, 'changed'], [planned[74].id, 'next_call']]
  assert.deepEqual(look.goes_back.map(post => post.item_id), going.map(post => post.id))
  assert.deepEqual(look.left_out.filter(post => post.item_id !== ends.id).map(post => [post.item_id, post.reason]), stays)
  assert.deepEqual(look.goes_back.filter(post => post.look_first).map(post => post.item_id), [planned[3].id])
  assert.match(secondAsk.summary.target.name, /^Put back 72 posts/)
  for (const { id } of going) assert.equal(secondAsk.summary.items.filter(line => line.includes(`(item ${id}, `)).length, 1)
  assert.equal(secondAsk.summary.items.filter(line => line.endsWith('Look for it on Facebook first')).length, 1)
  assert.deepEqual((await app.db.prepare("SELECT id FROM stump_items WHERE account_id=? AND state='scheduled' ORDER BY scheduled_at").bind(facebookAgain).all()).results.map(row => row.id), going.slice(0, -1).map(post => post.id))
  assert.ok(pressed.statements > 400 && pressed.statements < 950, `a yes for 69 posts sent ${pressed.statements} statements`)
  await app.db.prepare('UPDATE stump_media SET size=length(bytes) WHERE item_id=?').bind(planned[74].id).run()
  // The rest goes back with a second yes, and each post is on the Page once.
  assert.equal((await press(await shown(await ask()))).body.approval.state, 'executed')
  for (const { at: time } of planned.slice(1)) { now = Date.parse(time); await app.scheduled(now) }
  for (const [index, { text }] of planned.entries()) if (index !== 3) assert.equal([...network.posts.values()].filter(row => row.text.startsWith(text)).length, [0, 7, 8, 9].includes(index) ? 0 : 1, text)
})
