import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'

const tool = 'stump.results.read'
const week = { action: 'report', period: 'week', date: '2024-03-31' }
let app, owner, poster

before(async () => {
  app = await stump()
  owner = await app.owner()
  const email = app.email('report-poster')
  const invited = await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Report Poster', role: 'poster', connection: 'friend' })
  assert.equal(invited.status, 200)
  assert.equal(await app.signIn('poster', email), 303)
  poster = (await app.json('poster', '/app/api/me')).body.person

  const start = Date.parse('2024-03-25T00:00:00Z')
  const venue = (id, name, archived = 0) => app.db.prepare(`INSERT INTO stump_venues
    (id,kind,name,status,archived,created_by,created_at,updated_at) VALUES (?,'forum',?,'ready',?,?,?,?)`).bind(id, name, archived, owner.id, start, start)
  const entry = (id, time, { network = 'x', venue = 'forum', person = owner, product = 'p-1', campaign = 'Spring', route = 'published', state = 'posted', item = null } = {}) => {
    const at = time === null ? null : Date.parse(time)
    return app.db.prepare(`INSERT INTO stump_ledger
      (id,item_id,network,venue_id,person_id,by_label,product_id,campaign,route,state,posted_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, item, network, venue, person.id, person.display_name, product, campaign, route, state, at, at ?? start, at ?? start)
  }
  await app.db.batch([
    venue('forum', 'Builders Forum'), venue('idle', 'Quiet Forum'), venue('old', 'Archived Forum', 1),
    app.db.prepare("INSERT INTO stump_products (id,name,created_by,created_at,updated_at) VALUES ('p-1','Spring Product',?,?,?)").bind(owner.id, start, start),
    app.db.prepare("INSERT INTO stump_items (id,format,person_id,created_by,created_at,updated_at) VALUES ('reply','reply',?,?,?,?)").bind(poster.id, poster.id, start, start),
    entry('feb-post', '2024-02-29T23:59:59.999Z'),
    entry('before-week', '2024-03-24T23:59:59.999Z'),
    entry('week-start', '2024-03-25T00:00:00Z', { network: 'bluesky', state: 'removed' }),
    entry('week-reply', '2024-03-30T12:00:00Z', { venue: null, person: poster, product: null, campaign: '=Spring, "reply"', item: 'reply' }),
    entry('week-handoff', '2024-03-31T23:59:59.999Z', { network: 'reddit', route: 'handed_off' }),
    entry('next-week', '2024-04-01T00:00:00Z', { person: poster }),
    entry('failed', '2024-03-31T13:00:00Z', { state: 'failed' }),
    entry('unconfirmed', null, { state: 'uncertain' }),
  ])
})
after(() => app?.stop())

const counts = (posts, replies, hand_offs) => ({ posts, replies, hand_offs })
const row = (id, name, posts, replies, handOffs) => ({ id, name, ...counts(posts, replies, handOffs) })
async function report(who, query = week) {
  const answer = await app.action(who, tool, query)
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  return answer.body.result
}

test('weekly and monthly ledger reports match the ledger and CSV across period boundaries', async () => {
  for (const [path, current] of [['/app/ledger', 'Entries'], ['/app/ledger?view=reports', 'Reports']]) {
    const page = await app.request('owner', path)
    assert.equal(page.status, 200)
    const html = await page.text()
    const tabs = html.match(/<nav[^>]*aria-label="Ledger views"[^>]*>(.*?)<\/nav>/s)?.[1]
    assert.ok(tabs, 'Ledger tabs are rendered')
    assert.deepEqual(Array.from(tabs.matchAll(/<a\b[^>]*aria-current="page"[^>]*>([^<]+)<\/a>/g), match => match[1]), [current])
    if (current === 'Reports') assert.match(html, /Group by/)
  }
  const weekly = await report('owner')
  assert.deepEqual([weekly.from, weekly.through, weekly.totals], ['2024-03-25', '2024-03-31', counts(1, 1, 1)])
  assert.deepEqual(weekly.groups, {
    network: [row('bluesky', 'Bluesky', 1, 0, 0), row('reddit', 'Reddit', 0, 0, 1), row('x', 'X', 0, 1, 0)],
    venue: [row('forum', 'Builders Forum', 1, 0, 1), row(null, 'No venue', 0, 1, 0), row('idle', 'Quiet Forum', 0, 0, 0)],
    person: [row(poster.id, 'Report Poster', 0, 1, 0), row(owner.id, owner.display_name, 1, 0, 1)],
    product: [row(null, 'No product', 0, 1, 0), row('p-1', 'Spring Product', 1, 0, 1)],
    campaign: [row('=Spring, "reply"', '=Spring, "reply"', 0, 1, 0), row('Spring', 'Spring', 1, 0, 1)],
  })
  const csvHeader = 'period,from_utc,through_utc,group,id,name,posts,replies,hand_offs\n'
  const prefix = 'week,2024-03-25,2024-03-31,'
  assert.equal(weekly.csv, csvHeader + [
    'total,,Total,1,1,1',
    'network,bluesky,Bluesky,1,0,0', 'network,reddit,Reddit,0,0,1', 'network,x,X,0,1,0',
    'venue,forum,Builders Forum,1,0,1', 'venue,,No venue,0,1,0', 'venue,idle,Quiet Forum,0,0,0',
    `person,${poster.id},Report Poster,0,1,0`, `person,${owner.id},${owner.display_name},1,0,1`,
    'product,,No product,0,1,0', 'product,p-1,Spring Product,1,0,1',
    `campaign,"'=Spring, ""reply""","'=Spring, ""reply""",0,1,0`, 'campaign,Spring,Spring,1,0,1',
  ].map(line => `${prefix}${line}\n`).join(''))

  const march = await report('owner', { ...week, period: 'month' })
  assert.deepEqual([march.from, march.through, march.totals], ['2024-03-01', '2024-03-31', counts(2, 1, 1)])
  assert.ok(march.csv.startsWith(`${csvHeader}month,2024-03-01,2024-03-31,total,,Total,2,1,1\n`))
  assert.ok(march.csv.includes('month,2024-03-01,2024-03-31,venue,idle,Quiet Forum,0,0,0\n'))
  for (const [date, period, from, through] of [['2024-04-01', 'week', '2024-04-01', '2024-04-07'], ['2024-04-01', 'month', '2024-04-01', '2024-04-30'], ['2024-02-29', 'month', '2024-02-01', '2024-02-29']]) {
    const adjacent = await report('owner', { ...week, date, period })
    assert.deepEqual([adjacent.from, adjacent.through, adjacent.totals], [from, through, counts(1, 0, 0)])
  }
  const empty = await report('owner', { ...week, date: '2024-05-01' })
  assert.deepEqual(empty.totals, counts(0, 0, 0))
  assert.deepEqual(empty.groups.venue, [row('forum', 'Builders Forum', 0, 0, 0), row('idle', 'Quiet Forum', 0, 0, 0)])
  assert.equal((await app.action('owner', tool, { ...week, date: '2024-02-30' })).body.code, 'invalid_arguments')
})

test('the report uses the ledger’s access scope through the person and agent doors', async () => {
  assert.equal((await app.action('signed-out', tool, week)).status, 401)
  const own = await report('poster')
  assert.deepEqual(own.totals, counts(0, 1, 0))
  assert.deepEqual(own.groups.person, [row(poster.id, 'Report Poster', 0, 1, 0)])
  assert.deepEqual(own.groups.venue, [row(null, 'No venue', 0, 1, 0)])
  assert.ok(!own.csv.includes('Quiet Forum'))

  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const issued = await app.json('poster', '/app/api/agent-credentials', { name: 'Synthetic reporting agent' })
  assert.equal(issued.status, 201)
  const throughAgent = await app.mcp(issued.body.token, tool, week)
  assert.equal(throughAgent.error, null)
  assert.deepEqual(throughAgent.result.structuredContent, own)
})

test('a report reads only its own installation', async () => {
  const other = await stump()
  try {
    await other.owner()
    const answer = await other.action('owner', tool, week)
    assert.equal(answer.status, 200)
    const isolated = answer.body.result
    assert.deepEqual(isolated.totals, counts(0, 0, 0))
    assert.ok(Object.values(isolated.groups).every(rows => rows.length === 0))
    assert.equal(isolated.csv.split('\n').length, 3)
  } finally {
    await other.stop()
  }
})
