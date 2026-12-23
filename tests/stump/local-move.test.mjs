import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { APP, INSTAGRAM, jpeg, meta, PAGE } from './local-week/meta.mjs'

// A plumber leaves Buffer with a Facebook Page and an Instagram account, then an agent posts to both at once, and what
// Meta could not be asked stays open. Meta and Buffer's picture storage stand in at the network edge only.
let now = Date.parse('2027-01-10T09:00:00Z'), app
const network = meta({ now: () => now, picture: url => app.request('meta', new URL(url).pathname) })
const edge = request => new URL(request.url).host === 'buffer-media.example.test'
  ? new Response(Buffer.from(jpeg(1080, 1080), 'base64'), { headers: { 'content-type': 'image/jpeg' } }) : network.edge(request)
before(async () => { app = await stump({ edge, clock: () => now }) })
after(() => app?.stop())

const owner = (tool, args) => app.action('owner', `stump.${tool}`, args)
const act = async (tool, args) => { const answer = await owner(tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
const refusal = async (tool, args) => { const answer = await owner(tool, args); assert.notEqual(answer.status, 200, JSON.stringify(answer.body)); return answer.body }
async function until(iso) { for (const end = Date.parse(iso); now < end;) { now = Math.min(end, (Math.floor(now / 300_000) + 1) * 300_000); await app.scheduled(now) } }
const item = id => act('drafts.revise', { action: 'get', item_id: id })
/** The owner at Meta's consent screen, sent back with a code. */
async function consent(started) {
  const url = new URL(started.consent_url), callback = new URL(url.searchParams.get('redirect_uri'))
  assert.equal((await app.request('owner', `${callback.pathname}?${new URLSearchParams({ code: randomUUID(), state: url.searchParams.get('state') })}`)).status, 303)
  return (await act('accounts.connect', { action: 'list', connection_id: started.connection_id })).connection.outcome
}

const channel = (id, service, type, name) => ({ id, service, type, name, displayName: name, timezone: 'UTC', postingSchedule: [{ day: 'tue', paused: false, times: ['10:00'] }] })
const post = (id, channelId, status, text, dueAt, more = {}) => ({ id, channelId, status, text, dueAt, sentAt: null, updatedAt: '2027-01-09T09:00:00.000Z', externalLink: null, author: { name: 'Bo' }, tags: [], notes: [], error: null, assets: [], metrics: null, metadata: { type: 'post' }, ...more })
const picture = { type: 'image', mimeType: 'image/jpeg', source: 'https://buffer-media.example.test/van.jpg', image: { altText: 'The Harbor van in the frost' } }
const page = nodes => ({ data: { posts: { edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } } } })

test('a Facebook Page and an Instagram account move from Buffer, take one post for both, and never read an unanswered network as a missing post', async () => {
  await app.owner()
  const open = [
    post('f1', 'b-page', 'scheduled', 'Frost is due on Tuesday.', '2027-01-12T10:00:00.000Z', { metadata: { type: 'post', linkAttachment: { url: 'https://harbor.example/frost', title: 'Frost and pipes', text: null } } }),
    post('i1', 'b-gram', 'scheduled', 'The van is ready for the frost.', '2027-01-12T10:00:00.000Z', { assets: [picture], metadata: { type: 'post', firstComment: '#frost' } }),
    post('i2', 'b-gram', 'scheduled', 'Behind the scenes', '2027-01-13T10:00:00.000Z', { assets: [picture], metadata: { type: 'story' } }),
    post('g1', 'b-group', 'scheduled', 'Hello neighbours', '2027-01-13T10:00:00.000Z')]
  const sent = [post('f0', 'b-page', 'sent', 'Closed on New Year\'s Day.', '2026-12-31T10:00:00.000Z', { sentAt: '2026-12-31T10:00:00.000Z', externalLink: `https://www.facebook.com/${PAGE.id}/posts/121000`, metrics: [{ type: 'reactions', value: 4 }, { type: 'comments', value: 0 }] })]
  const file = { name: 'buffer.json', text: JSON.stringify({ format: 'buffer-graphql', answers: [{ data: { channels: [channel('b-page', 'facebook', 'page', PAGE.name), channel('b-gram', 'instagram', 'business', INSTAGRAM.username), channel('b-group', 'facebook', 'group', 'Eastport neighbours')] } }, page(open), page(sent)] }) }
  const preview = await act('data.import', { action: 'import_plan', source: 'buffer', file })
  assert.deepEqual([preview.counts.channels, preview.counts.sent, preview.counts.queued], [2, 1, 2])
  const refused = Object.fromEntries(preview.rejected.items.map(row => [row.source_id.split(':').at(-1), row.reason]))
  assert.deepEqual(Object.keys(refused).sort(), ['b-group', 'g1', 'i2'])
  assert.match(refused.i2, /is a story, which Stump does not post.*2027-01-13/); assert.match(refused['b-group'], /a Facebook group/)
  assert.ok(preview.warnings.some(note => /first comment/.test(note)))
  let moved; do moved = await act('data.import', { action: 'import_apply', plan_id: preview.plan_id }); while (!moved.done)

  // Both wait for their owner under the names Buffer gave. One sign-in at Meta opens two Pages, and the Page's own Reconnect link picks the right one.
  const waiting = Object.fromEntries((await act('accounts.connect', { action: 'list', include_unconnected: true })).items.map(row => [row.network, row]))
  assert.deepEqual([waiting.facebook.handle, waiting.facebook.state, waiting.instagram.handle], [PAGE.name, 'expired', INSTAGRAM.username])
  await act('setup.apps', { action: 'set', network: 'facebook', client_id: APP.id, client_secret: APP.secret })
  assert.equal((await consent(await act('accounts.connect', { action: 'reconnect', account_id: waiting.facebook.id }))).account_id, waiting.facebook.id)
  assert.equal((await consent(await act('accounts.connect', { action: 'start', network: 'instagram', owner: 'company' }))).account_id, waiting.instagram.id, 'a new connection takes the account the posts wait on')
  const facebook = waiting.facebook.id, instagram = waiting.instagram.id
  const again = await act('data.import', { action: 'import_plan', source: 'buffer', file })
  assert.equal(again.counts.created, 0, 'the same file is met by what it already brought, under the Page\'s username too')

  const [first, gram] = await Promise.all(['Frost is due', 'The van is ready'].map(async q => (await act('drafts.revise', { action: 'list', q })).items[0]))
  await until('2027-01-10T10:00:00Z')
  assert.deepEqual([first.state, gram.state, network.posts.size], ['paused', 'paused', 0])
  const released = await act('calendar.plan', { action: 'release_import', item_ids: [first.id, gram.id], confirm_source_cleared: true })
  assert.deepEqual([released.released.toSorted(), released.skipped], [[first.id, gram.id].toSorted(), []])
  await until('2027-01-12T10:05:00Z')
  assert.deepEqual([...network.posts.values()].map(row => [row.text, row.link]), [['Frost is due on Tuesday.', 'https://harbor.example/frost']])
  assert.deepEqual([...network.media.values()].map(row => [row.caption, row.pictures[0].alt]), [['The van is ready for the frost.', 'The Harbor van in the frost']])
  const history = (await act('ledger.search', { action: 'search', q: 'New Year' })).items[0]
  assert.deepEqual([history.imported, history.account_id, history.results.values], ['buffer', facebook, { reactions: 4 }])

  // One post for both accounts, asked for by an agent: the owner reads it for each account, and afterwards the approval leads to both.
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'rest', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Marketer' })).body
  const { master, variants } = await act('drafts.write', { action: 'master', text: 'Boiler services in February can be booked now.', account_ids: [facebook, instagram] })
  for (const variant of variants) await act('items.media', { action: 'attach', item_id: variant.id, file: { name: 'boiler.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: `A boiler, for ${variant.network}` })
  const asked = await app.mcp(token, 'stump.items.schedule', { action: 'schedule_master', master_id: master.id, at: '2027-01-13T10:00:00Z', idempotency_key: randomUUID() })
  assert.ok(asked.result?._meta?.['com.runeditrun/approval'], JSON.stringify(asked.error ?? asked.result))
  const path = `/agents/api/approvals/${asked.result?._meta['com.runeditrun/approval'].id}`, { approval } = (await app.json('owner', path)).body
  assert.deepEqual(approval.summary.recipients.toSorted(), [`Everyone, on facebook ${PAGE.username}`, `Everyone, on instagram @${INSTAGRAM.username}`])
  assert.equal(approval.summary.text.split('Boiler services in February').length, 3)
  for (const name of ['facebook', 'instagram']) assert.ok(approval.summary.items.some(line => line.includes(`image described as "A boiler, for ${name}"`)), JSON.stringify(approval.summary.items))
  const yes = await app.json('owner', `${path}/approve`, { revision: approval.revision, summary_sha256: approval.summary_sha256, yes: 'once' })
  assert.deepEqual([yes.body.approval.state, yes.body.approval.links.length], ['executed', 2], JSON.stringify(yes.body))
  await until('2027-01-13T10:05:00Z')
  const boilers = await Promise.all(variants.map(row => item(row.id)))
  assert.deepEqual(boilers.map(row => row.state), ['posted', 'posted'], JSON.stringify(boilers.map(row => row.hold ?? row.error)))

  // A send Meta never took, and one whose answer was lost while Meta's lists are down: neither is called missing until a list says so.
  const later = async (account_id, text, time) => {
    const draft = await act('drafts.write', { action: 'create', format: 'post', account_id, text })
    await act('items.media', { action: 'attach', item_id: draft.id, file: { name: 'tap.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'A dripping tap' })
    await act('items.schedule', { action: 'schedule', item_id: draft.id, account_id, at: time })
    return draft.id
  }
  const dropped = await later(facebook, 'A tap that drips wastes a bath a week.', '2027-01-14T10:00:00Z'), lost = await later(instagram, 'One worn washer, ten minutes.', '2027-01-14T10:00:00Z')
  Object.assign(network.next, { facebook: 'dropped', instagram: 'lost' }); network.lists_down = true
  await until('2027-01-14T10:00:00Z')
  const made = [...network.media.values()].at(-1), addresses = { [dropped]: `https://www.facebook.com/${PAGE.username}/posts/122999`, [lost]: `https://www.instagram.com/p/C${made.id.slice(-6)}/` }
  const settle = async id => refusal('items.schedule', { action: 'resolve', item_id: id, decision: 'posted', url: addresses[id] })
  // Under a policy that asks first for all but everyday work, an agent may look for its lost post. Sending it again still waits for the owner.
  const cautious = { ...document, rules: [{ id: 'everyday', class: 'standard', do: 'autonomous' }, { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: cautious }, 'PUT')).status, 200)
  const look = more => app.mcp(token, 'stump.items.schedule', { action: 'resolve', item_id: dropped, idempotency_key: randomUUID(), ...more })
  assert.equal((await look({ decision: 'posted' })).error?.code, 'outcome_unconfirmed')
  for (const more of [{ decision: 'posted', url: addresses[dropped] }, { decision: 'retry' }]) assert.ok((await look(more)).result?._meta?.['com.runeditrun/approval'], JSON.stringify(more))
  const unsettled = (await act('ledger.search', { action: 'search', q: 'A tap that drips' })).items[0]
  assert.equal((await refusal('inbox.read', { action: 'poll', account_id: facebook, entry_id: unsettled.id })).code, 'outcome_unconfirmed')
  for (const id of [dropped, lost]) {
    assert.equal((await item(id)).state, 'uncertain')
    assert.equal((await settle(id)).code, 'outcome_unconfirmed', 'a list that cannot be read proves nothing')
  }
  network.lists_down = false; now += 60_000
  assert.equal((await settle(dropped)).code, 'outcome_unconfirmed', 'nor does one read too soon after the send')
  made.deleted = true; now += 300_000
  for (const id of [dropped, lost]) assert.equal((await settle(id)).code, 'not_found_at_network')
  assert.equal([...network.posts.values()].filter(row => row.text.startsWith('A tap')).length, 0)

  // A correction takes the post down where it is, says what Meta would not let it do, and counts a post already gone as gone.
  const entries = (await act('ledger.search', { action: 'search', q: 'Boiler services', state: 'posted' })).items, entry = name => entries.find(row => row.network === name)
  const remove = name => ({ action: 'mark_removed', entry_id: entry(name).id, reason: 'The offer has ended' })
  const taken = await act('ledger.correct', remove('facebook'))
  assert.deepEqual([taken.state, taken.removal.network_delete.outcome, network.posts.get(entry('facebook').network_id).deleted], ['removed', 'deleted', true])
  network.granted.delete('instagram_manage_contents')
  const kept = await refusal('ledger.correct', remove('instagram'))
  assert.deepEqual([kept.code, network.media.get(entry('instagram').network_id).deleted], ['network_refused', undefined])
  network.media.get(entry('instagram').network_id).deleted = true
  assert.equal((await act('ledger.correct', remove('instagram'))).removal.network_delete.outcome, 'not_found')

  // Meta ends the sign-in for both. Asked to schedule there, Stump asks nobody for a yes to nothing: it names each account and where to reconnect it.
  const next = await act('drafts.write', { action: 'master', text: 'A second visit costs nothing in March.', account_ids: [facebook, instagram] })
  network.expired = true
  for (const { id } of next.variants) {
    await act('items.media', { action: 'attach', item_id: id, file: { name: 'visit.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'A plumber at a door' })
    await act('items.schedule', { action: 'schedule', item_id: id, account_id: (await item(id)).account_id, at: '2027-01-15T10:00:00Z' })
  }
  await until('2027-01-15T10:05:00Z')
  const stopped = async () => (await Promise.all(next.variants.map(row => item(row.id)))).map(row => [row.state, row.hold.kind, /^Reconnect /.test(row.hold.reason)])
  assert.deepEqual(await stopped(), [['held', 'reconnect', true], ['held', 'reconnect', true]])
  const nothing = await app.mcp(token, 'stump.items.schedule', { action: 'schedule_master', master_id: next.master.id, at: '2027-01-16T10:00:00Z', idempotency_key: randomUUID() })
  const { scheduled, held } = nothing.result.structuredContent ?? {}
  assert.deepEqual([scheduled, held?.map(row => [row.reason, row.account_id]).toSorted()], [[], [facebook, instagram].map(id => ['account_not_connected', id]).toSorted()], JSON.stringify(nothing.result))
  for (const row of held) assert.match(row.reconnect_url, /settings\/accounts\?reconnect=/)
  assert.deepEqual(await stopped(), [['held', 'reconnect', true], ['held', 'reconnect', true]], 'they still say to reconnect')
})

test('Facebook and Instagram send nothing twice, late or unseen, and take no other post or missing answer for their own', async () => {
  network.expired = false
  const accounts = Object.fromEntries((await act('accounts.connect', { action: 'list' })).items.map(row => [row.network, row.id])), { facebook, instagram } = accounts
  for (const account_id of [facebook, instagram]) await consent(await act('accounts.connect', { action: 'reconnect', account_id }))
  const rules = published => act('links.manage', { action: 'set_rules', own_domains: ['harbor.example'], mediums: { published, handoff: 'community' } })
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Second marketer' })).body
  const waits = async (tool, args) => { const answer = await app.mcp(token, `stump.${tool}`, { idempotency_key: randomUUID(), ...args }), id = answer.result?._meta?.['com.runeditrun/approval']?.id; assert.ok(id, JSON.stringify(answer.error ?? answer.result)); return (await app.json('owner', `/agents/api/approvals/${id}`)).body.approval.summary }
  const plan = async (account_id, text, at, picture = true) => {
    const draft = await act('drafts.write', { action: 'create', format: 'post', account_id, text })
    if (picture) await act('items.media', { action: 'attach', item_id: draft.id, file: { name: 'tap.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'A dripping tap' })
    await act('items.schedule', { action: 'schedule', item_id: draft.id, account_id, at })
    return draft.id
  }
  const onPage = start => [...network.posts.values()].filter(row => row.text.startsWith(start)).length

  // The answer is lost, and the link tags change before anyone looks. The post on the Page is still this one.
  await rules('social')
  const tagged = await plan(facebook, 'A boiler visit takes an hour: https://harbor.example/boiler', '2027-01-18T10:00:00Z', false)
  network.next.facebook = 'lost'; network.lists_late = true
  await until('2027-01-18T10:00:00Z')
  assert.equal((await item(tagged)).state, 'uncertain')
  await rules('referral'); now += 600_000
  await act('items.schedule', { action: 'resolve', item_id: tagged, decision: 'retry' })
  network.lists_late = false
  assert.deepEqual([(await item(tagged)).state, onPage('A boiler visit')], ['posted', 1])

  // A picture without words waits out a limit. Another picture somebody puts up by hand meanwhile is not taken for it.
  const silent = await plan(facebook, ' ', '2027-01-18T12:00:00Z')
  network.next.facebook = 'busy'
  await until('2027-01-18T12:00:00Z')
  assert.deepEqual([(await item(silent)).state, (await item(silent)).hold.kind], ['held', 'rate_limit'])
  const byHand = { id: `${PAGE.id}_122900`, text: '', photos: [], network: 'facebook', at: now }
  network.posts.set(byHand.id, byHand)
  await until('2027-01-18T13:30:00Z')
  assert.equal((await item(silent)).state, 'posted'); assert.notEqual((await item(silent)).network_id, byHand.id)

  // Instagram is down past three hours: the post waits for a person, as every missed time does, also once it is back.
  const outage = await plan(instagram, 'Stopcock stuck? Do not force it.', '2027-01-19T10:00:00Z')
  network.down = true
  await until('2027-01-19T10:20:00Z')
  assert.deepEqual([(await item(outage)).hold.kind, (await item(outage)).scheduled_at], ['rate_limit', '2027-01-19T10:00:00.000Z'])
  await until('2027-01-19T13:10:00Z'); network.down = false; await until('2027-01-19T14:00:00Z')
  const late = await item(outage)
  assert.deepEqual([late.state, late.hold.kind], ['held', 'overdue']); assert.match(late.hold.reason, /within three hours of its time/)

  // The address a browser shows names the same post; a share link names none, so nothing is said to be missing.
  const shared = await plan(instagram, 'Before you call: is the pilot light on?', '2027-01-20T10:00:00Z')
  network.next.instagram = 'lost'; network.lists_down = true
  await until('2027-01-20T10:00:00Z'); network.lists_down = false; now += 600_000
  const retry = await waits('items.schedule', { action: 'resolve', item_id: shared, decision: 'retry' })
  assert.match(retry.items[0], /with one image .*image described as "A dripping tap"/, 'a yes to sending again shows what goes out')
  const settle = url => ({ action: 'resolve', item_id: shared, decision: 'posted', url }), made = [...network.media.values()].at(-1)
  assert.equal((await refusal('items.schedule', settle('https://www.instagram.com/share/BAxyz'))).code, 'outcome_unconfirmed')
  assert.equal((await act('items.schedule', settle(`https://www.instagram.com/${INSTAGRAM.username}/p/C${made.id.slice(-6)}/?igsh=abc`))).item.network_id, made.id)

  // A time that has passed schedules nothing, and would take planned posts off the schedule: that still waits for a yes.
  const { master, variants } = await act('drafts.write', { action: 'master', text: 'Radiators cold at the top want bleeding.', account_ids: [facebook, instagram] })
  for (const { id } of variants) await act('items.media', { action: 'attach', item_id: id, file: { name: 'radiator.jpg', type: 'image/jpeg', base64: jpeg(1080, 1080) }, alt: 'A radiator key' })
  await act('items.schedule', { action: 'schedule_master', master_id: master.id, at: '2027-01-21T10:00:00Z' })
  await waits('items.schedule', { action: 'schedule_master', master_id: master.id, at: '2027-01-02T10:00:00Z' })
  assert.deepEqual(await Promise.all(variants.map(async row => (await item(row.id)).state)), ['scheduled', 'scheduled'])

  // Comments arrive without characters nobody can see, and a list too long to read says so.
  const boiler = (await act('ledger.search', { action: 'search', q: 'A boiler visit', state: 'posted' })).items[0], poll = { action: 'poll', account_id: facebook, entry_id: boiler.id }
  const asked = network.comment(boiler.network_id, 'Élodie\u202e Martin', 'Do you\u{e0041} come out on Sundays?')
  network.more_comments = true
  assert.match((await act('inbox.read', poll)).incomplete, /more comments than one read takes/)
  network.more_comments = false
  assert.equal((await act('inbox.read', poll)).incomplete, undefined)
  const comment = (await act('inbox.read', { action: 'list', account_id: facebook })).items.find(row => row.network_id === asked)
  assert.deepEqual([comment.author, comment.text], ['Élodie Martin', 'Do you come out on Sundays?'])

  // An answer a limit holds goes out by itself once the limit lifts; writing it again does not send it early.
  const reply = text => ({ action: 'reply', inbox_item_id: comment.id, account_id: facebook, text })
  network.next.answer = 'busy'
  const waiting = await act('inbox.reply', reply('Yes, for emergencies.'))
  assert.deepEqual([waiting.state, waiting.hold.kind], ['held', 'rate_limit'])
  assert.equal((await refusal('inbox.reply', reply('Yes, in an emergency.'))).code, 'held')
  await until(new Date(now + 3_900_000).toISOString())
  const answer = (await act('ledger.search', { action: 'search', q: 'Yes, for emergencies.' })).items[0]
  const drew = (await act('ledger.search', { action: 'get', entry_id: answer.id })).performance.at(-1)
  assert.deepEqual([drew.likes, drew.reposts, drew.replies], [2, null, 0], 'an answer has counts of its own')

  // Meta says the same of an answer that is gone and of one it no longer shows: only the comment's own answers tell.
  const remove = { action: 'mark_removed', entry_id: answer.id, reason: 'Wrong days' }
  network.hidden.add(answer.network_id)
  assert.equal((await refusal('ledger.correct', remove)).code, 'network_refused')
  network.comments.delete(answer.network_id)
  assert.equal((await act('ledger.correct', remove)).removal.network_delete.outcome, 'not_found')

  // Erasing her takes her name out of the answers an agent was given, however its capitals were written.
  const named = async () => (await app.db.prepare("SELECT COUNT(*) AS n FROM agent_door_calls WHERE instr(outcome,'lodie Martin')>0").first()).n
  assert.equal((await app.mcp(token, 'stump.drafts.write', { action: 'create', format: 'post', account_id: facebook, text: 'Thanks to Élodie Martin for asking.', idempotency_key: randomUUID() })).result?.isError, false)
  assert.equal(await named(), 1)
  await act('data.erase', { action: 'erase', subject: { kind: 'engager', handles: { facebook: 'élodie martin' } } })
  assert.equal(await named(), 0)
})
