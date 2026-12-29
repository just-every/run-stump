import assert from 'node:assert/strict'
import { test } from 'node:test'
import surface from '../../agent-surface.json' with { type: 'json' }
import { resolveArgs, subset } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'
import { paired } from './paired.mjs'
import { workshop, policy, prepare, manage, revise, words, rules } from './saved-handoff.mjs'

test('the declared saved post and Show HN preparation journeys use standard policy and leave the person’s step visible', async t => {
  const { agent, product, manager, internalOnly } = await workshop(t)
  const fixtures = {
    hn_venue: 'https://news.ycombinator.com/show?fixture=workshop',
    bsky_venue: 'https://bsky.app/profile/builders.synthetic.example',
    bsky_handle: 'manager.synthetic.example', handoff_sky_text: words,
    scheduleAt: new Date(Date.now() + 3 * 86400000).toISOString(),
  }
  const outputs = new Map([['product', product]])
  for (const id of ['hn-venue', 'show-hn', 'handoff-sky-venue', 'handoff-sky-rules', 'handoff-sky-member',
    'handoff-sky-compose', 'handoff-sky-save', 'handoff-sky', 'handoff-sky-read']) {
    const step = surface.journey.find(entry => entry.id === id)
    const answer = await agent(step.tool, resolveArgs(step.args, outputs, { sponsor: manager, fixtures }))
    assert.equal(answer.error, null, id + ' ' + answer.error?.code)
    const classes = answer.result._meta['com.runeditrun/decision'].classes
    assert.deepEqual(classes.map(entry => entry.class), ['standard'])
    assert.ok(subset(classes, step.expect), id)
    outputs.set(id, answer.result.structuredContent)
  }
  const kit = outputs.get('show-hn')
  assert.deepEqual([kit.person_id, kit.item_id, kit.draft_text], [manager.id, null, null])
  assert.match(kit.step.requirement.reason, /maker writes and submits/)
  const job = outputs.get('handoff-sky-read')
  assert.deepEqual([job.item_id, job.item_revision, job.checked_revision, job.step.account_handle],
    [outputs.get('handoff-sky-compose').id, 2, 2, fixtures.bsky_handle])
  await internalOnly()
})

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
  assert.equal((await app.action('other', revise, { action: 'get', item_id: chosen.id })).body.code, 'not_found')
  assert.equal((await act(revise, { action: 'list', venue_id: venue.id }, 'other')).total, 0)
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
  await act('stump.team.manage', { action: 'set_role', person_id: manager.id, role: 'contributor' }, 'owner')
  assert.equal((await agent(prepare, request(twin))).error.code, 'forbidden')
  assert.equal((await agent(prepare, { ...request(twin), person_id: manager.id })).error.code, 'not_found')
  assert.equal((await agent(prepare, args)).error.code, 'forbidden')
  assert.equal((await act(manage, { action: 'queue' }, 'member')).total, 1)
  await internalOnly()
})

test('a saved revision cannot be substituted before preparation, during approval or after a hand-off', async t => {
  const { app, act, adopt, agent, other, product, write, save, request, internalOnly } = await workshop(t)
  const draft = await write()
  const second = await save(draft) // Same words, different revision.
  const stale = request(draft)
  assert.equal((await app.action('manager', prepare, stale)).body.code, 'revision_conflict')
  assert.equal((await agent(prepare, stale)).error.code, 'revision_conflict')
  const current = request(second)
  for (const fields of [{ person_id: other.id }, { campaign: 'different' }, { format: 'reply' }]) {
    assert.equal((await app.action('manager', prepare, { ...current, ...fields })).body.code, 'variant_mismatch')
  }
  for (const fields of [{ text: words }, { generate: true }]) {
    assert.equal((await app.action('manager', prepare, { ...current, ...fields })).body.code, 'invalid_arguments')
  }
  await adopt({ ...policy, rules: [...policy.rules,
    { id: 'internal', class: 'standard', do: 'approval', approver: ['role:owner'], wait: 'PT1H' }] })
  const held = await agent(prepare, current)
  const { expected_revision, ...unpinned } = request(second)
  const earlier = await agent(prepare, unpinned)
  const earlierPath = '/agents/api/approvals/' + earlier.result._meta['com.runeditrun/approval'].id
  const pending = (await app.json('owner', earlierPath)).body.approval
  const path = '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
  const { revision, summary_sha256, summary } = (await app.json('owner', path)).body.approval
  assert.ok(JSON.stringify(summary).includes(product.name))
  assert.ok(JSON.stringify(summary).includes(second.id))
  assert.ok(JSON.stringify(summary).includes('Revision 2'))
  const third = await save(second)
  const decision = (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  assert.equal(decision.state, 'refused')
  assert.equal(decision.code, 'revision_conflict')
  // Older callers may omit expected_revision. The displayed ID and revision are still part of approval evidence.
  const refused = (await app.json('owner', earlierPath + '/approve', { revision: pending.revision, summary_sha256: pending.summary_sha256 })).body.approval
  assert.deepEqual([refused.state, refused.code], ['refused', 'approval_evidence_changed'])
  assert.equal((await act(manage, { action: 'queue' })).total, 0)
  await adopt(policy)
  const args = request(third)
  const handoff = (await agent(prepare, args)).result.structuredContent
  assert.deepEqual([handoff.item_revision, handoff.history[0].detail.item_revision, handoff.checked_revision], [3, 3, 3])
  const fourth = await save(third, 'I work at Synthetic Woodworks. The next batch is finished.')
  const fifth = await save(fourth)
  const read = () => act(revise, { action: 'get', item_id: draft.id })
  assert.equal((await read()).handoff.id, handoff.id)
  const get = { action: 'get', handoff_id: handoff.id }
  const withdrawn = await act(manage, get, 'member')
  assert.deepEqual([withdrawn.state, withdrawn.hold.rule, withdrawn.item_revision, withdrawn.current_item_revision], ['held', 'draft_revision', 3, 5])
  assert.deepEqual([withdrawn.draft_text, withdrawn.media, withdrawn.checked_revision, withdrawn.step.may_post], [null, [], null, false])
  assert.equal((await act(manage, { action: 'queue' }, 'member')).items[0].draft_text, null)
  const retry = await agent(prepare, args)
  assert.equal(retry.error.code, 'variant_unavailable')
  assert.equal(retry.result._meta['com.runeditrun/receipt'], undefined)
  const overwrite = { action: 'edit', handoff_id: handoff.id, expected_revision: withdrawn.revision, draft_text: fourth.text }
  assert.equal((await app.action('member', manage, overwrite)).body.code, 'revision_conflict')
  assert.equal((await agent(manage, overwrite)).error.code, 'revision_conflict')
  const reason = 'Review the restored copy first.'
  const skipped = await act(manage, { action: 'skip', handoff_id: handoff.id, expected_revision: withdrawn.revision, reason })
  assert.equal(skipped.history.at(-1).detail.reason, reason)
  const kept = await read()
  assert.deepEqual([kept.id, kept.revision, kept.state, kept.handoff], [draft.id, 5, 'draft', undefined])
  assert.deepEqual(kept.revisions.map(r => r.revision), [1, 2, 3, 4, 5])
  const next = await act(prepare, request(fifth))
  assert.notEqual(next.id, handoff.id)
  assert.deepEqual([next.item_id, next.checked_revision], [draft.id, 5])
  assert.equal((await act(manage, get)).state, 'skipped')
  await internalOnly()
})

test('a person’s hold keeps its reason and release cannot restore a withdrawn hand-off', async t => {
  let now = Date.now()
  const { app, act, agent, request, write, save, target, venue, internalOnly } = await workshop(t, { clock: () => now, restartable: true })
  const first = await write()
  const draft = async (item = first) => (await agent(revise, { action: 'get', item_id: item.id })).result.structuredContent
  const desk = async () => (await agent('stump.desk.read', { action: 'draft', item_id: first.id, idempotency_key: undefined })).result.structuredContent
  assert.equal((await draft()).delivery_reserved, false)
  const job = await act(prepare, request(first))
  assert.equal((await desk()).delivery_reserved, true)
  const sameWords = await draft(await write())
  assert.equal(sameWords.delivery_reserved, false)
  const reason = 'Check the photograph with the workshop.'
  const held = await act(manage, { action: 'hold', handoff_id: job.id, expected_revision: job.revision,
    reason, review_at: new Date(Date.now() + 86400000).toISOString() }, 'member')
  const current = await save(first)
  const read = () => act(manage, { action: 'get', handoff_id: job.id }, 'member')
  assert.equal((await read()).hold.reason, reason)
  const args = { action: 'release', handoff_id: job.id, expected_revision: held.revision, idempotency_key: crypto.randomUUID() }
  const released = (await agent(manage, args)).result.structuredContent
  assert.deepEqual([released.state, released.hold?.rule, released.draft_text, released.step.may_post], ['held', 'draft_revision', null, false])
  assert.equal(released.history.find(row => row.action === 'held').detail.reason, reason)
  assert.equal((await agent(manage, args)).result.structuredContent.revision, released.revision)
  assert.equal((await read()).history.filter(row => row.action === 'released').length, 1)
  // The held job still reserves the item even though its copy is out of date.
  assert.equal((await draft()).delivery_reserved, true)
  const skip = job => act(manage, { action: 'skip', handoff_id: job.id, expected_revision: job.revision, reason })
  await skip(released)
  const available = await desk()
  assert.deepEqual([available.state, available.revision, available.delivery_reserved], ['draft', current.revision, false])

  // Starting from text still produces the unpinned preparation older installations have.
  const fromText = due_at => act(prepare, { action: 'prepare', ...target, text: words, lapse: 'expire', due_at })
  const original = await fromText(job.due_at)
  await act(manage, { action: 'hold', handoff_id: original.id, reason, review_at: new Date(now + 60000).toISOString() }, 'member')
  const saved = await save({ id: original.item_id, revision: 1 }, words + ' The workshop opens on Friday.')
  const inspect = () => act(manage, { action: 'get', handoff_id: original.id }, 'member')
  const waiting = await inspect()
  assert.deepEqual([waiting.state, waiting.item_revision, waiting.current_item_revision, waiting.draft_text, waiting.step.may_post],
    ['held', null, 2, words, false])
  assert.ok(waiting.withdrawal)
  assert.deepEqual([waiting.hold.reason, waiting.hold.review_at, waiting.checked_revision], [reason, new Date(now + 60000).toISOString(), null])
  assert.equal((await draft(saved)).delivery_reserved, true)

  // Another job is still open when Compose changes its words. Neither door
  // may return the old pack, and reading the queue must not pin the new save.
  const open = await fromText(new Date(now + 60000).toISOString())
  const revised = await save({ id: open.item_id, revision: 1 }, words + ' The next batch is painted.')
  const queue = (await agent(manage, { action: 'queue' })).result.structuredContent
  const row = queue.items.find(entry => entry.id === open.id)
  const get = () => act(manage, { action: 'get', handoff_id: open.id }, 'member')
  const withdrawn = await get()
  assert.ok(withdrawn.withdrawal)
  assert.deepEqual([row.withdrawal, row.draft_text, row.link], [withdrawn.withdrawal, null, null])
  assert.deepEqual([withdrawn.item_revision, withdrawn.current_item_revision, withdrawn.checked_revision, withdrawn.step.may_post, withdrawn.draft_text],
    [null, 2, null, false, null])
  assert.equal((await draft(revised)).delivery_reserved, true)
  // If the first read is already past due, no second read should be needed.
  const unread = await fromText(open.due_at)
  await save({ id: unread.item_id, revision: 1 })
  now += 60001
  assert.equal((await act(manage, { action: 'get', handoff_id: unread.id })).state, 'expired')
  const lapsed = await get()
  assert.deepEqual([lapsed.state, lapsed.history.at(-1).detail.trigger, lapsed.history.at(-1).detail.draft], ['expired', 'due', 'unknown_revision_kept'])
  const expired = await inspect()
  const { detail } = expired.history.at(-1)
  assert.deepEqual([expired.state, detail.trigger, detail.draft, detail.item_revision, detail.current_item_revision],
    ['expired', 'review_date', 'unknown_revision_kept', null, 2])
  await app.restart()
  const availableAgain = await draft(revised)
  assert.deepEqual([availableAgain.text, availableAgain.delivery_reserved, availableAgain.revisions], [revised.text, false, revised.revisions])
  const next = await save(availableAgain)
  assert.deepEqual([next.id, next.revision], [open.item_id, 3])
  const kept = await draft(saved)
  assert.deepEqual([kept.state, kept.revision, kept.text, kept.delivery_reserved], ['draft', 2, saved.text, false])
  assert.deepEqual(kept.history, saved.history)
  assert.equal((await inspect()).history.filter(entry => entry.action === 'lapsed').length, 1)
  const restored = await act(revise, { action: 'restore', item_id: saved.id, expected_revision: 2, revision: 1 })
  assert.deepEqual([restored.id, restored.revision, restored.text], [saved.id, 3, words])
  assert.deepEqual(await draft(sameWords), sameWords)

  // A facts-only brief reserves its source without taking the words or linking a draft hand-off.
  await act('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: {
    ai_text: { value: 'banned', source_url: rules, read_at: new Date().toISOString().slice(0, 10) },
  } })
  const beforeBrief = await draft()
  assert.equal(beforeBrief.delivery_reserved, false)
  const brief = await act(prepare, request(current))
  assert.deepEqual([brief.route, brief.item_id], ['handoff_brief', null])
  assert.deepEqual([brief.own_words_required, brief.withdrawal, brief.checked_revision, brief.step.may_post], [true, null, null, true])
  for (const copy of [await draft(), await desk()]) assert.deepEqual(copy, { ...beforeBrief, delivery_reserved: true })
  await skip(brief)
  assert.deepEqual(await draft(), beforeBrief)
  await internalOnly()
})

test('the same standalone draft keeps the original return, comment and copies without extending sign-off', async t => {
  const { app, act, agent, write, save, request, internalOnly } = await workshop(t)
  // A fictional expired import supplies a review path only. No credentials or queue.
  const file = { format: 'buffer-api-v1', updates: {}, profiles: [
    { id: 'toys_example', service: 'twitter', service_username: 'toys_example', timezone: 'UTC' },
  ] }
  const { plan_id } = await act('stump.data.import', { action: 'import_plan', source: 'buffer',
    file: { name: 'review.json', text: JSON.stringify(file) } }, 'owner')
  assert.equal((await act('stump.data.import', { action: 'import_apply', plan_id }, 'owner')).done, true)
  const { items: [channel] } = await act('stump.drafts.preview', { action: 'targets' })
  assert.equal(channel.state, 'expired')
  const owner = (await app.json('owner', '/app/api/me')).body.person
  await act('stump.team.signoff', { action: 'set', account_id: channel.id, steps: [{ person_ids: [owner.id], mode: 'one' }] }, 'owner')
  const original = await write('I work at Synthetic Woodworks. We make toys.', { network: 'x' })
  const reviseHere = (args, who) => act(revise, { item_id: original.id, account_id: channel.id, ...args }, who)
  const submit = revision => reviseHere({ action: 'submit', revision })
  const decide = (review, args) => reviseHere({ revision: review.revision, review_id: review.review_id, step: 1, ...args }, 'owner')
  const reason = 'Name the material used in these toys.'
  const note = 'Use the workshop photo for this member.'
  const round = await submit(1)
  await act(revise, { action: 'save', item_id: original.id, expected_revision: 1, editorial: { revision: 1, comment: note } })
  assert.equal((await decide(round, { action: 'request_changes', comment: reason })).state, 'returned')
  const chosen = await save(original)
  assert.equal((await decide(await submit(2), { action: 'sign_off' })).state, 'approved')
  const get = () => act(revise, { action: 'get', item_id: original.id })
  const before = await get()
  const job = (await agent(prepare, request(chosen))).result.structuredContent
  assert.deepEqual([job.item_id, job.checked_revision], [original.id, 2])
  const after = await get()
  assert.deepEqual([after.history, after.revisions, after.editorial], [before.history, before.revisions, before.editorial])
  assert.equal((await reviseHere({ action: 'review' })).state, 'approved')
  const edit = await act(manage, { action: 'edit', handoff_id: job.id, expected_revision: job.revision, draft_text: words + ' Made by hand.' }, 'member')
  assert.deepEqual([edit.item_id, edit.checked_revision], [original.id, 3])
  assert.equal((await reviseHere({ action: 'review' })).state, 'unsubmitted')
  const pair = await act(revise, { action: 'diff', item_id: original.id, from: 1, to: 2 })
  assert.equal(pair.changes.filter(c => c.op !== 'insert').map(c => c.text).join(''), original.text)
  assert.equal(pair.changes.filter(c => c.op !== 'delete').map(c => c.text).join(''), chosen.text)
  assert.deepEqual(pair.before.change_requests.map(entry => [entry.revision, entry.reason]), [[1, reason]])
  assert.deepEqual(pair.before.comments.map(entry => [entry.revision, entry.text]), [[1, note]])
  assert.deepEqual(pair.after.change_requests, [])
  await internalOnly()
})

test('competing edits advance the saved item and the hand-off together exactly once', async t => {
  const { app, act, write, request, internalOnly } = await workshop(t)
  const draft = await write()
  const handoff = await act(prepare, request(draft))
  const edit = { action: 'edit', handoff_id: handoff.id, expected_revision: handoff.revision }
  const results = await Promise.all(['member', 'manager'].map(who =>
    app.action(who, manage, { ...edit, draft_text: words + ' Edited by the ' + who + '.' })))
  assert.deepEqual(results.map(r => r.body.code ?? 'saved').sort(), ['revision_conflict', 'saved'])
  const updated = await act(manage, { action: 'get', handoff_id: handoff.id }, 'member')
  const saved = await act(revise, { action: 'get', item_id: draft.id })
  assert.equal(updated.draft_text, saved.text)
  assert.deepEqual([updated.revision, updated.item_revision, updated.checked_revision, saved.revision], [2, 2, 2, 2])
  assert.deepEqual(updated.history.map(entry => entry.action), ['prepared', 'edited'])
  assert.deepEqual(saved.revisions.map(entry => entry.revision), [1, 2])
  assert.equal(updated.history[1].person_id, saved.revisions[1].saved_by)
  await internalOnly()
})

test('an edit retry never returns withdrawn copy or attachment metadata', async t => {
  const { act, agent, write, request, internalOnly } = await workshop(t)
  const draft = await write()
  const file = { name: 'drill.png', type: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+l9yQAAAAASUVORK5CYII=' }
  await act('stump.items.media', { action: 'attach', item_id: draft.id, file, alt: 'Workshop drill' })
  const saved = await act(revise, { action: 'get', item_id: draft.id })
  const job = await act(prepare, request(saved))
  const edit = { action: 'edit', handoff_id: job.id, expected_revision: job.revision,
    draft_text: words + ' Painted by hand.', idempotency_key: crypto.randomUUID() }
  const receipt = (await agent(manage, edit)).result.structuredContent
  assert.equal(receipt.checked_revision, 3)
  assert.equal(receipt.media[0].name, file.name)
  assert.equal((await agent(manage, edit)).result.structuredContent.checked_revision, 3)
  await act('stump.items.media', { action: 'remove', media_id: receipt.media[0].id })
  const retry = await agent(manage, edit)
  assert.equal(retry.error?.code, 'variant_unavailable')
  assert.equal(retry.result._meta['com.runeditrun/receipt'], undefined)
  assert.ok(!JSON.stringify(retry.result).includes(file.name))
  const current = await act(manage, { action: 'get', handoff_id: job.id }, 'member')
  assert.deepEqual([current.checked_revision, current.draft_text, current.media], [null, null, []])
  assert.equal((await act(revise, { action: 'get', item_id: draft.id })).revision, 4)
  await internalOnly()
})

test('the agent needs its current scopes, live sponsor, running installation and unpaused door', async t => {
  const { app, token, adopt, sync, settings } = await paired(t)
  await adopt(policy)
  const owner = await app.owner()
  const act = async (tool, args) => {
    const { status, body } = await app.action('owner', tool, args)
    assert.equal(status, 200, body.code)
    return body.result
  }
  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Synthetic Woodworks' })
  const venue = await act('stump.venues.manage', { action: 'create', status: 'ready', kind: 'forum', name: 'Builders Club', url: 'https://woodworkers.synthetic.example/' })
  const sourced = value => ({ value, source_url: rules, read_at: new Date().toISOString().slice(0, 10) })
  await act('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: sourced('members_only'), ai_text: sourced('allowed') } })
  const target = { venue_id: venue.id, person_id: owner.id, product_id: product.id }
  await act('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle: 'owner_builds' })
  const saved = await act('stump.drafts.write', { action: 'create', format: 'post', ...target, text: words })
  const drafts = await token('stump:drafts'), both = await token('stump:drafts stump:handoffs')
  const args = { action: 'prepare', ...target, item_id: saved.id, expected_revision: saved.revision, lapse: 'expire',
    due_at: new Date(Date.now() + 86400000).toISOString(), idempotency_key: crypto.randomUUID() }
  const refused = await app.mcp(drafts, prepare, args)
  assert.deepEqual([refused.status, refused.rpcError.data.code], [403, 'insufficient_scope'])
  const pause = async paused => assert.equal((await app.json('owner', '/agents/api/pause', { paused })).status, 200)
  await pause(true)
  assert.equal((await app.mcp(both, prepare, args)).error.code, 'agents_paused')
  assert.equal((await act(manage, { action: 'queue' })).total, 0)
  await pause(false)
  const made = (await app.mcp(both, prepare, args)).result.structuredContent
  assert.equal(made.item_id, saved.id)
  const get = async grant => (await app.mcp(grant, revise, { action: 'get', item_id: saved.id })).result.structuredContent
  assert.equal((await get(both)).handoff.id, made.id)
  assert.equal((await get(drafts)).handoff, undefined)
  assert.equal((await app.mcp(drafts, manage, { action: 'get', handoff_id: made.id })).status, 403)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await app.mcp(both, prepare, args)).status, 401)
  assert.equal((await app.mcp(both, manage, { action: 'queue' })).status, 401)
  assert.equal(await app.db.prepare('SELECT COUNT(*) AS jobs FROM stump_handoffs').first('jobs'), 1)
})
