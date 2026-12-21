import assert from 'node:assert/strict'
import { paired } from './paired.mjs'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'

export const forum = 'https://studio.synthetic.example/classes/'
export const question = forum + 'how-do-you-schedule-cleanup-between-classes'
export const answer = 'Leave a cleanup gap after each class. Ask the outgoing instructor to reset the room before the next group enters.'
export const rule = value => ({ value, source_url: forum + 'rules', read_at: new Date().toISOString().slice(0, 10) })
export const ok = response => {
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body.result
}

export async function studio(t, checkout) {
  const { app, token, context, adopt, sync, settings } = await paired(t, null, null, checkout)
  await adopt(autonomousPolicy())
  const bearer = await token('stump:drafts stump:handoffs')
  const agent = (tool, args) => app.mcp(bearer, 'stump.' + tool, args)
  const reviewer = await token('stump:drafts', { act: { sub: 'editor-agent', name: 'Studio reviewer', specialist: context.surface.specialist }, consent: 'editor-consent' })
  const editorial = args => app.mcp(reviewer, 'stump.drafts.check', args)
  const act = async (tool, args) => ok(await app.action('owner', 'stump.' + tool, args))
  const owner = await app.owner()
  const product = await act('brand.manage', { action: 'product_create', name: 'Synthetic Planner', tone: 'plain' })
  const venue = await act('venues.manage', { action: 'create', status: 'ready', kind: 'forum', name: 'Studio classes', url: forum })
  const target = { venue_id: venue.id, person_id: owner.id, product_id: product.id }
  const set = rules => act('venues.rules', { action: 'set', venue_id: venue.id, rules })
  await set({ posting: rule('members_only'), ai_text: rule('allowed'), self_promotion: { ...rule('thread'), thread_url: forum + 'promotion' }, links: rule('banned') })
  const member = (handle, karma = 25) => act('venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle, karma, joined_on: '2024-01-01' })
  await member('teacher')
  const write = (text, url = question) => act('drafts.write', { action: 'create', format: 'reply', ...target, reply_to: { url }, text })
  const run = item_id => act('drafts.check', { action: 'run', item_id })
  const inspect = async item_id => (await act('drafts.check', { action: 'answer_review', item_id })).review
  const decide = (review, decision = 'noncommercial', reason = 'Gives the instructor a cleanup routine without pitching an offer.') =>
    ({ action: 'decide_answer', item_id: review.context.item_id, revision: review.context.revision, fingerprint: review.fingerprint, decision, reason })
  const review = async item => act('drafts.check', decide(await inspect(item.id)))
  const delivery = (item, decision) => ({ ...target, action: 'prepare', item_id: item.id, answer_review_id: decision.answer_review_id,
    due_at: new Date(Date.now() + 86400000).toISOString(), lapse: 'expire' })
  return { app, token, context, act, agent, editorial, adopt, sync, settings, owner, bearer, venue, target, write, run, inspect, decide, review, delivery, member, set }
}
