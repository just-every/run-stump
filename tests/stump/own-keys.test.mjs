// The owner lets the agent on their own computer in with a key made in the browser: no Business and no mail.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { APP_PASSWORD, testNetwork } from '../../scripts/stump/test-network.mjs'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const SCHEDULE = 'stump.items.schedule', DESK = 'stump.desk.read', DRAFT = 'stump.drafts.write', OUTSIDE = 'stump.outside.list'
const NO_MAIL = { MAIL_PROVIDER: 'none', MAIL_FROM: undefined, MAIL_API_KEY: undefined }
// Everyday work goes ahead; everything else asks the owner.
const careful = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [
  { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P30D' }, { id: 'work', class: 'standard', do: 'autonomous' }], spend: { none: true } }

const setPolicy = async (app, document) => assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
const makeKey = async (app, access, who = 'owner') => (await app.json(who, '/agents/api/keys', { name: `Synthetic ${access}`, access, days: 7 })).body.key
const stopKey = async (app, key) => assert.equal((await app.json('owner', `/agents/api/agents/${encodeURIComponent(key.agent)}/revoke`, {})).status, 200)
const person = app => async (tool, args) => {
  const answer = await app.action('owner', tool, args)
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  return answer.body.result
}
async function connectAccount(app, network) {
  const act = person(app)
  const { connection_id } = await act('stump.accounts.connect', { action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  return (await act('stump.accounts.connect', { action: 'complete', connection_id, app_password: APP_PASSWORD })).account
}
const pending = answer => {
  const approval = answer.result?._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, JSON.stringify(answer.error ?? answer.rpcError ?? answer.result))
  return approval
}
const done = answer => { assert.equal(answer.error, null, JSON.stringify(answer.error ?? answer.rpcError)); assert.equal(answer.status, 200); const { _notice, ...answered } = answer.result.structuredContent; return answered }

test('an owner without a Business or mail makes a key that looks and one that works, answers what waits, and stops one while the other goes on, and sees who outside waits', { timeout: 120_000 }, async t => {
  const network = testNetwork()
  const app = await stump({ bindings: NO_MAIL, edge: request => network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const account = await connectAccount(app, network), act = person(app)
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM || undefined, args: ['--ignore-certificate-errors'] })
  t.after(() => browser.close())
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  await context.addCookies(app.browserCookies('owner'))
  const page = await context.newPage()

  // The way there starts where the owner looks for it, and the page says what is still missing.
  await page.goto(app.origin + '/app/settings/agents')
  await page.getByRole('link', { name: 'Let your own agent in' }).click()
  await expect(page).toHaveURL(app.origin + '/agents/keys')
  await expect(page.locator('[data-own-keys-wait]')).toBeVisible()
  const connections = new Set()
  async function make(name, choice) {
    await page.goto(app.origin + '/agents/keys')
    await page.getByLabel('Name of the agent').fill(name)
    await page.getByRole('radio', { name: choice }).check()
    const created = page.waitForResponse(r => r.url() === app.origin + '/agents/api/keys' && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Make key' }).click()
    await expect(page.getByRole('heading', { name: 'Your key is ready' })).toBeVisible()
    assert.match((await created).headers()['cache-control'], /no-store/)
    const token = await page.locator('#key-token').textContent()
    const claude = await page.locator('#key-claude-code').textContent(), codex = await page.locator('#key-codex').textContent()
    // Keep the one-time answer and both secret fields out of failure output.
    const address = app.origin + '/mcp', connection = /^\[mcp_servers\.(stump-[\w-]+)\]/.exec(codex)?.[1]
    assert.ok(/^rerk_[0-9a-f]{64}$/.test(token))
    assert.ok(connection && !connections.has(connection))
    connections.add(connection)
    assert.ok(codex.includes(`url = "${address}"`) && codex.includes(`Authorization = "Bearer ${token}"`))
    assert.ok(!claude.includes(token) && claude.includes(JSON.stringify(address)))
    assert.ok(claude.split('\n').some(line => line.trim() === `claude mcp add-json --scope user ${connection} -`))
    await page.locator('[data-own-key-done]').click()
    const saved = page.locator('[data-own-key]').filter({ hasText: name })
    await expect(saved.locator('code')).toHaveText(connection)
    assert.ok(!(await page.content()).includes(token))
    return token
  }
  const look = await make('Desk watcher', 'Look only'), work = await make('Desk worker', 'Look and work')

  // Until every kind of action has the owner's answer no key calls; then both do.
  assert.equal((await app.mcp(work, DRAFT, { action: 'create', format: 'post', network: 'bluesky', text: 'Too early.' })).error?.code, 'policy_unset')
  await setPolicy(app, careful)
  const names = async token => (await app.mcp(token)).result.tools
  const looking = await names(look), working = (await names(work)).map(tool => tool.name)
  assert.deepEqual(looking.filter(tool => !tool.annotations.readOnlyHint), [], 'a key that looks is shown nothing that writes')
  assert.deepEqual(looking.map(tool => tool.name).sort(), [DESK, 'stump.mentions.report', OUTSIDE, 'stump.results.read'])
  for (const name of [DESK, OUTSIDE, DRAFT, SCHEDULE, 'stump.inbox.reply']) assert.ok(working.includes(name), name)
  for (const name of ['stump.team.manage', 'stump.data.erase', 'stump.data.import', 'stump.setup.apps', 'stump.accounts.connect', 'stump.stack.connect', 'stump.ledger.correct']) assert.ok(!working.includes(name), name)

  // Every read of the desk answers what its own area answers, and looking changes nothing.
  const item = await act(DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text: 'Exports keep the notes on every booking.' })
  const venue = await act('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Synthetic forum', url: 'https://forum.example.test/' })
  const watch = await act('stump.watches.manage', { action: 'create', name: 'Synthetic watch', terms: { all: ['booking'] }, sources: [{ kind: 'hn' }] })
  const desk = looking.find(tool => tool.name === DESK).inputSchema.properties.action.enum
  const needs = { draft: { item_id: item.id }, venue: { venue_id: venue.id }, venue_rules: { venue_id: venue.id }, findings: { watch_id: watch.id }, calendar: { from: '2026-12-01', to: '2026-12-08' } }
  const read = (token, action, args) => app.mcp(token, DESK, { action, ...args, idempotency_key: undefined })
  for (const action of desk.filter(name => name !== 'ledger_entry')) done(await read(look, action, needs[action]))
  assert.deepEqual(done(await read(look, 'drafts')), await act('stump.drafts.revise', { action: 'list' }))
  assert.equal(done(await read(look, 'draft', needs.draft)).text, item.text)
  assert.equal(done(await read(look, 'accounts')).items[0].handle, account.handle)
  // Without mail nobody is told of trouble: the key that looks reads that, and Today says it to the owner.
  const needs_you = done(await read(look, 'notices'))
  assert.deepEqual([needs_you.items, needs_you.mail.state], [[], 'not_set_up'])
  assert.ok(working.includes('stump.calendar.notices'))
  await page.goto(app.origin + '/app')
  await expect(page.getByRole('note')).toHaveText(/^Nobody is told by mail when a post fails or a yes is waiting/)
  // A Bluesky thread whose send was cut off is on Today, and its post offers to look for it.
  const cut = await act(DRAFT, { action: 'create', format: 'thread', network: 'bluesky', account_id: account.id, parts: ['One room is free.', 'Ask at the desk.'] }), stopped = Date.now() - 40 * 60_000
  await app.db.prepare("UPDATE stump_items SET state='posting',hold=json_object('kind','bluesky_thread'),updated_at=? WHERE id=?").bind(stopped, cut.id).run()
  await app.db.prepare("INSERT INTO stump_item_history(id,item_id,from_state,to_state,reason,at) VALUES('cut-thread',?,'scheduled','posting','scheduled time',?)").bind(cut.id, stopped).run()
  await page.goto(app.origin + '/app')
  await expect(page.locator('section[aria-labelledby="today-needs"]')).toContainText('Not confirmed')
  await page.locator('section[aria-labelledby="today-needs"]').getByRole('link', { name: 'Open the post' }).click()
  await expect(page.getByRole('button', { name: 'Look for it on Bluesky' })).toBeVisible()
  await app.db.prepare("DELETE FROM stump_item_history WHERE item_id=?").bind(cut.id).run()
  await app.db.prepare('DELETE FROM stump_items WHERE id=?').bind(cut.id).run()
  const refused = await app.mcp(look, DRAFT, { action: 'create', format: 'post', network: 'bluesky', text: 'A key that looks cannot save this.' })
  assert.deepEqual([refused.status, (await act('stump.drafts.revise', { action: 'list' })).items.length], [403, 1])

  // The key that works saves at once and asks before anything goes out. The owner reads the words and says yes in the browser.
  const text = 'Waiting lists now fill a cancelled visit.'
  const draft = done(await app.mcp(work, DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text }))
  const call = { action: 'publish', item_id: draft.id, account_id: account.id, idempotency_key: crypto.randomUUID() }
  const asked = pending(await app.mcp(work, SCHEDULE, call))
  assert.equal(network.records.size, 0)
  // The key that looks can tell the owner what waits, in the words of the page that takes the answer. Sensitive ones stay on that page.
  const waits = done(await read(look, 'approvals')).items
  assert.deepEqual(waits.map(row => [row.id, row.tool, row.action, row.item_id, row.url]), [[asked.id, SCHEDULE, 'publish', draft.id, `${app.origin}/agents/approvals/${asked.id}`]])
  await page.goto(waits[0].url)
  await expect(page.locator('h1')).toContainText(waits[0].title)
  assert.equal(waits[0].shows[0], text)
  for (const line of waits[0].shows) await expect(page.locator('[data-approval-summary]').first()).toContainText(line)
  const contact = pending(await app.mcp(work, 'stump.press.contacts', { action: 'create', kind: 'journalist', name: 'Jordan Reed', contact_route: { kind: 'email', value: 'synthetic-stump-reporter@example.com' } }))
  const withheld = done(await read(look, 'approvals')).items.find(row => row.id === contact.id)
  assert.equal(withheld.shows, null)
  assert.doesNotMatch(JSON.stringify(withheld), /jordan|reporter/i)
  const { revision, summary_sha256 } = (await app.json('owner', '/agents/api/approvals/' + contact.id)).body.approval
  assert.equal((await app.json('owner', `/agents/api/approvals/${contact.id}/reject`, { revision, summary_sha256 })).status, 200)
  // A post with no account says so, and where a person connects one.
  const loose = done(await app.mcp(work, DRAFT, { action: 'create', format: 'post', network: 'bluesky', text: 'Notes now print in large type.' }))
  const lacking = await app.mcp(work, SCHEDULE, { action: 'publish', item_id: loose.id, idempotency_key: crypto.randomUUID() })
  assert.match(JSON.stringify(lacking), /No account is chosen for this item\.[^]*\/app\/settings\/accounts/)
  await page.goto(waits[0].url)
  await expect(page.locator('[data-approval-words]')).toHaveText(text)
  await page.locator('#approve-form [data-approval-action]').last().click()
  await expect.poll(() => [...network.records.values()].map(row => row.value.text)).toEqual([text])
  await expect.poll(async () => (await app.json('owner', '/agents/api/approvals/' + asked.id)).body.approval.state).toBe('executed')
  assert.equal(done(await app.mcp(work, SCHEDULE, call)).outcome, 'posted')
  assert.deepEqual(done(await read(look, 'approvals')), { items: [], more: false })
  assert.equal(done(await read(look, 'ledger')).items[0].text, text)

  // The page shows what each key did last. Stop ends one at once, with what it asked for; the other goes on.
  const later = done(await app.mcp(work, DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text: 'Studios can close a room for repairs.' }))
  const left = pending(await app.mcp(work, SCHEDULE, { action: 'publish', item_id: later.id, account_id: account.id }))
  await page.goto(app.origin + '/agents/keys')
  const row = page.locator('[data-own-key-state="active"]').filter({ hasText: 'Desk worker' })
  await expect(row.locator('[data-own-key-last]')).toContainText('Schedule')
  await row.getByRole('button', { name: 'Stop Desk worker' }).click()
  await expect(page.locator('[data-own-key-state="active"]')).toHaveCount(1)
  assert.equal((await app.mcp(work, SCHEDULE, { action: 'publish', item_id: later.id, account_id: account.id })).status, 401)
  done(await read(look, 'drafts'))
  const waiting = (await app.json('owner', '/agents/api/approvals/' + left.id)).body.approval
  await app.json('owner', `/agents/api/approvals/${left.id}/approve`, { revision: waiting.revision, summary_sha256: waiting.summary_sha256, yes: 'once' })
  assert.equal(network.records.size, 1, 'a stopped key\'s request can no longer run')

  // Pause holds every key, a made-up one opens nothing, and only the owner makes one.
  assert.equal((await app.json('owner', '/agents/api/pause', { paused: true })).status, 200)
  assert.equal((await read(look, 'drafts')).error?.code, 'agents_paused')
  assert.equal((await app.json('owner', '/agents/api/pause', { paused: false })).status, 200)
  done(await read(look, 'drafts'))
  for (const made of ['rerk_' + 'a'.repeat(64), 'rerk_short', look.slice(0, -1) + (look.endsWith('0') ? '1' : '0')]) assert.equal((await app.mcp(made)).status, 401)
  assert.equal((await app.json('stranger', '/agents/api/keys', { name: 'Stranger', access: 'look', days: 7 })).status, 401)
  assert.ok(!JSON.stringify((await app.db.prepare('SELECT * FROM agent_door_installer_grants').all()).results).includes(look), 'the key itself is not kept')

  // People outside: a reader's reply is listed by ids and times until it is answered or done, and the company's own is not.
  const another = await makeKey(app, 'work'), since = new Date(Date.now() - 1000).toISOString()
  const list = async (key, from = since) => done(await app.mcp(key, OUTSIDE, { since: from, idempotency_key: undefined }))
  const entry = (await act('stump.ledger.search', { action: 'search', state: 'posted' })).items[0]
  const say = (author, text) => network.handle(new Request('https://stump-test.example/_test/posts', { method: 'POST', body: JSON.stringify({ author, text, reply_to: entry.network_id }) }))
  assert.deepEqual(await list(look), { events: [], more: false })
  await say('reader.stump-test.example', 'Does it skip school holidays too?')
  await act('stump.inbox.read', { action: 'poll', account_id: account.id, entry_id: entry.id })
  const [question] = (await act('stump.inbox.triage', { action: 'list' })).items

  const { events: [event], more } = await list(look)
  assert.deepEqual([event, more], [{ id: question.id, kind: 'wrote', at: question.received_at, waits: true, open: { tool: DESK, args: { action: 'inbox', inbox_item_id: question.id } } }, false])
  assert.doesNotMatch(JSON.stringify(event), /school|reader|bluesky/i)
  assert.equal(done(await app.mcp(look, event.open.tool, { ...event.open.args, idempotency_key: undefined })).items[0].text, 'Does it skip school holidays too?')
  const opened = (await list(another.token)).events[0].open
  assert.equal(opened.tool, 'stump.inbox.triage')
  assert.equal(done(await app.mcp(another.token, opened.tool, opened.args)).items[0].id, question.id)
  assert.deepEqual((await list(look, new Date(Date.now() + 1000).toISOString())).events, [])

  // Done and Snooze take it off the list, Reopen puts it back, and an answer ends it.
  const triage = (action, more) => act('stump.inbox.triage', { action, inbox_item_id: question.id, ...more })
  await triage('done'); assert.deepEqual((await list(look)).events, [])
  await triage('reopen'); assert.equal((await list(look)).events.length, 1)
  await triage('snooze', { until: new Date(Date.now() + 3_600_000).toISOString() }); assert.deepEqual((await list(look)).events, [])
  await triage('reopen')
  await act('stump.inbox.reply', { action: 'reply', inbox_item_id: question.id, account_id: account.id, text: 'It does, once you add the school calendar.' })
  assert.deepEqual((await list(look)).events, [])

  // A year of answered messages does not make a look dearer: it reads what waits since the time asked.
  const rows = Array.from({ length: 40 }, (_, block) => app.db.prepare(`WITH RECURSIVE n(v) AS (SELECT 0 UNION ALL SELECT v+1 FROM n WHERE v<99)
    INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,author_id,parent_own,engaged_first,occurred_at,received_at,done_at)
    SELECT 'old-${block}-'||v,?,'bluesky','at://old/${block}/'||v,'reply','https://bsky.example.test/','Synthetic',NULL,1,1,?-v,?-v*7200000,CASE WHEN v%10 THEN 1 END FROM n`)
    .bind(account.id, Date.now(), Date.now() - 86_400_000 * 2))
  await app.db.batch(rows)
  const plan = (await app.db.prepare(`EXPLAIN QUERY PLAN SELECT i.id FROM stump_inbox_items i WHERE i.received_at>=? AND i.done_at IS NULL AND i.kind<>'thread' ORDER BY i.received_at,i.id LIMIT 100`).bind(0).all()).results
  assert.match(JSON.stringify(plan), /SEARCH i USING (COVERING )?INDEX stump_inbox_items_waiting/)
  assert.deepEqual((await list(look)).events, [])
})

test('what a key scheduled still goes out after its end date, and not after Stop or once its maker is no longer the owner', async t => {
  const network = testNetwork(), day = 86_400_000
  const app = await stump({ edge: request => new URL(request.url).hostname === 'api.sendgrid.com' ? null : network.handle(request) })
  t.after(() => app.stop())
  await app.owner()
  const account = await connectAccount(app, network), act = person(app)
  await setPolicy(app, { ...careful, rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }] })
  // Mail reaches this owner, so making a key asks them to show once more that it is them; the page offers the link.
  assert.deepEqual(await app.json('owner', '/agents/api/keys', { name: 'Too soon', access: 'look', days: 7 }).then(({ status, body }) => [status, body.code]), [403, 'step_up_required'])
  assert.match(await (await app.request('owner', '/agents/keys')).text(), /data-own-key-confirm/)
  const mailed = 'synthetic-stump-owner@example.com'
  assert.ok((await app.request('owner', '/auth/step-up', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'action=credentials%3Amint&returnTo=%2Fagents%2Fkeys' })).status < 400)
  assert.equal(await app.signIn('owner', mailed), 303)
  const [ends, stops, loses] = [await makeKey(app, 'work'), await makeKey(app, 'work'), await makeKey(app, 'work')], look = await makeKey(app, 'look')
  const schedule = async (key, text, at) => {
    const item = done(await app.mcp(key.token, DRAFT, { action: 'create', format: 'post', network: 'bluesky', account_id: account.id, text }))
    done(await app.mcp(key.token, SCHEDULE, { action: 'schedule', item_id: item.id, account_id: account.id, at: new Date(at).toISOString() }))
    return item.id
  }
  const [first, second] = [Date.now() + 60_000, Date.now() + 600_000]
  await schedule(ends, 'Reminders go out in the visitor\'s own time zone.', first)
  const held = await schedule(stops, 'Front desks can print the day on one page.', first), lost = await schedule(loses, 'Two clinics can share one waiting list.', second)
  await app.db.prepare('UPDATE agent_door_installer_grants SET expires_at=? WHERE id=?').bind(Date.now() - day, ends.id).run()
  assert.equal((await app.mcp(ends.token)).status, 401)
  await stopKey(app, stops)
  const posted = () => [...network.records.values()].map(row => row.value.text)
  const holds = async id => { const { state, hold } = await act('stump.drafts.revise', { action: 'get', item_id: id }); return [state, hold?.code] }
  await app.scheduled(first)
  assert.deepEqual(posted(), ['Reminders go out in the visitor\'s own time zone.'])
  assert.deepEqual(await holds(held), ['held', 'agent_revoked'])

  // Ownership moves to a teammate: every key the former owner made ends, and nobody but an owner makes another.
  const email = app.email('partner')
  const partner = await act('stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Partner', role: 'admin', connection: 'employee' })
  assert.equal(await app.signIn('partner', email), 303)
  assert.equal((await app.json('partner', '/agents/api/keys', { name: 'Partner', access: 'look', days: 7 })).status, 403)
  await act('stump.team.manage', { action: 'set_role', person_id: partner.id, role: 'owner' })
  for (const key of [loses, look]) assert.equal((await app.mcp(key.token)).status, 401)
  await app.scheduled(second)
  assert.equal(posted().length, 1)
  assert.equal((await app.db.prepare('SELECT state FROM stump_items WHERE id=?').bind(lost).first('state')), 'held')
})

test('paired without mail, the claimed session reads and cannot decide; the owner\'s Open from the Business decides and makes a key, and the Business agent still works', async t => {
  const { app, context, token, adopt } = await paired(t, null, null, undefined, { issuer: 'https://business.example.test', bindings: NO_MAIL })
  await adopt({ ...autonomousPolicy(), rules: [heldPolicy().rules[0]] })
  const IDEAS = 'stump.ideas.manage', bearer = await token('stump:ideas')
  const idea = title => app.mcp(bearer, IDEAS, { action: 'create', title })
  const approval = pending(await idea('Ask a customer for a story')), path = '/agents/api/approvals/' + approval.id
  const answer = async who => { const { revision, summary_sha256 } = (await app.json(who, path)).body.approval; return app.json(who, path + '/approve', { revision, summary_sha256 }) }

  assert.equal((await app.request('visitor', '/auth/business-open', { method: 'HEAD' })).headers.get('rer-business-open-signed'), '1')
  assert.equal((await answer('owner')).body.code, 'person_proof_required')
  assert.equal((await app.json('owner', '/agents/api/keys', { name: 'Claimed', access: 'look', days: 7 })).body.code, 'person_proof_required')
  assert.equal(await app.openFromBusiness('unsigned', context.person.sub, { signed: false }), 303)
  assert.equal((await answer('unsigned')).body.code, 'person_proof_required')
  assert.equal(await app.openFromBusiness('wrong', 'somebody-else'), 400)

  assert.equal(await app.openFromBusiness('opened', context.person.sub), 303)
  assert.equal((await answer('opened')).body.approval.state, 'executed')
  await adopt(autonomousPolicy(), { revision: 2 })
  done(await idea('Write up the pilot'))
  const key = await makeKey(app, 'work', 'opened')
  assert.equal(done(await app.mcp(key.token, IDEAS, { action: 'list' })).items.length, 2)
  // Stop needs no proof: it only takes away.
  await stopKey(app, key)
  assert.equal((await app.mcp(key.token)).status, 401)
  done(await idea('Plan the next one'))
})
