import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump, wallTime } from './instance.mjs'

const DAY = 86_400_000
const day = at => new Date(at).toISOString().slice(0, 10)
const iso = at => new Date(at).toISOString()
const plan = 'stump.calendar.plan', scheduler = 'stump.items.schedule'
const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }

async function seed(app) {
  const owner = await app.owner()
  const act = async (tool, args) => ok(await app.action('owner', tool, args))
  const editorEmail = app.email('editor'), posterEmail = app.email('poster')
  const editor = await act('stump.team.manage', { action: 'invite', email: editorEmail, display_name: 'Calendar editor', role: 'editor', connection: 'employee' })
  const poster = await act('stump.team.manage', { action: 'invite', email: posterEmail, display_name: 'Field reporter', role: 'poster', connection: 'contractor' })
  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Field Journal' })
  const otherProduct = await act('stump.brand.manage', { action: 'product_create', name: 'Weather Desk' })
  const venue = await act('stump.venues.manage', { action: 'create', kind: 'own_channel', name: 'Weekly forum', status: 'ready', network: 'x', url: 'https://x.com/' })
  await act('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: {
    posting: { value: 'api', source_url: 'https://weekly.stump.example/rules', read_at: '2026-10-30' },
  } })
  const otherVenue = await act('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Field forum', status: 'ready', url: 'https://field.stump.example/' })
  await act('stump.venues.fit', { action: 'set_limit', venue_id: venue.id, limit: { posts: 1, per: 'week' } })

  const now = new Date(), start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1)
  const firstMonday = start + (8 - new Date(start).getUTCDay()) % 7 * DAY
  const stamp = Date.now(), original = firstMonday + DAY + 9 * 3_600_000
  const allowed = original + DAY, blocked = original + 7 * DAY, edited = allowed + DAY + 2 * 3_600_000
  const moved = 'field-note', reserved = 'weather-roundup', handed = 'assigned-brief', posted = 'published-note'

  // Other lanes' records are fixtures. Both scheduled items start through the
  // public scheduler, and the browser and person door read all three sources.
  const accounts = app.db.prepare("INSERT INTO stump_accounts(id,network,handle,owner_kind,state,created_at,updated_at) VALUES(?,'x',?,'company','connected',?,?)")
  const draft = app.db.prepare("INSERT INTO stump_items(id,format,network,account_id,venue_id,person_id,product_id,state,text,campaign,created_by,created_at,updated_at) VALUES(?,'post','x',?,?,?,?,'draft',?,?,?,?,?)")
  await app.db.batch([
    accounts.bind('field-account', 'field_notes', stamp, stamp),
    accounts.bind('weather-account', 'weather_notes', stamp, stamp),
    draft.bind(moved, 'field-account', venue.id, owner.id, product.id, 'A field note for Tuesday', 'Launch notes', owner.id, stamp, stamp),
    draft.bind(reserved, 'weather-account', venue.id, editor.id, otherProduct.id, 'A weather roundup for next week', 'Weather notes', owner.id, stamp, stamp),
    app.db.prepare("INSERT INTO stump_handoffs(id,venue_id,person_id,product_id,state,due_at,draft_text,campaign,created_by,created_at,updated_at) VALUES(?,?,?,?,'open',?,?,?,?,?,?)")
      .bind(handed, otherVenue.id, poster.id, otherProduct.id, firstMonday + 4 * DAY, 'Field reporter brief', 'Weather notes', owner.id, stamp, stamp),
    app.db.prepare("INSERT INTO stump_items(id,format,state,person_id,posted_at,created_by,created_at,updated_at) VALUES(?,'post','posted',?,?,?,?,?)")
      .bind('published-item', owner.id, start, owner.id, stamp, stamp),
    app.db.prepare("INSERT INTO stump_ledger(id,item_id,account_id,network,venue_id,person_id,product_id,by_label,text,campaign,route,state,posted_at,created_at,updated_at) VALUES(?,?,?,'x',?,?,?,?,?,?,'published','posted',?,?,?)")
      .bind(posted, 'published-item', 'field-account', otherVenue.id, owner.id, product.id, owner.display_name, 'Published field notes', 'Launch notes', start, stamp, stamp),
    // A record exactly at the exclusive end belongs to the following month.
    app.db.prepare("INSERT INTO stump_ledger(id,by_label,text,route,state,posted_at,created_at,updated_at) VALUES('next-month','Calendar owner','Next month','published','posted',?,?,?)")
      .bind(end, stamp, stamp),
  ])
  for (const [item_id, account_id, at] of [[moved, 'field-account', original], [reserved, 'weather-account', blocked]]) {
    const { item } = await act(scheduler, { action: 'schedule', item_id, account_id, at: iso(at) })
    assert.equal(item.state, 'scheduled')
  }
  return { act, owner, editor, poster, editorEmail, posterEmail, venue, otherVenue, start, end, original, allowed, blocked, edited, moved, reserved, handed, posted }
}

test('the calendar action applies date bounds and combined filters inside the signed-in person’s scope', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const f = await seed(app)
  const args = { action: 'range', from: day(f.start), to: day(f.end) }
  const read = async (who, filters = {}) => ok(await app.action(who, plan, { ...args, ...filters })).items
  assert.equal((await app.action('signed-out', plan, args)).status, 401)
  assert.equal((await app.request('signed-out', '/app/calendar')).status, 303)
  assert.equal((await app.action('owner', plan, { ...args, from: '2026-02-30' })).body.code, 'invalid_arguments')
  assert.deepEqual((await read('owner')).map(item => item.id).sort(), [f.handed, f.moved, f.posted, f.reserved].sort())
  assert.deepEqual((await read('owner', { account_id: 'field-account', person_id: f.owner.id, venue_id: f.venue.id, campaign: 'Launch notes', state: 'scheduled' }))
    .map(item => item.id), [f.moved])
  assert.deepEqual(await read('owner', { account_id: 'weather-account', state: 'posted' }), [])
  assert.equal(await app.signIn('poster', f.posterEmail), 303)
  assert.deepEqual((await read('poster')).map(item => [item.id, item.account_id, item.can_reschedule]), [[f.handed, null, false]])
  assert.deepEqual(await read('poster', { person_id: f.owner.id }), [])
  assert.equal((await app.action('poster', scheduler, { action: 'schedule', item_id: f.moved, account_id: 'field-account', at: iso(f.allowed) })).status, 403)

  const openWeek = f.blocked + 7 * DAY
  const moves = await Promise.all([[f.moved, 'field-account', f.original], [f.reserved, 'weather-account', f.blocked]].map(([item_id, account_id, previous]) =>
    app.action('owner', scheduler, { action: 'schedule', item_id, account_id, at: iso(openWeek), previous_at: iso(previous) })))
  assert.deepEqual(moves.map(answer => answer.status).sort(), [200, 400])
  assert.equal(moves.find(answer => answer.status === 400).body.rule, 'shared_limit')
  const placed = await read('owner', { venue_id: f.venue.id })
  assert.equal(placed.filter(item => item.at === iso(openWeek)).length, 1)
  assert.equal(placed.find(item => item.at !== iso(openWeek)).at, iso(moves[0].status === 200 ? f.blocked : f.original))
  const winner = moves[0].status === 200 ? [f.moved, 'field-account', f.original] : [f.reserved, 'weather-account', f.blocked]
  const stale = await app.action('owner', scheduler, {
    action: 'schedule', item_id: winner[0], account_id: winner[1], at: iso(openWeek + DAY), previous_at: iso(winner[2]),
  })
  assert.equal(stale.body.code, 'conflict')
  assert.deepEqual(await read('owner', { venue_id: f.venue.id }), placed)

  // A Pause stops the posts and leaves them where they were, named as paused.
  const states = async () => (await read('owner', { venue_id: f.venue.id })).map(item => [item.id, item.at, item.state, item.can_reschedule])
  const pause = async action => ok(await app.action('owner', 'stump.calendar.pause', { action, scope: 'all' }))
  await pause('pause')
  assert.deepEqual(await states(), placed.map(item => [item.id, item.at, 'paused', true]))
  // It moves on the Calendar like any other, and stays paused.
  const kept = placed.find(item => item.at !== iso(openWeek)), move = (from, to) => app.action('owner', scheduler, { action: 'schedule', item_id: kept.id, account_id: kept.account_id, at: iso(to), previous_at: iso(from) })
  const from = Date.parse(kept.at), later = from + DAY / 24
  assert.deepEqual([ok(await move(from, later)).item.state, ok(await move(later, from)).item.state], ['paused', 'paused'])
  await pause('resume')
  assert.deepEqual(await states(), placed.map(item => [item.id, item.at, 'scheduled', true]))

  // The same words every week, planned ahead: the window is counted between the posts, so the next week passes a six-day one and the next day does not.
  const quiz = [f.original, f.original + 7 * DAY]
  const write = () => f.act('stump.drafts.write', { action: 'create', format: 'post', account_id: 'field-account', text: 'Quiz night tonight at the harbour, teams of up to six.' })
  const first = await write()
  await f.act(scheduler, { action: 'schedule', item_id: first.id, account_id: 'field-account', at: iso(quiz[0]) })
  const again = await write()
  assert.deepEqual([again.state, again.hold.reason], ['held', 'near_duplicate'])
  const weekly = at => app.action('owner', scheduler, { action: 'schedule', item_id: again.id, account_id: 'field-account', at: iso(at) })
  assert.equal((await weekly(quiz[1])).body.code, 'item_flagged')
  await f.act('stump.drafts.check', { action: 'set_duplicate_window', days: 6 })
  assert.equal(ok(await weekly(quiz[1])).item.state, 'scheduled')
  const closer = await weekly(quiz[0] + DAY)
  assert.deepEqual([closer.body.code, closer.body.flags[0].matches[0].days_apart], ['item_flagged', 1])
  assert.equal((await read('owner', { account_id: 'field-account' })).find(item => item.id === again.id).at, iso(quiz[1]))
  // The first of the two is measured against its twin as well, whoever moves it: a person, or the queue once its slots change.
  const firstTo = at => app.action('owner', scheduler, { action: 'schedule', item_id: first.id, account_id: 'field-account', at: iso(at) })
  assert.equal((await firstTo(quiz[1] - DAY)).body.code, 'item_flagged')
  ok(await firstTo(quiz[1] + 14 * DAY)); ok(await weekly(Date.now() + 2 * DAY))
  await app.db.prepare('UPDATE stump_items SET queued=1 WHERE id=?').bind(first.id).run()
  const { moved } = await f.act(plan, { action: 'set_slots', account_id: 'field-account', time_zone: 'UTC', slots: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], times: ['13:17'] }] })
  assert.equal(moved.find(item => item.item_id === first.id).to, null)
  const held = await f.act('stump.drafts.revise', { action: 'get', item_id: first.id })
  assert.deepEqual([held.state, held.flags.some(flag => flag.code === 'near_duplicate')], ['held', true])
  assert.match(held.hold.reason, /too close to a post with nearly the same words/)
})

test('a master schedules the variant with a venue place and reports the variant it holds', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const f = await seed(app)
  const account_ids = ['field-account', 'weather-account']
  const { master, variants } = await f.act('stump.drafts.write', {
    action: 'master', text: 'A new collection opens today.', account_ids,
    venues: account_ids.map(account_id => ({ account_id, venue_id: f.venue.id })),
  })
  const at = iso(f.blocked + 7 * DAY)
  // An agent's first send waits: the owner reads each variant in full, under its account and time.
  const words = 'Every page of the spring collection was photographed in daylight, so the greens on screen match the greens on the shelf when you visit us in person.'
  const { master: asked } = await f.act('stump.drafts.write', { action: 'master', text: words, account_ids })
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  for (const account_id of account_ids) await f.act('stump.accounts.connect', { action: 'record_label', account_id, automated_label: true, operator_bio: true })
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Planner' })).body
  const waiting = await app.mcp(token, scheduler, { action: 'schedule_master', master_id: asked.id, at })
  assert.ok(waiting.result, JSON.stringify(waiting.error))
  const { summary } = (await app.json('owner', '/agents/api/approvals/' + waiting.result._meta['com.runeditrun/approval'].id)).body.approval
  assert.deepEqual([summary.text.split(words).length, summary.text.split(wallTime(at, 'UTC')).length, summary.recipients.length], [3, 3, 2], JSON.stringify(summary))

  const result = await f.act(scheduler, { action: 'schedule_master', master_id: master.id, at })
  assert.equal(result.scheduled.length, 1)
  assert.equal(result.scheduled[0].scheduled_at, at)
  assert.equal(result.held.length, 1)
  assert.equal(result.held[0].reason, 'shared_limit')
  assert.deepEqual([result.scheduled[0].id, result.held[0].item_id].sort(), variants.map(item => item.id).sort())
  const held = await f.act('stump.drafts.revise', { action: 'get', item_id: result.held[0].item_id })
  assert.equal(held.state, 'held')
  assert.equal(held.hold.fields.rule, 'shared_limit')
  assert.equal(held.hold.next_attempt_at, day(f.blocked + 13 * DAY) + 'T00:00:00.000Z')

  // A variant that would stay behind is on the approval with its reason, so a yes to the rest is not taken for a yes to all.
  const { master: mixed } = await f.act('stump.drafts.write', { action: 'master', text: 'Our spring opening hours are on the door from Monday.', account_ids, venues: [{ account_id: account_ids[1], venue_id: f.venue.id }] })
  const partly = await app.mcp(token, scheduler, { action: 'schedule_master', master_id: mixed.id, at, time_zone: 'Europe/London' })
  assert.ok(partly.result, JSON.stringify(partly.error))
  const { approval } = (await app.json('owner', '/agents/api/approvals/' + partly.result._meta['com.runeditrun/approval'].id)).body
  assert.equal(approval.summary.items.length, 2)
  assert.match(approval.summary.items[0], /\(Europe\/London\)$/)
  assert.match(approval.summary.items[1], /^Not scheduled: x @.+, .* this week is full/)

  // In a company that approves each public send, an owner asked about a schedule with every variant held reads that a yes sends nothing, and why.
  const asks = { ...document, rules: [...document.rules, { id: 'ask', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document: asks }, 'PUT')).status, 200)
  assert.equal((await f.act(scheduler, { action: 'schedule_master', master_id: asked.id, at })).scheduled.length, 2)
  const { master: stuck, variants: copies } = await f.act('stump.drafts.write', { action: 'master', text: words, account_ids })
  // With nothing planned either there is nothing to say yes to, and nobody is asked.
  const marked = await app.mcp(token, scheduler, { action: 'schedule_master', master_id: stuck.id, at })
  assert.deepEqual([marked.result?.structuredContent.scheduled, marked.result?.structuredContent.held.length], [[], 2], JSON.stringify(marked))
  await app.db.prepare("UPDATE stump_items SET state='scheduled',hold=NULL,scheduled_at=? WHERE id=?").bind(f.blocked + 8 * DAY, copies[0].id).run()
  const none = await app.mcp(token, scheduler, { action: 'schedule_master', master_id: stuck.id, at })
  assert.ok(none.result?._meta['com.runeditrun/approval'], JSON.stringify(none))
  const empty = (await app.json('owner', '/agents/api/approvals/' + none.result._meta['com.runeditrun/approval'].id)).body.approval.summary
  assert.match(empty.target.name, /^Nothing would be scheduled/)
  assert.deepEqual(empty.items.map(line => /^Not scheduled: /.test(line)), [true, true], JSON.stringify(empty))
})

test('an agent marks a post that cannot go out without a yes, and that call never changes the schedule', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const f = await seed(app), account_ids = ['field-account', 'weather-account'], at = iso(f.blocked + 7 * DAY), planned = f.blocked + 8 * DAY
  // Everyday work runs, and the owner is asked for everything else.
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'everyday', class: 'standard', do: 'autonomous' }, { id: 'rest', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  for (const account_id of account_ids) await f.act('stump.accounts.connect', { action: 'record_label', account_id, automated_label: true, operator_bio: true })
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Planner' })).body
  const sql = (text, ...values) => app.db.prepare(text).bind(...values).run()
  const row = id => app.db.prepare('SELECT state,scheduled_at,hold FROM stump_items WHERE id=?').bind(id).first()
  const states = async variants => Promise.all(variants.map(async variant => { const { state, scheduled_at } = await row(variant.id); return [state, scheduled_at] }))
  const tooLong = topic => `${topic} `.repeat(Math.ceil(400 / topic.length)).trim()
  const open = async (topic, accounts = account_ids) => {
    const { master, variants } = await f.act('stump.drafts.write', { action: 'master', text: tooLong(topic), account_ids: accounts })
    return { variants, call: { action: 'schedule_master', master_id: master.id, at, idempotency_key: `mark-${master.id}` } }
  }
  const send = call => app.mcp(token, scheduler, call)
  const asks = answer => assert.ok(answer.result?._meta?.['com.runeditrun/approval']?.id, JSON.stringify(answer.error ?? answer.result))
  /** Changes records at one exact moment of the call, as another person's work in between would. */
  const meanwhile = async (moment, change, run) => {
    await sql(`CREATE TRIGGER meanwhile AFTER ${moment} BEGIN ${change}; END`)
    try { return await run() } finally { await sql('DROP TRIGGER meanwhile') }
  }
  const DECIDED = 'INSERT ON agent_door_calls'
  const refused = answer => { assert.equal(answer.error?.code, 'conflict', JSON.stringify(answer.error ?? answer.result)); assert.match(JSON.stringify(answer.result.content), /Nothing was scheduled and nothing came off the schedule\. Send the call again\./) }

  // Nothing can go out and nothing is planned: the posts are marked with what stops them, and nobody is asked.
  const none = await open('Long summer evenings on the harbour wall')
  const marked = await send(none.call), { scheduled, held } = marked.result.structuredContent
  assert.deepEqual([scheduled, held.map(item => item.reason)], [[], ['over_limit', 'over_limit']], JSON.stringify(marked.result))
  assert.deepEqual(marked.result._meta['com.runeditrun/decision'].classes.map(item => [item.class, item.facts]), [['standard', { measure: 2 }]])
  assert.deepEqual(await states(none.variants), [['held', null], ['held', null]])

  // A post becomes ready after the call was decided: it does not go on the schedule. The same call sent again asks the owner.
  const ready = await open('Winter boots back on the shelves')
  refused(await meanwhile(DECIDED, `UPDATE stump_items SET text='Winter boots are back.',flags='[]',revision=revision+1 WHERE id='${ready.variants[0].id}'`, () => send(ready.call)))
  assert.deepEqual(await states(ready.variants), [['draft', null], ['draft', null]])
  asks(await send(ready.call))
  assert.deepEqual(await states(ready.variants), [['draft', null], ['draft', null]])

  // A post gets its time after the call was decided, or while the call marks the other one: it keeps that time.
  const plans = id => `UPDATE stump_items SET state='scheduled',scheduled_at=${planned} WHERE id='${id}'`
  const timed = await open('Spring seed swap in the village hall')
  refused(await meanwhile(DECIDED, plans(timed.variants[1].id), () => send(timed.call)))
  assert.deepEqual(await states(timed.variants), [['draft', null], ['scheduled', planned]])
  asks(await send(timed.call))
  const [first, second] = (await open('Autumn repair evening for old bicycles')).variants
  const during = { action: 'schedule_master', master_id: first.master_id, at }
  refused(await meanwhile(`UPDATE OF state ON stump_items WHEN NEW.id='${first.id}' AND NEW.state='held'`, plans(second.id), () => send(during)))
  assert.deepEqual(await states([first, second]), [['held', null], ['scheduled', planned]])

  // A post that waits out a network's limit goes out by itself: marking it would end that, so the owner is asked.
  const limit = await open('Opening hours over the long weekend', [account_ids[0]]), [waiting] = limit.variants
  const hold = JSON.stringify({ owner_id: f.owner.id, reason: 'X asks to wait.', kind: 'rate_limit', next_attempt_at: iso(planned) })
  await sql("UPDATE stump_items SET state='held',hold=?,scheduled_at=? WHERE id=?", hold, planned, waiting.id)
  asks(await send(limit.call))
  assert.deepEqual(await row(waiting.id), { state: 'held', scheduled_at: planned, hold })
})

for (const width of [1440, 390]) {
  test(`calendar views, filters and rescheduling agree at ${width}px`, async t => {
    const app = await stump()
    t.after(() => app.stop())
    const f = await seed(app)
    const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH || undefined })
    t.after(() => browser.close())
    const context = await browser.newContext({ baseURL: app.origin, ignoreHTTPSErrors: true, timezoneId: 'UTC', viewport: { width, height: 900 } })
    assert.equal(await app.signIn('calendar-browser', f.editorEmail, async data =>
      (await context.request.post('/auth/confirm', { data, headers: { origin: app.origin }, maxRedirects: 0 })).status()), 303)
    const page = await context.newPage()
    await page.goto('/app')
    if (width === 390) await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('link', { name: 'Calendar', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Content calendar' })).toBeVisible()
    await page.getByLabel('Go to date').fill(day(f.start))

    const keys = { moved: `item:${f.moved}`, reserved: `item:${f.reserved}`, handed: `handoff:${f.handed}`, posted: `ledger:${f.posted}` }
    const board = name => page.getByRole('group', { name: `${name} calendar`, exact: true })
    const entries = name => board(name).locator('[data-calendar-entry]')
    const visibleKeys = (name, bounds = null) => entries(name).evaluateAll((nodes, dates) => nodes.filter(node => {
      const date = node.closest('[data-day]').dataset.day
      return !dates || date >= dates[0] && date < dates[1]
    }).map(node => node.dataset.calendarEntry).sort(), bounds)
    const shows = async (name, ids) => expect.poll(() => visibleKeys(name)).toEqual([...ids].sort())
    const all = Object.values(keys)
    await shows('Month', all)
    const accent = (name, id) => board(name).locator(`[data-calendar-entry="${id}"]`).evaluate(node => node.style.getPropertyValue('--st-calendar-product-hue'))
    const fieldColor = await accent('Month', keys.moved)
    assert.ok(fieldColor)
    assert.equal(await accent('Month', keys.posted), fieldColor)
    assert.notEqual(await accent('Month', keys.handed), fieldColor)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    const monthTitle = await page.getByRole('heading', { level: 2 }).textContent()
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await shows('List', all)
    assert.equal(await accent('List', keys.moved), fieldColor)
    await page.getByRole('button', { name: 'Week', exact: true }).click()
    await expect(board('Week')).toBeVisible()
    const inWeeks = new Set()
    const weekCount = Math.ceil(((f.end - f.start) / DAY + (new Date(f.start).getUTCDay() + 6) % 7) / 7)
    for (let week = 0; week < weekCount; week++) {
      await expect(board('Week').locator('[data-day]')).toHaveCount(7)
      for (const id of await visibleKeys('Week', [day(f.start), day(f.end)])) inWeeks.add(id)
      if (week + 1 < weekCount) {
        const firstDay = await board('Week').locator('[data-day]').first().getAttribute('data-day')
        await page.getByRole('button', { name: 'Next week', exact: true }).click()
        await expect(board('Week').locator('[data-day]').first()).not.toHaveAttribute('data-day', firstDay)
      }
    }
    assert.deepEqual([...inWeeks].sort(), all.sort())
    await page.getByRole('button', { name: 'Month', exact: true }).click()
    await page.getByLabel('Go to date').fill(day(f.original))
    await expect(page.getByRole('heading', { name: monthTitle, exact: true })).toBeVisible()
    await shows('Month', all)

    for (const [label, value, ids] of [
      ['Account', 'weather-account', [keys.reserved]], ['Person', f.poster.id, [keys.handed]],
      ['Venue', f.otherVenue.id, [keys.handed, keys.posted]], ['Campaign', 'Launch notes', [keys.moved, keys.posted]],
      ['State', 'handed_off', [keys.handed]],
    ]) {
      const filter = page.getByLabel(label, { exact: true })
      await filter.selectOption(value)
      await shows('Month', ids)
      await filter.selectOption('')
    }
    const target = at => board('Month').locator(`[data-day="${day(at)}"]`)
    const card = page.getByRole('button', { name: 'Reschedule A field note for Tuesday', exact: true })
    const get = () => f.act('stump.drafts.revise', { action: 'get', item_id: f.moved })
    const state = async () => {
      const item = await get()
      return { at: item.scheduled_at, history: item.history }
    }
    async function move(at) {
      // On a phone the two days can be more than a screen apart: pick the card up first, then bring its new day into view.
      await card.scrollIntoViewIfNeeded()
      const source = await card.boundingBox()
      assert.ok(source)
      const x = source.x + source.width / 2, y = source.y + source.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 10, y)
      await target(at).scrollIntoViewIfNeeded()
      const destination = await target(at).boundingBox()
      assert.ok(destination)
      await page.mouse.move(destination.x + 10, destination.y + 10, { steps: 8 })
      await page.mouse.move(destination.x + 12, destination.y + 10)
      await page.mouse.up()
    }
    const before = await state()
    await move(f.blocked)
    const nextOpening = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(f.blocked + 6 * DAY)
    const limitMessage = `Weekly forum takes 1 post a week from the whole company, and this week is full. Next opening is ${nextOpening} at 12:00 AM UTC.`
    await expect(page.getByText(limitMessage, { exact: true })).toBeVisible()
    assert.deepEqual(await state(), before)
    await expect(target(f.original).locator(`[data-calendar-entry="${keys.moved}"]`)).toBeVisible()

    await move(f.allowed)
    await expect(page.getByText('Schedule updated.', { exact: true })).toBeVisible()
    await expect(target(f.allowed).locator(`[data-calendar-entry="${keys.moved}"] time`)).toHaveAttribute('datetime', iso(f.allowed))
    const afterDrag = await state()
    assert.equal(afterDrag.at, iso(f.allowed))
    assert.ok(afterDrag.history.some(entry => entry.person_id === f.editor.id && entry.reason === `rescheduled from ${iso(f.original)} to ${iso(f.allowed)} (no sign-off path)`))

    await page.reload()
    await expect(target(f.allowed).locator(`[data-calendar-entry="${keys.moved}"] time`)).toHaveAttribute('datetime', iso(f.allowed))
    await card.focus()
    await card.press('Enter')
    const form = page.getByRole('form', { name: 'Reschedule item' })
    const date = form.getByLabel('New date (UTC)'), time = form.getByLabel('New time (UTC)')
    await expect(date).toBeFocused()
    await date.fill(day(f.blocked))
    await time.fill('10:30:00')
    await form.getByRole('button', { name: 'Save schedule' }).click()
    await expect(page.getByText(limitMessage, { exact: true })).toBeVisible()
    assert.deepEqual(await state(), afterDrag)

    await date.fill(day(f.edited))
    await time.fill(iso(f.edited).slice(11, 19))
    await form.getByRole('button', { name: 'Save schedule' }).click()
    await expect(page.getByText('Schedule updated.', { exact: true })).toBeVisible()
    await expect(target(f.edited).locator(`[data-calendar-entry="${keys.moved}"] time`)).toHaveAttribute('datetime', iso(f.edited))
    const afterEdit = await state()
    assert.equal(afterEdit.at, iso(f.edited))
    assert.ok(afterEdit.history.some(entry => entry.person_id === f.editor.id && entry.reason === `rescheduled from ${iso(f.allowed)} to ${iso(f.edited)} (no sign-off path)`))

    // On another clock the same post stands on its day and time there, and moves by that clock.
    const abroad = await browser.newContext({ baseURL: app.origin, ignoreHTTPSErrors: true, timezoneId: 'Asia/Tokyo', viewport: { width, height: 900 }, storageState: await context.storageState() })
    const there = await abroad.newPage(), local = new Date(f.edited + 9 * 3_600_000).toISOString()
    await there.goto(`/app/calendar?date=${local.slice(0, 10)}`)
    await expect(there.getByText('Times in Tokyo time', { exact: true })).toBeVisible()
    await there.locator(`[data-day="${local.slice(0, 10)}"]`).getByRole('button', { name: 'Reschedule A field note for Tuesday', exact: true }).click()
    const hour = there.getByLabel('New time (Tokyo time)')
    await expect(hour).toHaveValue(new RegExp(`^${local.slice(11, 16)}`))
    await hour.fill(iso(f.edited + 9 * 3_600_000 + 60_000).slice(11, 19))
    await there.getByRole('button', { name: 'Save schedule' }).click()
    await expect(there.getByText('Schedule updated.', { exact: true })).toBeVisible()
    assert.equal((await state()).at, iso(f.edited + 60_000))
  })
}
