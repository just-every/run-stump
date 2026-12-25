import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { stump } from './instance.mjs'
import { mastodon } from './mastodon-server.mjs'

const mediums = { published: 'social', handoff: 'community' }

for (const [name, before, after] of [['on', [], ['harbor.example']], ['off', ['harbor.example'], []]])
  test(`posts an agent released from an import go out when the company switches its link tags ${name} before their time`, async t => {
    let now = Date.parse('2027-01-11T08:00:00Z')
    const server = mastodon(), app = await stump({ edge: server.edge, clock: () => now })
    t.after(() => app.stop())
    await app.owner()
    const act = async (tool, args) => { const { status, body } = await app.action('owner', `stump.${tool}`, args); assert.equal(status, 200, JSON.stringify(body)); return body.result }
    if (before.length) await act('links.manage', { action: 'set_rules', own_domains: before, mediums })
    const at = new Date(now + 3600_000).toISOString(), text = 'Winter opening hours are here: https://www.harbor.example/hours'
    const file = { format: 'stump-posts', from: 'Oldtool', time_zone: 'UTC', accounts: [{ id: 'm', network: 'mastodon', handle: '@shop_a@social.harbor.example' }],
      posts: [{ id: 'p1', account: 'm', status: 'scheduled', at, text }, { id: 'p2', account: 'm', status: 'scheduled', at, text: 'The new kettles came from Sheffield: https://www.harbor.example/kettles' }] }
    const { plan_id } = await act('data.import', { action: 'import_plan', source: 'posts', file: { name: 'posts.json', text: JSON.stringify(file) } })
    while (!(await act('data.import', { action: 'import_apply', plan_id })).done);
    const [account] = (await act('accounts.connect', { action: 'list' })).items
    const { consent_url } = await act('accounts.connect', { action: 'reconnect', account_id: account.id, handle: 'shop_a@social.harbor.example' })
    await app.request('owner', `/app/connected/mastodon?${new URLSearchParams({ code: randomUUID(), state: new URL(consent_url).searchParams.get('state') })}`)

    const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Moving agent' })).body
    const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }]
    assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
    const items = (await act('drafts.revise', { action: 'list', state: 'paused' })).items, item_ids = items.map(item => item.id)
    const { clearance_id } = await act('calendar.plan', { action: 'record_clearance', item_ids, confirm_source_cleared: true })
    const released = await app.mcp(agent.token, 'stump.calendar.plan', { action: 'release_import', item_ids, clearance_id, confirm_source_cleared: true })
    assert.equal(released.result.structuredContent.released.length, 2)

    await act('links.manage', { action: 'set_rules', own_domains: after, mediums })
    // Other words than the ones released still wait for a person.
    const kettles = items.find(item => item.text.includes('kettles')).id
    await app.db.prepare("UPDATE stump_items SET text=replace(text,'Sheffield','Solingen') WHERE id=?").bind(kettles).run()
    now += 3660_000
    await app.scheduled(now)
    assert.equal(server.posts.length, 1)
    const [link] = /https:\S+/.exec(server.posts[0].text)
    assert.equal(new URL(link).searchParams.get('utm_medium'), after.length ? 'social' : null)
    assert.equal((await act('drafts.revise', { action: 'get', item_id: kettles })).state, 'held')
  })
