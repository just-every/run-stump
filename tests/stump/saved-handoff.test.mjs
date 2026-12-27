import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workshop, prepare, manage, revise, words, rules } from './saved-handoff.mjs'

test('the manager’s agent prepares one current saved draft and cannot perform the member’s reserved step', async t => {
  const { app, act, agent, member, manager, target, venue, write, save, request, internalOnly } = await workshop(t)
  const original = await write('I work at Synthetic Woodworks. We make toys.')
  const chosen = await save(original)
  const twin = await write()
  const before = await act(revise, { action: 'get', item_id: chosen.id })
  assert.equal(chosen.text, twin.text)
  assert.equal(chosen.revision, 2)
  const args = request(chosen)
  const standard = async (tool, args, measure) => {
    const reply = await agent(tool, args)
    assert.equal(reply.error, null)
    assert.deepEqual(reply.result._meta['com.runeditrun/decision'].classes,
      [{ class: 'standard', rule: 'everyday', do: 'autonomous', facts: { measure } }])
    return reply.result.structuredContent
  }
  const handed = await standard(prepare, args, 1)
  assert.deepEqual([handed.item_id, handed.checked_revision, handed.person_id, handed.draft_text], [chosen.id, 2, member.id, words])
  assert.deepEqual([handed.history[0].person_id, handed.step.account_handle, handed.delivery.source_url], [manager.id, 'jules_builds', rules])
  assert.equal(handed.delivery.step, 'Post the checked submission by hand')
  assert.equal((await standard(prepare, args, 1)).id, handed.id)
  assert.equal((await agent(prepare, request(chosen))).error.code, 'delivery_reserved')
  assert.deepEqual((await standard(manage, { action: 'queue' }, 0)).items.map(h => h.id), [handed.id])
  const get = { action: 'get', handoff_id: handed.id }
  assert.equal((await standard(manage, get, 0)).checked_revision, 2)
  assert.equal((await act(manage, get, 'member')).draft_text, words)
  assert.equal((await app.action('other', manage, get)).body.code, 'not_found')
  assert.equal((await act(manage, { action: 'queue' }, 'other')).total, 0)
  const after = await act(revise, { action: 'get', item_id: chosen.id })
  assert.deepEqual([after.history, after.revisions], [before.history, before.revisions])
  assert.deepEqual((await act(revise, { action: 'list', venue_id: venue.id })).items.map(item => item.id).sort(), [chosen.id, twin.id].sort())
  const changed = await standard(manage, { action: 'edit', handoff_id: handed.id, expected_revision: handed.revision, draft_text: words + ' Made by hand.' }, 1)
  assert.deepEqual([changed.item_id, changed.checked_revision], [chosen.id, 3])
  const blocked = await agent('stump.venues.members', { action: 'apply', venue_id: target.venue_id, handle: 'manager_builds' })
  assert.deepEqual([blocked.error.code, blocked.error.rule], ['policy_blocked', 'human'])
  assert.equal((await act('stump.venues.members', { action: 'list', venue_id: venue.id })).applications.length, 0)
  assert.equal((await agent('stump.handoffs.check_link', { action: 'record', handoff_id: handed.id, url: venue.url + 'post' })).error.code, 'forbidden')
  assert.deepEqual((await app.json('owner', '/agents/api/approvals')).body.approvals, [])
  await internalOnly()
})
