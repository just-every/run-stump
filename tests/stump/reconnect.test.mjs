import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { stump } from './instance.mjs'
import { mastodon } from './mastodon-server.mjs'

test('signing in to Mastodon as another account that works changes nothing for either: both send their planned posts', async t => {
  let now = Date.parse('2027-01-11T08:00:00Z')
  const server = mastodon(), app = await stump({ edge: server.edge, clock: () => now })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => { const { body } = await app.action('owner', `stump.${tool}`, args); return body.result ?? body }
  const consent = async (args, member) => {
    server.member = member
    const started = await act('accounts.connect', args)
    const back = await app.request('owner', `/app/connected/mastodon?${new URLSearchParams({ code: randomUUID(), state: new URL(started.consent_url).searchParams.get('state') })}`)
    const connection_id = new URL(back.headers.get('location'), app.origin).searchParams.get('connection')
    return (await act('accounts.connect', { action: 'list', connection_id })).connection.outcome
  }
  const start = { action: 'start', network: 'mastodon', owner: 'company', instance: 'social.harbor.example' }
  const a = (await consent(start, 'a')).account_id, b = (await consent(start, 'b')).account_id
  const plan = async (account_id, text) => {
    const { id } = await act('drafts.write', { action: 'create', format: 'post', account_id, network: 'mastodon', text })
    assert.equal((await act('items.schedule', { action: 'schedule', item_id: id, account_id, at: new Date(now + 3600_000).toISOString() })).item.state, 'scheduled')
    return id
  }
  await plan(a, 'Shop A opens at nine on Monday.'); await plan(b, 'The other shop has a new kettle for sale.')
  // The browser is still signed in as B, and the owner presses Reconnect beside A. Then a person connects the company's A as their own.
  assert.equal((await consent({ action: 'reconnect', account_id: a }, 'b')).code, 'different_account')
  assert.equal((await consent({ ...start, owner: 'me' }, 'a')).code, 'account_owned')
  assert.deepEqual([server.works('a'), server.works('b')], [true, true])
  now += 3660_000
  await app.scheduled(now)
  assert.deepEqual(server.posts.map(post => post.member).sort(), ['a', 'b'])
  assert.deepEqual((await act('accounts.connect', { action: 'list' })).items.map(account => account.state), ['connected', 'connected'])
})
