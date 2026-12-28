// A local installation with no connected accounts. Only sign-in invitations reach the mail sink.
import assert from 'node:assert/strict'
import { stump } from './instance.mjs'

export const policy = {
  schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
  rules: [
    { id: 'everyday', class: '*', do: 'autonomous' },
    { id: 'ask', class: 'money', do: 'approval', approver: ['role:owner'], wait: 'PT1H' },
    { id: 'human', class: 'gated', do: 'blocked' },
  ],
}
export const prepare = 'stump.handoffs.prepare', manage = 'stump.handoffs.manage', revise = 'stump.drafts.revise'
export const words = 'I work at Synthetic Woodworks. We make wooden toys.'
export const rules = 'https://woodworkers.synthetic.example/rules'

export async function workshop(t, { withReviewer = false, memberRole = 'poster', ...options } = {}) {
  const requests = []
  const app = await stump({ ...options, edge(request) { requests.push(new URL(request.url).hostname); return null } })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args, who = 'manager') => {
    const response = await app.action(who, tool, args)
    assert.equal(response.status, 200, tool + ' ' + args.action + ' ' + response.body?.code)
    return response.body.result
  }
  async function invite(label, role, display_name) {
    const email = app.email(label)
    const person = await act('stump.team.manage', { action: 'invite', email, display_name, role, connection: 'employee' }, 'owner')
    assert.equal(await app.signIn(label, email), 303)
    return person
  }
  const manager = await invite('manager', 'editor', 'Morgan Manager')
  const reviewer = withReviewer ? await invite('reviewer', 'editor', 'Rowan Reader') : null
  const member = await invite('member', memberRole, 'Jules Member')
  const other = await invite('other', 'poster', 'Alex Member')
  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Synthetic Woodworks' })
  const venue = await act('stump.venues.manage', { action: 'create', status: 'ready', kind: 'forum', name: 'Woodworkers Club', url: 'https://woodworkers.synthetic.example/' })
  const sourced = value => ({ value, source_url: rules, read_at: new Date().toISOString().slice(0, 10) })
  await act('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: sourced('members_only'), ai_text: sourced('allowed') } })
  const target = { person_id: member.id, venue_id: venue.id, product_id: product.id }
  await act('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: member.id, handle: 'jules_builds', joined_on: '2025-01-01' })
  const write = (text = words, changes = {}) => act('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', ...target, text, ...changes })
  const save = (draft, text = words) => act(revise, { action: 'save', item_id: draft.id, expected_revision: draft.revision, text })
  const request = draft => ({ action: 'prepare', ...target, item_id: draft.id, expected_revision: draft.revision, lapse: 'expire',
    due_at: new Date(Date.now() + 3 * 86400000).toISOString(), idempotency_key: crypto.randomUUID() })
  const adopt = async document => assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  await adopt(policy)
  const { token } = (await app.json('manager', '/app/api/agent-credentials', { name: 'Workshop assistant' })).body
  const agent = (tool, args) => app.mcp(token, tool, args)
  requests.length = 0
  async function internalOnly() {
    assert.deepEqual(requests, [])
    assert.equal(await app.db.prepare('SELECT COUNT(*) AS n FROM stump_notices').first('n'), 0)
    assert.equal((await act('stump.ledger.search', { action: 'search' })).total, 0)
    const list = await act(revise, { action: 'list' })
    assert.ok(list.items.every(item => item.state === 'draft' && !item.scheduled_at && !item.account_id))
  }
  return { app, act, agent, adopt, manager, reviewer, member, other, target, product, venue, write, save, request, internalOnly }
}
