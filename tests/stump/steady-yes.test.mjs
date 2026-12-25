// A yes stays good while followers arrive and while other posts fill the queue, and is asked again when that changes the company's answer or its slots.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

const SCHEDULE = 'stump.items.schedule', PLAN = 'stump.calendar.plan'

test('six yeses pressed together all go out while followers arrive; a passed limit or changed slots ask again', async t => {
  const network = testNetwork()
  let followers = 400
  const app = await stump({ edge: async request => {
    const answer = await network.handle(request)
    if (!new URL(request.url).pathname.endsWith('app.bsky.actor.getProfile') || !answer?.ok) return answer
    return Response.json({ ...await answer.json(), followersCount: followers })
  } })
  t.after(() => app.stop())
  await app.owner()
  const person = async (tool, args) => {
    const answer = await app.action('owner', tool, args)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.result
  }
  const { connection_id } = await person('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const { account } = await person('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })
  const policy = rules => app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'public', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P7D' }, ...rules] } }, 'PUT')
  assert.equal((await policy([])).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Writer' })).body
  let written = 0
  const words = ['Exports keep the notes on every booking.', 'Waiting lists now fill a cancelled visit.', 'Tutors can share a term calendar with parents.', 'Studios can close a single room for repairs.',
    'Reminders go out in the visitor\'s own time zone.', 'Front desks can print the day on one page.', 'Rooms can now be booked by the half hour.', 'Two clinics can now share one waiting list.',
    'Pools can split lanes between two clubs.', 'Gyms can cap a class at any size.', 'Libraries can lend a room by the hour.', 'Recurring visits can skip public holidays.', 'A coach can lend out a spare court.']
  const ask = async (tool = SCHEDULE, args = { action: 'publish' }) => {
    const item = await person('stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text: words[written++] })
    const held = await app.mcp(agent.token, tool, { ...args, item_id: item.id, account_id: account.id })
    const approval = held.result?._meta?.['com.runeditrun/approval']
    assert.ok(approval, JSON.stringify(held.error ?? held.result))
    return { id: approval.id, item: item.id }
  }
  const read = async ({ id }) => (await app.json('owner', '/agents/api/approvals/' + id)).body.approval
  const yes = async asked => {
    const { revision, summary_sha256, standing } = await read(asked)
    const { body } = await app.json('owner', `/agents/api/approvals/${asked.id}/approve`, { revision, summary_sha256, ...(standing ? { yes: 'once' } : {}) })
    return body.approval?.state === 'executed' ? 'sent' : body.code ?? body.approval?.code
  }

  const six = []
  for (let index = 0; index < 6; index++) six.push(await ask())
  const answers = []
  for (const asked of six) { followers += 1; answers.push(await yes(asked)) }
  assert.deepEqual(answers, Array(6).fill('sent'))
  // The network's own count is kept to the follower, and the account shows it.
  assert.equal((await person('stump.accounts.connect', { action: 'list' })).items[0].followers, 406)

  // One follower past the company's own limit asks again, however small the step.
  assert.equal((await policy([{ id: 'small', class: 'external', max: 465, counterparty: 'public', do: 'approval', approver: ['role:owner'], wait: 'P7D' }])).status, 200)
  const limited = await ask(), last = await ask()
  followers = 466
  assert.equal(await yes(last), 'sent')
  assert.equal(await yes(limited), 'approval_evidence_changed')

  // A yes to the queue holds while the slots fill, and ends when the slots change.
  const slots = times => person(PLAN, { action: 'set_slots', account_id: account.id, time_zone: 'UTC', slots: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], times }] })
  await slots(['09:00', '15:00'])
  const queued = await ask(PLAN, { action: 'queue' }), after = await ask(PLAN, { action: 'queue' }), moved = await ask(PLAN, { action: 'queue' })
  assert.match(JSON.stringify((await read(queued)).summary), /09:00, 15:00 \(UTC\)/)
  assert.equal(await yes(queued), 'sent')
  assert.equal(await yes(after), 'sent')
  const [first, second] = await Promise.all([queued, after].map(({ item }) => person('stump.drafts.revise', { action: 'get', item_id: item })))
  assert.deepEqual([first.state, second.state], ['scheduled', 'scheduled'])
  assert.notEqual(first.scheduled_at, second.scheduled_at)
  await slots(['09:00', '16:00'])
  assert.equal(await yes(moved), 'approval_evidence_changed')

  // A request to take a post down says that the yes deletes it at the network, and it does.
  const entry = (await person('stump.ledger.search', { action: 'search', state: 'posted' })).items[0]
  const down = (await app.mcp(agent.token, 'stump.ledger.correct', { action: 'mark_removed', entry_id: entry.id, reason: 'No longer true' })).result._meta['com.runeditrun/approval']
  assert.match((await read(down)).summary.target.name, /^Delete a post on bluesky/)
  assert.equal(await yes(down), 'sent')
  assert.equal((await person('stump.ledger.search', { action: 'get', entry_id: entry.id })).removal.network_delete.outcome, 'deleted')
})
