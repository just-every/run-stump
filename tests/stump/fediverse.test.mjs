import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'

// A server that speaks Mastodon's API without being Mastodon stands in at the network edge: it refuses a request that
// names no user-agent, gives its posts ULIDs, keeps no idempotency keys and hides a post whose visibility nobody named.
const MINUTE = 60_000, ORIGIN = 'https://social.harbor.example', ELSEWHERE = 'https://other.example/@guest/1100'
let now = Date.parse('2027-01-11T08:00:00Z'), app, token, account
const server = { scopes: [], tokens: new Map(), posts: [], nameless: 0, searches: false, finds: true, sources: true, lose: false, down: false }
const ulid = () => `01J${[...randomBytes(23)].map(byte => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[byte % 32]).join('')}`
const guest = ulid(), author = { id: ulid(), username: 'harbor', acct: 'harbor', display_name: 'Harbor Plumbing', url: `${ORIGIN}/@harbor`, bot: false, followers_count: 40 }
const json = (body, status = 200) => Response.json(body, { status })

async function edge(request) {
  const url = new URL(request.url), path = url.pathname
  if (url.origin !== ORIGIN) return null
  if (!request.headers.get('user-agent')) { server.nameless++; return json({ error: "I'm a teapot: no user-agent sent with request" }, 418) }
  if (path === '/api/v1/apps') {
    const asked = new URLSearchParams(await request.text()); server.scopes.push(asked.get('scopes'))
    return json({ client_id: `synthetic-${server.scopes.length}`, client_secret: 'synthetic', redirect_uri: asked.get('redirect_uris'), scopes: asked.get('scopes').split(' ') })
  }
  if (path === '/oauth/token') { const access = randomBytes(12).toString('hex'); server.tokens.set(access, server.scopes.at(-1)); return json({ access_token: access, token_type: 'Bearer', scope: server.scopes.at(-1), created_at: Math.floor(now / 1000) }) }
  if (path === '/oauth/revoke') return json({})
  if (path === '/api/v2/instance') return json({ domain: 'social.harbor.example', title: 'Harbor', version: '0.17.0', rules: [], configuration: { statuses: { max_characters: 5000, max_media_attachments: 6, characters_reserved_per_url: 25 } } })
  if (!server.tokens.has(request.headers.get('authorization')?.slice(7))) return json({ error: 'Unauthorized' }, 401)
  if (path === '/api/v1/accounts/verify_credentials') return json(author)
  if (path === '/api/v2/search') return !server.searches ? json({ error: 'Forbidden: token has insufficient scope permission' }, 403) : json({ statuses: server.finds ? [{ id: guest, uri: ELSEWHERE, url: ELSEWHERE, created_at: new Date(now).toISOString() }] : [], accounts: [], hashtags: [] })
  if (path === `/api/v1/accounts/${author.id}/statuses`) {
    if (server.down) return json({ error: 'Service Unavailable' }, 503)
    const newest = [...server.posts].reverse(), before = url.searchParams.get('max_id')
    return json(before ? newest.slice(newest.findIndex(post => post.id === before) + 1) : newest)
  }
  if (path === '/api/v1/statuses' && request.method === 'POST') {
    const sent = new URLSearchParams(await request.text()), id = ulid()
    const post = { id, uri: `${ORIGIN}/users/harbor/statuses/${id}`, url: `${ORIGIN}/@harbor/statuses/${id}`, created_at: new Date(now).toISOString(), visibility: sent.get('visibility') ?? 'unlisted',
      spoiler_text: sent.get('spoiler_text') ?? '', in_reply_to_id: sent.get('in_reply_to_id'), content: `<p>${sent.get('status').replace(/@(\w+)@[\w.]+\w/g, '<a href="https://other.example/@$1">@<span>$1</span></a>')}</p>`, text: sent.get('status'), account: author }
    server.posts.push(post)
    return server.lose ? json({ error: 'Service Unavailable' }, 503) : json(post)
  }
  const [, id, source] = /^\/api\/v1\/statuses\/([0-9A-Z]{26})(\/source)?$/.exec(path) ?? [], post = server.posts.find(row => row.id === id)
  if (!post || source && !server.sources) return json({ error: 'Not Found' }, 404)
  return json(source ? { id, text: post.text, spoiler_text: post.spoiler_text } : post)
}

const act = async (tool, args) => { const answer = await app.action('owner', `stump.${tool}`, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
const refused = async (tool, args) => { const answer = await app.action('owner', `stump.${tool}`, args); assert.notEqual(answer.status, 200, JSON.stringify(answer.body)); return answer.body }
const write = async (text, more = {}) => (await act('drafts.write', { action: 'create', format: 'post', account_id: account, network: 'mastodon', text, ...more })).id
const item = id => act('drafts.revise', { action: 'get', item_id: id })
const publish = id => act('items.schedule', { action: 'publish', item_id: id, account_id: account })
const up = text => server.posts.filter(post => post.text === text)

before(async () => {
  app = await stump({ edge, clock: () => now })
  await app.owner()
  const rules = [{ id: 'rest', class: '*', do: 'autonomous' }, { id: 'send', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  token = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body.token
  const started = await act('accounts.connect', { action: 'start', network: 'mastodon', owner: 'company', instance: 'social.harbor.example' }), consent = new URL(started.consent_url)
  await app.request('owner', `/app/connected/mastodon?${new URLSearchParams({ code: randomUUID(), state: consent.searchParams.get('state') })}`)
  account = (await act('accounts.connect', { action: 'list' })).items.find(row => row.network === 'mastodon').id
})
after(() => app?.stop())

test('a fediverse server that is not Mastodon connects and publishes to whom the approval says, and a post whose answer was lost is found there, never sent twice', async () => {
  assert.equal(server.nameless, 0, 'every request says who is asking')
  assert.match(server.scopes.at(-1), /\bread:search\b/)

  // The approval names who will see the post, and that is what the server is asked for.
  for (const [visibility, recipients, text] of [[undefined, 'Everyone', 'Lag the outside tap before the frost.'], ['unlisted', 'Everyone with the link or who follows the account', 'Our workshop shuts at noon on Saturday.'],
    ['private', 'Followers only', 'Who wants a spare radiator key?']]) {
    const id =await write(text, visibility ? { visibility } : {})
    const asked = await app.mcp(token, 'stump.items.schedule', { action: 'publish', item_id: id, account_id: account }), waits = asked.result?._meta?.['com.runeditrun/approval']
    assert.ok(waits, JSON.stringify(asked))
    const { approval } = (await app.json('owner', `/agents/api/approvals/${waits.id}`)).body
    assert.equal(approval.summary.recipients.length, 1); assert.ok(approval.summary.recipients[0].startsWith(`${recipients}, on mastodon `), approval.summary.recipients[0])
    assert.equal(approval.summary.text, text); assert.equal(up(text).length, 0)
    const { status, body } = await app.json('owner', `/agents/api/approvals/${waits.id}/approve`, { revision: approval.revision, summary_sha256: approval.summary_sha256 })
    assert.deepEqual([status, body.approval.state], [200, 'executed'])
    assert.deepEqual(up(text).map(post => post.visibility), [visibility ?? 'public'])
    assert.deepEqual([(await item(id)).state, (await item(id)).url], ['posted', up(text)[0].url])
  }

  // The server took the post and its answer was lost, and it cannot be read either.
  const text = 'The van is ready for the frost, painted by @guest@other.example.', id = await write(text), sentAt = now
  server.lose = server.down = true
  await publish(id)
  assert.equal((await item(id)).state, 'uncertain'); assert.equal(up(text).length, 1)
  now += 10 * MINUTE; server.lose = false
  await act('items.schedule', { action: 'resolve', item_id: id, decision: 'retry' })
  assert.equal((await item(id)).state, 'uncertain', 'a server that cannot be read says nothing about the post')
  assert.equal(up(text).length, 1)
  server.down = false
  await act('calendar.pause', { action: 'pause', scope: 'all' })
  assert.equal((await refused('items.schedule', { action: 'resolve', item_id: id, decision: 'retry' })).code, 'publishing_paused')
  assert.equal((await item(id)).state, 'uncertain', 'a Pause settles nothing')
  await act('calendar.pause', { action: 'resume', scope: 'all' })
  // Some servers do not give a post's source: its words as shown say whether it is this one.
  server.sources = false
  await act('items.schedule', { action: 'resolve', item_id: id, decision: 'retry' })
  server.sources = true
  const found = await item(id)
  assert.deepEqual([found.state, found.url, up(text).length], ['posted', up(text)[0].url, 1])
  assert.equal((await app.db.prepare('SELECT posted_at FROM stump_ledger WHERE item_id=?').bind(id).first()).posted_at, sentAt, 'it went up when the server says it did')

  // Another answer is lost, and the address given is of a post Stump already has for another item.
  const twin = await write('Two joiners start with us on Monday.')
  server.lose = server.down = true
  await publish(twin)
  server.lose = server.down = false
  const [mine] = up('Two joiners start with us on Monday.')
  const taken = await refused('items.schedule', { action: 'resolve', item_id: twin, decision: 'posted', url: found.url })
  assert.equal(taken.code, 'not_found_at_network')
  // Taken down there, it is not shown: too soon proves nothing, and later Stump says so and sends nothing.
  server.posts.splice(server.posts.indexOf(mine), 1)
  assert.equal((await refused('items.schedule', { action: 'resolve', item_id: twin, decision: 'posted' })).code, 'outcome_unconfirmed')
  now += 10 * MINUTE
  assert.equal((await refused('items.schedule', { action: 'resolve', item_id: twin, decision: 'posted' })).code, 'not_found_at_network')
  assert.equal((await item(twin)).state, 'uncertain')
  server.posts.push(mine)
  assert.equal((await act('items.schedule', { action: 'resolve', item_id: twin, decision: 'posted' })).item.url, mine.url)

  // A server whose clock runs behind, or that shows the content warning its own way, may have the post: nothing is sent again.
  for (const [words, odd] of [['The yard gate has a new lock from today.', post => { post.created_at = new Date(now - 2 * MINUTE).toISOString() }], ['Wires and pipes share the north wall.', post => { post.spoiler_text = 'Q&amp;A' }]]) {
    const unsure = await write(words, { content_warning: 'Q&A' })
    server.lose = server.down = true
    await publish(unsure); odd(up(words)[0])
    server.lose = server.down = false; now += 10 * MINUTE
    await act('items.schedule', { action: 'resolve', item_id: unsure, decision: 'retry' })
    assert.deepEqual([(await item(unsure)).state, up(words).length], ['uncertain', 1])
    assert.equal((await act('items.schedule', { action: 'resolve', item_id: unsure, decision: 'posted', url: up(words)[0].url })).item.state, 'posted')
  }

  // A thread confirmed by its first post waits for the rest, which a resume sends once.
  const parts = ['Three things before a frost.', 'Lag the tap.', 'Find the stopcock.'], thread = (await act('drafts.write', { action: 'create', format: 'thread', account_id: account, network: 'mastodon', parts })).id
  server.lose = server.down = true
  await publish(thread)
  server.lose = server.down = false; now += 10 * MINUTE
  // The address of a part after the first settles nothing.
  const middle = { ...up(parts[0])[0], id: ulid(), text: parts[1], content: `<p>${parts[1]}</p>` }
  middle.url = `${ORIGIN}/@harbor/statuses/${middle.id}`; server.posts.push(middle)
  assert.match(JSON.stringify(await refused('items.schedule', { action: 'resolve', item_id: thread, decision: 'posted', url: middle.url })), /first part/)
  server.posts.pop()
  const confirmed = await act('items.schedule', { action: 'resolve', item_id: thread, decision: 'posted', url: up(parts[0])[0].url })
  assert.equal(confirmed.item.state, 'partly_posted')
  // Its first part was mended there since, which says nothing about the ones after it.
  up(parts[0])[0].edited_at = new Date(now).toISOString()
  await act('items.schedule', { action: 'resume', item_id: thread })
  assert.deepEqual([(await item(thread)).state, ...parts.map(part => up(part).length)], ['posted', 1, 1, 1])
  assert.equal(up(parts[2])[0].in_reply_to_id, up(parts[1])[0].id)

  // An answer to a post on another server is found through this one, which an account connected before Stump asked for that refuses.
  const words = 'We run a van to Eastport on Tuesdays, and can look at it then.', answer = await write(words, { format: 'reply', reply_to: { url: ELSEWHERE } })
  await publish(answer)
  const failed = await item(answer)
  assert.deepEqual([failed.state, failed.error.code, up(words).length], ['failed', 'reply_lookup_not_allowed', 0]); assert.match(failed.error.message, /Reconnect the account/)
  server.searches = true
  await publish(answer)
  assert.deepEqual([(await item(answer)).state, up(words)[0].in_reply_to_id], ['posted', guest])

  // The post it answers cannot be found for now, so nothing says the answer is not up. A yes to send again names all that goes out.
  const late = 'Our surveyor is in Eastport on the ninth and brings the drawings.', second = await write(late, { format: 'reply', reply_to: { url: ELSEWHERE }, content_warning: 'Plumbing' })
  server.lose = server.down = true
  await publish(second)
  server.lose = server.down = server.finds = false; now += 10 * MINUTE
  assert.equal((await refused('items.schedule', { action: 'resolve', item_id: second, decision: 'posted' })).code, 'outcome_unconfirmed')
  server.finds = true
  const again = await app.mcp(token, 'stump.items.schedule', { action: 'resolve', item_id: second, decision: 'retry' }), held = again.result?._meta?.['com.runeditrun/approval']
  assert.ok(held, JSON.stringify(again))
  const line = (await app.json('owner', `/agents/api/approvals/${held.id}`)).body.approval.summary.items[0]
  for (const said of [late, `answers ${ELSEWHERE}`, 'content warning: Plumbing']) assert.ok(line.includes(said), line)
  await act('items.schedule', { action: 'resolve', item_id: second, decision: 'posted' })
  assert.deepEqual([(await item(second)).state, up(late).length], ['posted', 1])

  // The server ends the sign-in before it can say whether a post is up: that stays unknown, and is not a draft to edit and send.
  const last = await write('Tools are half price in the yard until noon.'), ahead = []
  for (const text of ['A ladder to lend, just ask at the desk.', 'Copper offcuts are free for the school.']) {
    ahead.push(await write(text))
    await act('items.schedule', { action: 'schedule', item_id: ahead.at(-1), account_id: account, at: new Date(now + 24 * 60 * MINUTE).toISOString() })
  }
  server.lose = server.down = true
  await publish(last)
  server.lose = server.down = false; now += 10 * MINUTE; server.tokens.clear()
  await act('items.schedule', { action: 'resolve', item_id: last, decision: 'retry' })
  assert.equal((await item(last)).state, 'uncertain')
  assert.notEqual((await act('accounts.connect', { action: 'list' })).items.find(row => row.id === account).state, 'connected')

  // The owner hears once of the account to connect again and once of the post nobody confirmed, in Stump's words only.
  const friday = await write('The yard shuts early on Friday.')
  await app.db.prepare("UPDATE stump_items SET state='scheduled',scheduled_at=? WHERE id=?").bind(now, friday).run()
  const told = () => app.sentTo('synthetic-stump-owner@example.com').filter(message => message.subject.startsWith('Stump: '))
  for (let minute = 0; minute < 90; minute += 30) { await app.scheduled(now); now += 30 * MINUTE }
  assert.equal((await item(friday)).hold.kind, 'reconnect')
  assert.equal(told().length, 2)
  const mailed = told().map(message => message.content[0].value).join('\n')
  assert.equal(mailed.match(/Connect again: /g).length, 1); assert.match(mailed, /Connect again: @harbor@social\.harbor\.example on Mastodon/); assert.match(mailed, /Not confirmed: @harbor@social\.harbor\.example on Mastodon/)
  assert.match(mailed, /Mastodon did not confirm this post, so it may or may not be out/)
  assert.doesNotMatch(mailed, /yard|Tools are|Unauthorized|Service Unavailable/)

  // Stump does not collect replies there, and says so rather than answering with none.
  assert.equal((await act('inbox.read', { action: 'list', account_id: account })).not_collected.network, 'mastodon')

  // Signed in again, the owner puts back what waited. One went up by hand meanwhile and stays; a server that cannot be read puts nothing back.
  const [ladder, copper] = ahead
  const back = await act('accounts.connect', { action: 'reconnect', account_id: account })
  await app.request('owner', `/app/connected/mastodon?${new URLSearchParams({ code: randomUUID(), state: new URL(back.consent_url).searchParams.get('state') })}`)
  const hand = ulid(); server.posts.push({ ...server.posts[0], id: hand, url: `${ORIGIN}/@harbor/statuses/${hand}`, created_at: new Date(now).toISOString(), content: '<p>A ladder to lend, just ask at the desk!</p>', text: 'by hand' })
  server.down = true
  assert.equal((await refused('items.schedule', { action: 'put_back', account_id: account })).code, 'network_error')
  server.down = false
  const { put_back, left_out } = await act('items.schedule', { action: 'put_back', account_id: account })
  assert.deepEqual([put_back.map(row => [row.id, row.state]), left_out.map(row => [row.item_id, row.reason])], [[[copper, 'scheduled']], [[friday, 'never_approved'], [ladder, 'out_by_hand']]])
  now += 25 * 60 * MINUTE; await app.scheduled(now)
  assert.deepEqual([(await item(copper)).state, up('Copper offcuts are free for the school.').length, up('A ladder to lend, just ask at the desk.').length], ['posted', 1, 0])
})
