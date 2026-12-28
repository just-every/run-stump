import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workshop, manage, policy, prepare, revise, rules, words } from './saved-handoff.mjs'

const pin = draft => ({ item_id: draft.id, revision: draft.revision, expected_revision: draft.revision })
const hold = draft => ({ action: 'request_tone_review', ...pin(draft) })
const decision = (draft, decision = 'approved', comment = 'The invitation sounds welcoming.') =>
  ({ action: 'decide_tone', ...pin(draft), review_id: draft.tone_reviews.at(-1).id, decision, comment })
const release = draft => ({ action: 'release_tone', ...pin(draft), review_id: draft.tone_reviews.at(-1).id })

test('two editors review one saved revision and release it after restart before the ordinary agent can prepare it', async t => {
  const { app, act, agent, manager, reviewer, target, request, save, internalOnly } = await workshop(t, { withReviewer: true, restartable: true })
  const tools = (await agent()).result.tools
  assert.equal(tools.find(t => t.name === 'stump.drafts.write').inputSchema.properties.hold_for_tone.type, 'boolean')
  const actions = tools.find(t => t.name === revise).inputSchema.properties.action.enum
  assert.ok(actions.includes('request_tone_review') && !actions.includes('decide_tone') && !actions.includes('release_tone'))
  const original = 'I work at Synthetic Woodworks. Come buy all our toys!'
  const draft = (await agent('stump.drafts.write', { action: 'create', ...target, format: 'post', network: 'bluesky',
    text: original, hold_for_tone: true })).result.structuredContent
  const read = () => act(revise, { action: 'get', item_id: draft.id }, 'reviewer')
  const queue = () => act(manage, { action: 'queue' }, 'member')
  const stopped = async (current, status) => {
    const args = request(current)
    const { expected_revision, ...legacy } = args
    const refusals = [(await app.action('manager', prepare, args)).body, (await agent(prepare, args)).error, (await agent(prepare, legacy)).error]
    for (const refusal of refusals) assert.deepEqual([refusal.code, refusal.rule, refusal.tone_status], ['held', 'tone_review', status])
    assert.equal((await queue()).total, 0)
    assert.equal((await read()).handoff, undefined)
  }
  assert.equal(draft.tone_status, 'pending')
  const first = draft.tone_reviews[0]
  assert.deepEqual([first.text, first.revision, first.requested_by, first.saved_by], [original, 1, manager.id, manager.id])
  assert.ok(first.agent_id)
  await stopped(draft, 'pending')
  assert.equal((await app.action('manager', revise, decision(draft))).body.code, 'forbidden')
  assert.equal((await app.action('manager', revise, release(draft))).body.code, 'revision_conflict')
  assert.equal((await agent(revise, { action: 'mark_ready', item_id: draft.id })).error.rule, 'tone_review')
  const schedule = { action: 'schedule', item_id: draft.id, account_id: 'unconnected', at: request(draft).due_at }
  assert.equal((await agent('stump.items.schedule', schedule)).error.rule, 'tone_review')
  assert.equal((await agent(revise, decision(draft))).error.code, 'person_only')
  const comment = 'Please soften the sales pitch.'
  const returned = await act(revise, decision(draft, 'changes_requested', comment), 'reviewer')
  assert.equal(returned.tone_reviews[0].reviewer_id, reviewer.id)
  assert.equal((await app.action('manager', revise, release(returned))).body.code, 'revision_conflict')
  assert.equal((await app.action('reviewer', revise, decision(draft))).body.code, 'revision_conflict')
  await stopped(returned, 'changes_requested')

  const next = await save(returned)
  assert.equal(next.tone_reviews[0].text, original)
  await stopped(next, 'stale')
  const second = (await agent(revise, hold(next))).result.structuredContent
  assert.deepEqual(second.tone_reviews.map(r => [r.revision, r.text, r.comment]), [[1, original, comment], [2, words, null]])
  assert.equal((await app.action('reviewer', revise, { ...decision(second), review_id: first.id })).body.code, 'revision_conflict')
  const approved = await act(revise, decision(second), 'reviewer')
  await stopped(approved, 'approved')
  const noted = await act(revise, { action: 'save', item_id: draft.id, expected_revision: 2,
    editorial: { revision: 2, comment: 'Thanks for checking the tone.' } })
  assert.deepEqual([noted.revision, noted.tone_status], [2, 'approved'])
  await app.restart()
  assert.deepEqual((await read()).tone_reviews, approved.tone_reviews)
  assert.deepEqual((await agent(revise, { action: 'get', item_id: draft.id })).result.structuredContent.tone_reviews, approved.tone_reviews)
  assert.equal((await act(revise, { action: 'list' })).items[0].tone_status, 'approved')
  assert.equal((await agent(revise, release(approved))).error.code, 'person_only')
  await stopped(approved, 'approved')
  const released = await act(revise, release(approved))
  assert.equal(released.tone_status, 'released')
  assert.equal(released.tone_reviews.at(-1).released_by, manager.id)
  assert.equal((await queue()).total, 0)
  await app.restart()
  const args = request(released)
  const job = (await agent(prepare, args)).result.structuredContent
  assert.deepEqual([job.item_id, job.checked_revision, job.draft_text, job.step.may_post], [draft.id, 2, words, true])
  assert.equal((await agent(prepare, args)).result.structuredContent.id, job.id)
  assert.deepEqual((await queue()).items.map(h => h.id), [job.id])
  assert.deepEqual((await read()).tone_reviews, released.tone_reviews)
  await internalOnly()
})

test('a stale form, a restore and an in-queue edit cannot carry clearance to different wording', async t => {
  const { app, act, agent, write, save, request, internalOnly } = await workshop(t, { withReviewer: true })
  const draft = await write(), openForm = request(draft)
  const read = () => act(revise, { action: 'get', item_id: draft.id })
  const pending = await act(revise, hold(draft))
  assert.equal((await app.action('manager', prepare, openForm)).body.rule, 'tone_review')
  assert.equal((await act(manage, { action: 'queue' }, 'member')).total, 0)
  const approved = await act(revise, decision(pending), 'reviewer')
  const edited = await save(approved, words + ' We are opening our workshop on Saturday.')
  assert.equal((await app.action('manager', revise, release(approved))).body.code, 'revision_conflict')
  const restored = await act(revise, { action: 'restore', item_id: draft.id, revision: 1, expected_revision: edited.revision })
  assert.deepEqual([restored.revision, restored.text, restored.tone_status], [3, words, 'stale'])
  assert.equal((await agent(prepare, request(restored))).error.rule, 'tone_review')
  assert.equal((await app.action('manager', revise, { ...release(approved), ...pin(restored) })).body.code, 'revision_conflict')

  const third = (await agent(revise, hold(restored))).result.structuredContent
  assert.equal(third.tone_status, 'pending')
  const results = await Promise.all(['reviewer', 'owner'].map(who => app.action(who, revise, decision(third))))
  assert.deepEqual(results.map(r => r.body.code ?? 'approved').sort(), ['approved', 'revision_conflict'])
  const released = await act(revise, release(third))
  const fourth = await save(released, words + ' You are welcome to visit.')
  assert.equal(fourth.tone_status, 'stale')
  assert.equal((await agent(prepare, request(fourth))).error.rule, 'tone_review')
  const next = await act(revise, hold(fourth))
  await act(revise, decision(next), 'reviewer')
  const job = await act(prepare, request(await act(revise, release(next))))
  const step = (action, current, data = {}) => act(manage, { action, handoff_id: job.id, expected_revision: current.revision, ...data }, 'member')
  const reason = 'Wait for the workshop calendar.'
  const paused = await step('hold', job, { reason, review_at: new Date(Date.now() + 86400000).toISOString() })
  const changed = await step('edit', paused, { draft_text: words + ' We also make puzzles.' })
  assert.deepEqual(changed.hold, paused.hold)
  assert.deepEqual([changed.item_revision, changed.current_item_revision, changed.checked_revision, changed.step.may_post], [4, 5, null, false])
  const withdrawn = await step('release', changed)
  assert.deepEqual([withdrawn.state, withdrawn.hold.rule, withdrawn.step.may_post], ['held', 'draft_revision', false])
  assert.equal(withdrawn.history.find(entry => entry.action === 'held').detail.reason, reason)
  await step('skip', withdrawn, { reason: 'Review the new wording.' })
  const saved = await read()
  assert.deepEqual([saved.revision, saved.tone_status, saved.tone_reviews.at(-1).text], [5, 'stale', fourth.text])
  assert.equal((await agent(prepare, request(saved))).error.rule, 'tone_review')
  const fifth = await act(revise, hold(saved))
  await act(revise, decision(fifth), 'reviewer')
  const fresh = await act(prepare, request(await act(revise, release(fifth))))
  assert.equal(fresh.checked_revision, 5)
  const edit = { action: 'edit', handoff_id: fresh.id, expected_revision: fresh.revision, draft_text: words + ' Visit the workshop.' }
  const changedAgain = (await agent(manage, edit)).result.structuredContent
  assert.deepEqual([changedAgain.state, changedAgain.hold.rule, changedAgain.draft_text], ['held', 'draft_revision', null])
  const current = await act(manage, { action: 'get', handoff_id: fresh.id }, 'member')
  assert.deepEqual([current.item_revision, current.current_item_revision, current.step.may_post], [5, 6, false])
  await internalOnly()
})

test('tone release leaves duplicate, venue and shared limit decisions to preparation', async t => {
  const { act, agent, venue, write, save, request, internalOnly } = await workshop(t, { withReviewer: true })
  const review = async text => {
    const draft = await write(text, { hold_for_tone: true })
    return act(revise, decision(draft), 'reviewer')
  }
  const approved = await review(words)
  const earlier = await write()
  const ready = await act(revise, { action: 'mark_ready', item_id: earlier.id, expected_revision: 1 })
  assert.equal(ready.state, 'ready')
  const released = await act(revise, release(approved))
  const duplicate = (await agent(prepare, request(released))).error
  assert.equal(duplicate.code, 'variant_flagged')
  assert.equal(duplicate.flags.find(f => f.code === 'near_duplicate').matches[0].id, earlier.id)
  await save(ready, 'I work at Synthetic Woodworks. Our workshop has moved to the park.')

  const sourced = value => ({ value, source_url: rules, read_at: new Date().toISOString().slice(0, 10) })
  const setRules = extra => act('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: {
    posting: sourced('members_only'), ai_text: sourced('allowed'), ...extra,
  } })
  const limited = await review('I work at Synthetic Woodworks. Our Saturday sessions are open.')
  await setRules({ self_promotion: { ...sourced('thread'), thread_url: venue.url + 'weekly' } })
  const held = await act(revise, release(limited))
  assert.deepEqual([held.state, held.hold.rule, held.tone_status], ['held', 'self_promotion', 'released'])
  const byRule = await act(prepare, request(held))
  assert.deepEqual([byRule.state, byRule.hold.rule, byRule.step.may_post], ['held', 'self_promotion', false])
  await setRules({ self_promotion: sourced('allowed') })
  await act('stump.venues.fit', { action: 'set_limit', venue_id: venue.id, limit: { posts: 1, per: 'week' } })
  const waiting = await review('I work at Synthetic Woodworks. Come learn to make a spinning top.')
  const ordinary = await write('I work at Synthetic Woodworks. Our shop now has a library.')
  assert.equal(ordinary.tone_status, undefined)
  const place = request(ordinary)
  place.due_at = new Date(Date.now() + 14 * 86400000).toISOString()
  const first = await act(prepare, place)
  assert.equal(first.state, 'open', first.hold?.reason)
  const allowed = await act(revise, release(waiting))
  const full = await act(prepare, { ...request(allowed), due_at: place.due_at })
  assert.deepEqual([full.state, full.hold.rule, full.step.may_post], ['held', 'shared_limit', false])
  await internalOnly()
})

test('a prepare awaiting policy approval cannot cross a new hold or reuse evidence from before release', async t => {
  const { app, act, adopt, agent, write, request, internalOnly } = await workshop(t, { withReviewer: true })
  const draft = await write()
  await adopt({ ...policy, rules: [...policy.rules,
    { id: 'internal', class: 'standard', do: 'approval', approver: ['role:owner'], wait: 'PT1H' }] })
  const plan = request(draft)
  async function ask() {
    const pending = await agent(prepare, { ...plan, idempotency_key: crypto.randomUUID() })
    const path = '/agents/api/approvals/' + pending.result._meta['com.runeditrun/approval'].id
    const { revision, summary_sha256, summary } = (await app.json('owner', path)).body.approval
    return { summary, approve: async () => (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval }
  }
  const before = await ask(), another = await ask()
  const pending = await act(revise, hold(draft))
  const stopped = await before.approve()
  assert.deepEqual([stopped.state, stopped.code], ['refused', 'held'])
  await act(revise, decision(pending), 'reviewer')
  await act(revise, release(pending))
  const stale = await another.approve()
  assert.deepEqual([stale.state, stale.code], ['refused', 'approval_evidence_changed'])
  assert.equal((await act(manage, { action: 'queue' }, 'member')).total, 0)
  const current = await ask()
  assert.notDeepEqual(current.summary, before.summary)
  assert.equal((await current.approve()).state, 'executed')
  assert.deepEqual((await act(manage, { action: 'queue' }, 'member')).items.map(job => job.item_id), [draft.id])
  await internalOnly()
})

test('a competing prepare and tone request can never both claim the same draft', async t => {
  const { app, act, write, request, internalOnly } = await workshop(t, { withReviewer: true })
  const draft = await write()
  const [asked, prepared] = await Promise.all([
    app.action('reviewer', revise, hold(draft)),
    app.action('manager', prepare, request(draft)),
  ])
  const saved = await act(revise, { action: 'get', item_id: draft.id })
  const queue = await act(manage, { action: 'queue' }, 'member')
  assert.equal([asked, prepared].filter(r => r.status === 200).length, 1)
  if (asked.status === 200) {
    assert.ok(['held', 'revision_conflict'].includes(prepared.body.code))
    assert.deepEqual([saved.tone_status, saved.handoff, queue.total], ['pending', undefined, 0])
    // Neither the person who saved the revision nor the one who asked can decide it.
    for (const who of ['manager', 'reviewer']) assert.equal((await app.action(who, revise, decision(saved))).body.code, 'forbidden')
  } else {
    assert.equal(asked.body.code, 'revision_conflict')
    assert.deepEqual([saved.tone_status, saved.handoff.id, queue.total], [undefined, prepared.body.result.id, 1])
  }
  await internalOnly()
})
