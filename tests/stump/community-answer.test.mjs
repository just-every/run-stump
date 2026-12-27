import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answer, forum, ok, question, rule, studio } from './community-studio.mjs'
import { autonomousPolicy, heldPolicy, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { testDocument } from '../../src/modules/business-settings/testing/index.mjs'

test('an editor reviews an exact community answer outside the promotion thread', async t => {
  const { app, act, agent, bearer, run, inspect, decide, delivery, target } = await studio(t)
  const draft = (await agent('drafts.write', { action: 'create', format: 'reply', ...target, reply_to: { url: question }, text: answer })).result.structuredContent
  const before = await run(draft.id)
  assert.equal(before.passed, false)
  assert.deepEqual(before.claims, [])
  assert.ok(before.flags.some(flag => flag.blocking && flag.rule === 'self_promotion'))
  assert.ok(Object.values(before.mentions).every(values => !values.length))
  assert.equal(before.answer_review.status, 'unreviewed')
  const tools = (await app.mcp(bearer)).result.tools
  const actions = tools.find(tool => tool.name === 'stump.drafts.check').inputSchema.properties.action.enum
  assert.ok(actions.includes('answer_review') && actions.includes('decide_answer'))
  const view = await inspect(draft.id)
  assert.deepEqual([view.context.text, view.context.question, view.context.member.handle], [answer, question, 'teacher'])
  const agentView = (await agent('drafts.check', { action: 'answer_review', item_id: draft.id })).result.structuredContent.review
  assert.deepEqual(agentView, view)
  const request = decide(view)
  const refused = await agent('drafts.check', request)
  assert.equal(refused.error.code, 'self_escalation')
  assert.equal((await run(draft.id)).passed, false)
  const approved = await act('drafts.check', request)
  assert.equal(approved.passed, true)
  const check = (await agent('drafts.check', { action: 'run', item_id: draft.id })).result.structuredContent
  assert.equal(check.passed, true)
  assert.equal(check.answer_review.decision.reason, request.reason)
  assert.equal(check.answer_review.decision.id, approved.answer_review_id)
  assert.equal((await act('drafts.revise', { action: 'mark_ready', item_id: draft.id })).state, 'ready')
  const args = delivery(draft, approved)
  const prepare = changes => app.action('owner', 'stump.handoffs.prepare', { ...args, ...changes })
  for (const change of [{ account_id: 'other' }, { thread_url: forum + 'other' }, { answer_review_id: 'other' }, { recommends: true }]) {
    assert.equal((await prepare(change)).body.code, 'variant_mismatch')
  }
  const result = await agent('handoffs.prepare', args)
  assert.equal(result.error, null)
  const handed = result.result.structuredContent
  assert.deepEqual([handed.state, handed.route, handed.checked_revision, handed.draft_text, handed.step.target, handed.step.may_post],
    ['open', 'handoff_draft', 1, answer, question, true])
  assert.deepEqual([handed.facts, handed.link], [[], null])
  const audit = (await app.json('owner', '/agents/api/audit')).body.rows
  assert.deepEqual(audit.find(row => row.id === result.result._meta['com.runeditrun/decision'].id).classes, [{ class: 'standard', facts: { measure: 1 } }])
  assert.equal(handed.delivery.step, 'Post the checked reply by hand')
  assert.equal(handed.delivery.source_url, rule().source_url)
  const get = () => act('handoffs.manage', { action: 'get', handoff_id: handed.id })
  assert.equal((await get()).checked_revision, 1)
  await act('drafts.check', decide(await inspect(draft.id), 'withdrawn', 'The member asked for another review.'))
  assert.equal((await app.action('owner', 'stump.drafts.check', request)).body.code, 'revision_conflict')
  const closed = await get()
  assert.deepEqual([closed.state, closed.checked_revision, closed.step.may_post], ['held', null, false])
  assert.equal((await run(draft.id)).answer_review.status, 'withdrawn')
  await act('drafts.check', decide(await inspect(draft.id)))
  assert.equal((await get()).state, 'held')
})

test('promotion, existing holds and changed context fail closed', async t => {
  const { app, act, run, inspect, decide, review, write, delivery, member, set, venue } = await studio(t)
  const check = args => app.action('owner', 'stump.drafts.check', args)
  const prepare = args => app.action('owner', 'stump.handoffs.prepare', args)
  const ad = await write('Ask me for a demo after class.')
  const kept = await act('drafts.check', decide(await inspect(ad.id), 'promotion', 'Asks for a sales conversation.'))
  assert.equal(kept.passed, false)
  assert.equal((await run(ad.id)).answer_review.status, 'promotion')
  assert.equal((await prepare(delivery(ad, kept))).body.code, 'variant_mismatch')
  const inside = await write(ad.text, forum + 'promotion')
  assert.equal(inside.state, 'draft')
  const elsewhere = await write(answer, 'https://studio.synthetic.example/other/question')
  assert.equal((await check(decide(await inspect(elsewhere.id)))).body.code, 'invalid_state')
  const linked = await write(answer + ' https://studio.synthetic.example/reference')
  const linkCheck = await review(linked)
  assert.ok(linkCheck.flags.some(f => f.blocking && f.rule === 'links'))
  assert.equal((await run(linked.id)).passed, false)

  const draft = await write(answer)
  const stale = decide(await inspect(draft.id))
  const reviewed = await review(draft)
  const original = delivery(draft, reviewed)
  await act('drafts.revise', { action: 'save', item_id: draft.id, text: 'Ask me for a demo.' })
  assert.equal((await check(stale)).body.code, 'revision_conflict')
  assert.equal((await run(draft.id)).passed, false)
  assert.equal((await prepare(original)).body.code, 'variant_mismatch')
  await act('drafts.revise', { action: 'save', item_id: draft.id, text: answer })
  assert.equal((await run(draft.id)).answer_review.status, 'stale')
  assert.equal((await prepare(original)).body.code, 'variant_mismatch')
  const next = delivery(draft, await review(draft))
  await set({ gates: rule({ karma: 20 }) })
  assert.equal((await prepare(next)).body.code, 'variant_mismatch')
  const eligible = delivery(draft, await review(draft))
  await member('teacher', 10)
  assert.equal((await run(draft.id)).passed, false)
  assert.equal((await prepare(eligible)).body.code, 'variant_mismatch')
  await member('substitute')
  assert.equal((await prepare(eligible)).body.code, 'variant_mismatch')
  await member('teacher')
  assert.equal((await prepare(eligible)).body.code, 'variant_mismatch')
  const live = delivery(draft, await review(draft))
  const held = ok(await prepare(live))
  const manage = (action, extra) => act('handoffs.manage', { action, handoff_id: held.id, ...extra })
  await manage('hold', { reason: 'Wait for instructor', review_at: live.due_at })
  await set({ ai_text: rule('banned') })
  assert.equal((await manage('get')).hold.kind, 'person')
  assert.equal((await run(draft.id)).passed, false)
  assert.equal((await check(decide(await inspect(draft.id)))).body.code, 'invalid_state')
  await manage('release')
  const denied = await manage('get')
  assert.deepEqual([denied.state, denied.hold.rule, denied.checked_revision], ['held', 'ai_text', null])
  await set({ ai_text: rule('allowed') })
  assert.equal((await manage('get')).state, 'held')
  const fresh = await write(answer)
  await act('venues.fit', { action: 'set_limit', venue_id: venue.id, limit: { posts: 1, per: 'week' } })
  const first = delivery(fresh, await review(fresh))
  assert.equal(ok(await prepare(first)).state, 'open')
  const second = await write('Leave the last part of class for cleanup.')
  const full = ok(await prepare(delivery(second, await review(second))))
  assert.deepEqual([full.state, full.hold.rule, full.checked_revision], ['held', 'shared_limit', null])
})

// A company can require a yes for internal work too. heldPolicy only asks for review of standard work.
const approvePreparation = () => ({ ...heldPolicy(), rules: [
  { id: 'prepare', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' },
  { id: 'reserved', class: 'gated', do: 'blocked' },
  { id: 'all', class: '*', do: 'autonomous' },
] })

test('review leaves hand-off approval in force and Business Stop closes pending work without replay', async t => {
  const { app, act, agent, adopt, sync, settings, write, review, delivery, inspect, decide } = await studio(t)
  const draft = await write(answer)
  const args = delivery(draft, await review(draft))
  await adopt(approvePreparation(), { revision: 2 })
  async function pending(args) {
    const response = await agent('handoffs.prepare', args)
    const { id } = response.result._meta['com.runeditrun/approval']
    const path = '/agents/api/approvals/' + id
    const { state, revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    assert.equal(state, 'pending')
    return async () => (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  }
  const queue = async () => (await act('handoffs.manage', { action: 'queue' })).items
  const approve = await pending(args)
  assert.equal((await queue()).length, 0)
  await act('drafts.check', decide(await inspect(draft.id), 'withdrawn', 'Wait for the instructor.'))
  assert.notEqual((await approve()).state, 'executed')
  assert.equal((await queue()).length, 0)
  const again = delivery(draft, await review(draft))
  const stopped = await pending(again)
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await agent('handoffs.prepare', again)).status, 401)
  assert.equal((await stopped()).state, 'refused')
  assert.equal((await queue()).length, 0)
})

test('the reviewer needs live editor authority and a person cannot reuse an old decision', async t => {
  const { app, act, write, inspect, decide, run, delivery } = await studio(t)
  const email = app.email('editor')
  const editor = await act('team.manage', { action: 'invite', email, display_name: 'Studio Editor', role: 'editor', connection: 'employee' })
  assert.equal(await app.signIn('editor', email), 303)
  const draft = await write(answer)
  const request = decide(await inspect(draft.id))
  const decision = ok(await app.action('editor', 'stump.drafts.check', request))
  const checked = await run(draft.id)
  assert.equal(checked.answer_review.decision.reviewer_id, editor.id)
  const record = await act('drafts.revise', { action: 'get', item_id: draft.id })
  assert.ok(record.history.some(entry => entry.person_id === editor.id && entry.reason.includes(decision.answer_review_id)))
  const local = (await app.json('editor', '/app/api/agent-credentials', { name: 'Studio delegate' })).body
  const delegate = args => app.mcp(local.token, 'stump.drafts.check', args)
  const second = await write('Put a checklist beside the door.')
  const delegated = await delegate(decide(await inspect(second.id)))
  assert.equal(delegated.result.structuredContent.passed, true)
  assert.equal((await inspect(second.id)).decision.agent_id, local.client_id)
  await act('team.manage', { action: 'set_role', person_id: editor.id, role: 'contributor' })
  assert.equal((await run(second.id)).answer_review.status, 'stale')
  assert.equal((await delegate(decide(await inspect(second.id)))).error.code, 'forbidden')
  assert.equal((await run(draft.id)).passed, false)
  assert.equal((await app.action('editor', 'stump.drafts.check', decide(await inspect(draft.id)))).body.code, 'forbidden')
  await act('team.manage', { action: 'set_role', person_id: editor.id, role: 'editor' })
  assert.equal((await run(draft.id)).answer_review.status, 'stale')
  assert.equal((await app.action('owner', 'stump.handoffs.prepare', delivery(draft, decision))).body.code, 'variant_mismatch')
})

test('approval executes one reviewed reply and later checks follow the current hand-off', async t => {
  const { app, act, agent, adopt, write, review, delivery, set } = await studio(t)
  const draft = await write(answer)
  const args = { ...delivery(draft, await review(draft)), idempotency_key: crypto.randomUUID() }
  await adopt(approvePreparation(), { revision: 2 })
  const pending = await agent('handoffs.prepare', args)
  const path = '/agents/api/approvals/' + pending.result._meta['com.runeditrun/approval'].id
  const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  const approved = (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  assert.equal(approved.state, 'executed', approved.code)
  const retry = await agent('handoffs.prepare', args)
  assert.equal(retry.error?.code, undefined)
  assert.equal(retry.result._meta['com.runeditrun/receipt'].approval_id, approved.id)
  const duplicate = await agent('handoffs.prepare', { ...args, idempotency_key: crypto.randomUUID() })
  assert.equal(duplicate.error.code, 'delivery_reserved')
  const queue = await act('handoffs.manage', { action: 'queue' })
  assert.equal(queue.total, 1)
  assert.equal(queue.items[0].state, 'open')
  await set({ links: rule('allowed') })
  const changed = await act('handoffs.manage', { action: 'get', handoff_id: queue.items[0].id })
  assert.deepEqual([changed.state, changed.checked_revision, changed.step.may_post], ['held', null, false])
  const stale = await agent('handoffs.prepare', args)
  assert.equal(stale.result._meta['com.runeditrun/receipt'], undefined)
  assert.equal(stale.error.code, 'variant_unavailable')
})

test('an independent agent classifies and withdraws the exact member reply without posting', async t => {
  const { app, agent, editorial, target, decide, delivery, owner } = await studio(t)
  const draft = (await agent('drafts.write', { action: 'create', format: 'reply', ...target, reply_to: { url: question }, text: answer })).result.structuredContent
  const inspect = async () => (await editorial({ action: 'answer_review', item_id: draft.id, idempotency_key: 'inspect-cleanup' })).result.structuredContent.review
  const initial = await inspect()
  assert.deepEqual([initial.status, initial.context.text, initial.context.question], ['unreviewed', answer, question])
  const request = { ...decide(initial), idempotency_key: 'review-cleanup' }
  assert.equal((await editorial({ ...request, reason: '  ', idempotency_key: 'blank' })).error.code, 'invalid_arguments')
  const approved = await editorial(request)
  assert.equal(approved.error?.code, undefined)
  const result = approved.result.structuredContent
  assert.equal(result.passed, true)
  assert.equal((await editorial(request)).result.structuredContent.answer_review_id, result.answer_review_id)
  const checked = (await agent('drafts.check', { action: 'run', item_id: draft.id })).result.structuredContent
  const { decision } = checked.answer_review
  assert.deepEqual([checked.passed, decision.reviewer_id, decision.agent_id, decision.agent_name, decision.reason],
    [true, owner.id, 'editor-agent', 'Studio reviewer', request.reason])
  const audit = (await app.json('owner', '/agents/api/audit')).body.rows
  const row = audit.find(row => row.id === approved.result._meta['com.runeditrun/decision'].id)
  assert.deepEqual(row.resource, { kind: 'item', id: draft.id })
  assert.equal(row.decision, 'autonomous')
  const args = delivery(draft, result)
  assert.equal((await agent('handoffs.prepare', { ...args, thread_url: forum + 'other' })).error.code, 'variant_mismatch')
  const handoff = (await agent('handoffs.prepare', args)).result.structuredContent
  assert.deepEqual([handoff.route, handoff.state, handoff.step.target, handoff.draft_text], ['handoff_draft', 'open', question, answer])
  const withdrawal = decide(await inspect(), 'withdrawn', 'The instructor needs to confirm the room assignment.')
  assert.equal((await editorial(withdrawal)).result.structuredContent.passed, false)
  assert.equal((await editorial({ ...request, idempotency_key: 'stale' })).error.code, 'revision_conflict')
  const replay = await editorial(request)
  assert.deepEqual(replay.result.structuredContent, result)
  assert.deepEqual(replay.result._meta['com.runeditrun/receipt'], approved.result._meta['com.runeditrun/receipt'])
  const withdrawn = await inspect()
  assert.equal(withdrawn.status, 'withdrawn')
  assert.deepEqual(withdrawn.history.map(entry => [entry.agent_id, entry.reason]),
    [['editor-agent', withdrawal.reason], ['editor-agent', request.reason]])
  const held = (await agent('handoffs.manage', { action: 'get', handoff_id: handoff.id })).result.structuredContent
  assert.deepEqual([held.state, held.checked_revision, held.step.may_post], ['held', null, false])
  const record = (await agent('drafts.revise', { action: 'get', item_id: draft.id })).result.structuredContent
  const history = record.history.filter(entry => entry.agent_id === 'editor-agent')
  assert.equal(history.length, 2)
  for (const { reason } of [request, withdrawal]) assert.ok(history.some(entry => entry.person_id === owner.id && entry.reason.includes(reason)))
})

test('delegated decisions follow the revision author, current rules, policy, consent and Stop', async t => {
  const { app, act, agent, editorial, write, decide, inspect, run, set, adopt, delivery, sync, settings } = await studio(t)
  const draft = await write(answer), other = await write('Ask me for a demo after class.')
  const request = decide(await inspect(draft.id))
  assert.equal((await editorial({ ...request, item_id: other.id })).error.code, 'revision_conflict')
  const promotion = decide(await inspect(other.id), 'promotion', 'Invites the teacher to a product demo.')
  const blocked = autonomousPolicy()
  blocked.rules[0].do = 'blocked'
  await adopt(blocked, { revision: 2 })
  assert.equal((await editorial(promotion)).error.code, 'policy_blocked')
  assert.equal((await inspect(other.id)).status, 'unreviewed')
  await adopt(heldPolicy(), { revision: 3 })
  const kept = await editorial(promotion)
  assert.ok(kept.result._meta['com.runeditrun/review'])
  assert.equal(kept.result.structuredContent.passed, false)
  assert.equal((await inspect(other.id)).status, 'promotion')
  await adopt(autonomousPolicy(), { revision: 4 })
  await agent('drafts.revise', { action: 'save', item_id: draft.id, text: answer + ' That saves five minutes.' })
  assert.equal((await editorial(request)).error.code, 'revision_conflict')
  const fresh = decide(await inspect(draft.id))
  assert.equal((await agent('drafts.check', fresh)).error.code, 'self_escalation')
  await set({ ai_text: rule('banned') })
  assert.equal((await editorial(fresh)).error.code, 'revision_conflict')
  assert.equal((await editorial(decide(await inspect(draft.id)))).error.code, 'invalid_state')
  await set({ ai_text: rule('allowed_with_disclosure') })
  await act('drafts.revise', { action: 'save', item_id: draft.id, text: answer + ' That saves five minutes.' })
  const restored = decide(await inspect(draft.id))
  assert.equal((await agent('drafts.check', restored)).error.code, 'self_escalation')
  const disclosed = (await editorial(restored)).result.structuredContent
  assert.ok(disclosed.flags.some(flag => flag.code === 'ai_disclosure_missing' && flag.blocking))
  await set({ ai_text: rule('allowed') })
  const flagged = (await editorial(decide(await inspect(draft.id)))).result.structuredContent
  assert.equal(flagged.passed, false)
  assert.ok(flagged.flags.some(flag => flag.code === 'claim_unmatched' && flag.blocking))
  await act('drafts.revise', { action: 'save', item_id: draft.id, text: answer })
  const current = decide(await inspect(draft.id))
  const approved = (await editorial(current)).result.structuredContent
  assert.equal(approved.passed, true)
  await adopt(autonomousPolicy(), { revision: 5, revoked: { agents: [], consents: ['editor-consent'] } })
  assert.equal((await run(draft.id)).answer_review.status, 'stale')
  assert.equal((await app.action('owner', 'stump.handoffs.prepare', delivery(draft, approved))).body.code, 'variant_mismatch')
  const ask = { ...autonomousPolicy(), rules: [{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }
  await adopt(ask, { revision: 6, revoked: { agents: [], consents: ['editor-consent'] } })
  const escalation = await agent('drafts.check', decide(await inspect(draft.id)))
  const approval = '/agents/api/approvals/' + escalation.result._meta['com.runeditrun/approval'].id
  const waiting = (await app.json('owner', approval)).body.approval
  assert.equal(waiting.state, 'pending')
  assert.equal((await run(draft.id)).passed, false)
  const accepted = await app.json('owner', approval + '/approve', { revision: waiting.revision, summary_sha256: waiting.summary_sha256 })
  assert.equal(accepted.body.approval.state, 'executed', accepted.body.approval.code)
  assert.equal((await inspect(draft.id)).decision.agent_id, 'planning-agent')
  const pending = await agent('drafts.check', decide(await inspect(other.id), 'promotion', 'Demo invitation.'))
  const path = '/agents/api/approvals/' + pending.result._meta['com.runeditrun/approval'].id
  const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  assert.equal((await sync(testDocument({ owner_id: settings.owner_id, rev: 2, detached: true }))).status, 200)
  await app.restart()
  assert.equal((await agent('drafts.check', promotion)).status, 401)
  assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state, 'refused')
  const record = await act('drafts.revise', { action: 'get', item_id: other.id })
  assert.equal(record.history.filter(entry => entry.reason.includes('Promotion review')).length, 1)
})

test('review history and withdrawal require a matching pair and live original authority', async t => {
  const { app, context, token, editorial, write, inspect, decide, adopt, delivery } = await studio(t)
  const item = await write(answer)
  const approved = (await editorial(decide(await inspect(item.id)))).result.structuredContent
  const current = await inspect(item.id)
  assert.equal(current.status, 'noncommercial')
  const read = { action: 'answer_review', item_id: item.id, idempotency_key: 'review-history' }
  const withdraw = decide(current, 'withdrawn', 'Room availability needs confirmation.')
  const iat = Math.floor(Date.now() / 1000), exp = iat + 300
  const call = async (jti, args, state) => app.mcp(await token('stump:drafts', { jti, iat, exp }), 'stump.drafts.check', args, state)
  const withheld = response => {
    assert.ok(response.error || response.rpcError)
    assert.equal(response.result?.structuredContent, undefined)
    assert.equal(response.result?._meta?.['com.runeditrun/receipt'], undefined)
    assert.doesNotMatch(JSON.stringify(response), /cleanup routine|outgoing instructor|resource_link/)
  }
  // Change the retained pair after the populated read, just before return.
  const settings = await app.db.prepare('SELECT document FROM bs_settings').first('document')
  await app.db.prepare(`CREATE TRIGGER mismatch_after_review AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='done' AND json_extract(NEW.row,'$.tool')='stump.drafts.check'
    BEGIN UPDATE bs_settings SET document=json_set(document,'$.business','elsewhere'); END`).run()
  withheld(await call('interrupted', read))
  await app.db.prepare('DROP TRIGGER mismatch_after_review').run()
  assert.equal((await inspect(item.id)).status, 'stale')
  assert.equal((await app.action('owner', 'stump.handoffs.prepare', delivery(item, approved))).body.code, 'variant_mismatch')
  assert.equal((await editorial(withdraw)).status, 401)
  await app.db.prepare('UPDATE bs_settings SET document=?').bind(settings).run()
  assert.deepEqual(await inspect(item.id), current)

  await adopt({ ...autonomousPolicy(), rules: [heldPolicy().rules[0]] }, { revision: 2 })
  const retire = async token_id => {
    const { privateKey, kid, installationId } = context.signer
    const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
      iss: app.origin, aud: app.origin, installation_id: installationId, business: context.business,
      token_id, token_exp: exp, iat, exp,
    })
    assert.equal((await app.json('business', '/api/rer/agent-access/revoke', { revocation })).status, 200)
  }
  const hold = async (id, args) => {
    const { result } = await call(id, args)
    const path = '/agents/api/approvals/' + result._meta['com.runeditrun/approval'].id
    const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return {
      approve: async () => (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state,
      poll: jti => call(jti, args, result.requestState),
    }
  }
  const history = await hold('original', read)
  assert.equal(await history.approve(), 'executed')
  const first = await history.poll('poller')
  assert.equal(first.error?.code ?? first.rpcError?.data.code, undefined)
  assert.ok(first.result._meta['com.runeditrun/receipt']?.id)
  assert.deepEqual(first.result.structuredContent.review, current)
  await retire('poller')
  withheld(await history.poll('poller'))
  const fresh = await history.poll('fresh')
  assert.deepEqual(fresh.result.structuredContent.review, current)
  assert.deepEqual(fresh.result._meta['com.runeditrun/receipt'], first.result._meta['com.runeditrun/receipt'])
  await retire('original')
  withheld(await history.poll('fresh'))
  const pending = await hold('withdrawing', withdraw)
  await retire('withdrawing')
  assert.equal(await pending.approve(), 'refused')
  assert.deepEqual(await inspect(item.id), current)
})
