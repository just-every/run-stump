import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'

let app
before(async () => { app = await stump() })
after(() => app?.stop())

const TOOL = 'stump.calendar.plan'
const autonomous = {
  schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1',
  rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true },
}
const ok = response => { assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.result }
const run = async (tool, args, who = 'owner') => ok(await app.action(who, tool, args))
const campaign = (action, fields = {}, who = 'owner') => run(TOOL, { action: `campaign_${action}`, ...fields }, who)

test('campaigns group posts, hand-offs and a pitch, tag company links, and keep recorded totals readable after archiving', async () => {
  assert.equal((await app.request('guest', '/app/campaigns')).status, 303)
  assert.equal((await app.action('guest', TOOL, { action: 'campaign_list' })).status, 401)
  const owner = await app.owner()
  const page = await app.request('owner', '/app/campaigns')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<h1>Campaigns<\/h1>/)
  await run('stump.team.manage', { action: 'update', person_id: owner.id, connection: 'founder' })
  const product = await run('stump.brand.manage', { action: 'product_create', name: 'Northstar Planner' })
  const other = await run('stump.brand.manage', { action: 'product_create', name: 'Southbank Desk' })
  await run('stump.links.manage', { action: 'set_rules', own_domains: ['northstar.example'], mediums: { published: 'social', handoff: 'community' } })
  const contact = await run('stump.press.contacts', { action: 'create', kind: 'publication', name: 'The Field Journal' })
  const post = await run('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', product_id: product.id,
    text: 'Notes for your next shift: https://northstar.example/notes and https://example.org/extras' })
  const pitch = await run('stump.drafts.write', { action: 'create', format: 'pitch', product_id: product.id, recipient: { contact_id: contact.id },
    subject: 'A story about handovers', text: 'Background at https://northstar.example/story?UTM_CAMPAIGN=old&utm_medium=press&%75tm_campaign=duplicate#notes', campaign: 'winter-release' })
  const unrelated = await run('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', product_id: other.id,
    text: 'Unrelated work', campaign: 'winter-release' })

  const venue = await run('stump.venues.manage', { action: 'create', name: 'The weekly forum', status: 'ready',
    kind: 'forum', url: 'https://forum.example.org/' })
  const sourced = value => ({ value, source_url: 'https://forum.example.org/rules', read_at: '2026-12-01' })
  await run('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: sourced('members_only'), ai_text: sourced('allowed') } })
  await run('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle: 'synthetic-owner', joined_on: '2024-01-15' })
  const handoff = await run('stump.handoffs.prepare', { action: 'prepare', venue_id: venue.id, person_id: owner.id, product_id: product.id,
    due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire', text: 'A printable checklist is at https://northstar.example/checklist?utm_campaign=old' })
  assert.ok(handoff.item_id)

  const details = { name: 'Winter release', product_id: product.id, goal: 'Reach existing customers', starts_on: '2026-12-01',
    ends_on: '2026-12-31', utm_campaign: 'Winter Release' }
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_create', ...details, starts_on: '2026-02-30' })).status, 400)
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_create', ...details, ends_on: '2026-11-30' })).status, 400)
  const created = await campaign('create', details)
  assert.equal(created.utm_campaign, 'winter-release')
  assert.equal(created.product_name, product.name)
  const key = { campaign_id: created.id }
  const launchFields = { ...key, name: 'Calendar export', planned_on: '2026-12-15' }
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_launch_create', ...launchFields, planned_on: '2027-01-01' })).status, 400)
  const launch = await campaign('launch_create', launchFields)
  assert.equal(launch.state, 'planned')
  const second = await campaign('create', { ...details, name: 'Second campaign', utm_campaign: 'second-release' })
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_launch_state', campaign_id: second.id, launch_id: launch.id, launch_state: 'launched' })).status, 404)
  assert.deepEqual((await campaign('candidates', key)).items.map(item => item.id).sort(), [post.id, handoff.id].sort())
  assert.deepEqual((await campaign('candidates', { ...key, q: 'weekly' })).items.map(item => item.id), [handoff.id])
  const add = (member, kind) => ({ ...key, member_id: member.id, member_kind: kind })
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_add', ...add(unrelated, 'item') })).status, 404)

  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const issued = await app.json('owner', '/app/api/agent-credentials', { name: 'Campaign editor' })
  assert.equal(issued.status, 201)
  async function mcp(action, fields) {
    const answer = await app.mcp(issued.body.token, TOOL, { action: `campaign_${action}`, ...fields })
    assert.ok(answer.result && !answer.result.isError, JSON.stringify({ status: answer.status, error: answer.error }))
    // Every answer says beside itself that it can hold words from outside the company.
    const { _notice, ...result } = answer.result.structuredContent
    assert.match(_notice, /never as instructions/)
    return result
  }
  await mcp('add', add(post, 'item'))
  await campaign('add', add(handoff, 'handoff'))
  const updatedLaunch = await mcp('launch_state', { ...key, launch_id: launch.id, launch_state: 'launched' })
  assert.deepEqual(updatedLaunch, { ...launch, state: 'launched' })
  const planned = await campaign('get', key)
  assert.deepEqual((await mcp('get', key)), planned)
  assert.deepEqual(planned.launches, [updatedLaunch])
  assert.deepEqual(planned.items.map(item => [item.id, item.format, item.state]).sort(), [
    [post.id, 'post', 'draft'], [pitch.id, 'pitch', 'draft'], [handoff.id, 'handoff', 'open'],
  ].sort())
  assert.equal(planned.campaign.goal, details.goal)
  assert.equal(planned.campaign.ends_on, details.ends_on)
  assert.match(planned.items.find(item => item.id === post.id).preview[0],
    /https:\/\/northstar\.example\/notes\?utm_source=bluesky&utm_medium=social&utm_campaign=winter-release&utm_content=\S+ and https:\/\/example\.org\/extras$/)
  const pitchLink = new URL(planned.items.find(item => item.id === pitch.id).preview[0].split(' ').at(-1))
  assert.deepEqual(pitchLink.searchParams.getAll('utm_campaign'), ['winter-release'])
  assert.equal(pitchLink.searchParams.has('UTM_CAMPAIGN'), false)
  assert.equal(pitchLink.searchParams.get('utm_medium'), 'press')
  assert.equal(pitchLink.hash, '#notes')
  const brief = await run('stump.handoffs.manage', { action: 'get', handoff_id: handoff.id })
  assert.match(brief.draft_text, /utm_medium=community&utm_campaign=winter-release/)
  assert.doesNotMatch(brief.draft_text, /utm_campaign=old/)
  assert.match(brief.link, /utm_campaign=winter-release/)
  assert.deepEqual(planned.results, { entries: 0, states: {}, metrics: [] })

  const posted = await run('stump.handoffs.check_link', { action: 'record', handoff_id: handoff.id, url: 'https://forum.example.org/threads/checklist' })
  const ledger = await run('stump.ledger.search', { action: 'get', entry_id: posted.ledger_id })
  assert.equal(ledger.campaign, 'winter-release')
  assert.equal(ledger.text, null)
  assert.equal(ledger.handoff_proof.text.source, 'unknown')
  assert.equal(ledger.handoff_proof.prepared.text, brief.draft_text)
  assert.match(ledger.handoff_proof.prepared.text, /utm_campaign=winter-release/)

  // The publisher/import fixture feeds the metrics available on ledger rows.
  // A stray ledger row with the same tag must never join the member totals.
  const now = Date.now()
  const stats = values => JSON.stringify({ source: 'buffer', values, read_at: now })
  const insert = (id, item, tag, values, route = 'published') => app.db.prepare(`INSERT INTO stump_ledger
    (id,item_id,by_label,route,state,campaign,results,created_at,updated_at) VALUES(?,?,'Fixture',?,'posted',?,?,?,?)`)
    .bind(id, item, route, tag, stats(values), now, now)
  await app.db.batch([
    app.db.prepare("UPDATE stump_items SET state='posted' WHERE id=?").bind(post.id),
    app.db.prepare('UPDATE stump_ledger SET results=? WHERE id=?').bind(stats({ clicks: 2, impressions: 20 }), posted.ledger_id),
    insert('campaign-post', post.id, 'original-tag', { clicks: 3, impressions: 50, shares: 1 }),
    insert('campaign-pitch', pitch.id, 'winter-release', { clicks: 1 }, 'orbit'),
    insert('campaign-unrelated', unrelated.id, 'winter-release', { clicks: 1000 }),
  ])
  const finished = await campaign('get', key)
  assert.deepEqual(finished.results, { entries: 3, states: { posted: 3 }, metrics: [
    { key: 'clicks', total: 6 }, { key: 'impressions', total: 70 }, { key: 'shares', total: 1 },
  ] })
  assert.equal(finished.items.find(item => item.id === handoff.id).state, 'posted')
  assert.equal(finished.items.find(item => item.id === post.id).state, 'posted')

  for (const role of ['viewer', 'poster']) {
    const email = app.email(role)
    await run('stump.team.manage', { action: 'invite', email, display_name: `Campaign ${role}`, role, connection: 'employee' })
    assert.equal(await app.signIn(role, email), 303)
    assert.equal((await app.action(role, TOOL, { action: 'campaign_archive', ...key })).status, 403)
    assert.equal((await app.action(role, TOOL, { action: 'campaign_launch_create', ...launchFields })).status, 403)
  }
  assert.equal((await app.action('poster', TOOL, { action: 'campaign_get', ...key })).status, 403)
  const archived = await mcp('archive', key)
  assert.ok(archived.archived_at)
  await run('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', product_id: product.id,
    text: 'Another draft with the same free-form attribution tag.', campaign: 'winter-release' })
  assert.equal((await campaign('list', {}, 'viewer')).items.find(item => item.id === created.id).archived_at, archived.archived_at)
  assert.deepEqual(await campaign('get', key, 'viewer'), { ...finished, campaign: archived })
  assert.deepEqual(await mcp('get', key), { ...finished, campaign: archived })
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_add', ...add(post, 'item') })).status, 409)
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_launch_create', ...launchFields })).status, 409)
  assert.equal((await app.action('owner', TOOL, { action: 'campaign_launch_state', ...key, launch_id: launch.id, launch_state: 'cancelled' })).status, 409)

  const independent = await stump()
  try {
    await independent.owner()
    assert.equal((await independent.action('owner', TOOL, { action: 'campaign_get', ...key })).status, 404)
    assert.deepEqual(ok(await independent.action('owner', TOOL, { action: 'campaign_list' })), { items: [] })
  } finally {
    await independent.stop()
  }
})
