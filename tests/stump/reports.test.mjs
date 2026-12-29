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

test('the report uses the ledger’s access scope through the person and agent doors, and reads only its own installation', async () => {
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

const origin = 'https://stats.example.test'
const link = tag => 'https://fern.example/?utm_source=bluesky&utm_medium=social&utm_content=' + tag

async function campaignSite(t, edge) {
  const site = await stump({ edge })
  t.after(() => site.stop())
  const author = await site.owner()
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
  assert.equal((await site.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  async function reader(role) {
    const email = site.email(role)
    const invited = await site.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: role, role, connection: 'employee' })
    assert.equal(invited.status, 200)
    assert.equal(await site.signIn(role, email), 303)
    const issued = await site.json(role, '/app/api/agent-credentials', { name: 'Campaign reader' })
    assert.equal(issued.status, 201)
    return async (name, args) => {
      const answer = await site.mcp(issued.body.token, name, args)
      assert.equal(answer.error, null, name + ' ' + answer.error?.code)
      return answer.result.structuredContent
    }
  }
  const manager = await reader('admin'), personal = await reader('poster')
  const writer = (await site.json('poster', '/app/api/me')).body.person
  await manager('stump.links.manage', { action: 'set_rules', own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const { code, short_url } = await manager('stump.links.manage', { action: 'shorten', destination: link('shared') })
  for (const agent of ['Mozilla/5.0', 'Slackbot/1.0']) {
    assert.equal((await site.request('visitor', '/s/' + code, { headers: { 'user-agent': agent } })).status, 302)
  }

  const recorded = new Set()
  async function addEntry(id, item, campaign, account, at, format = 'post', publishedUrl) {
    const person = ['b', 'd', 'g'].includes(id) ? writer.id : author.id
    const url = publishedUrl ?? (item === 'shared' ? short_url : link(item.toLowerCase()) + (id === 'k' ? '&utm_content=invalid' : ''))
    if (!recorded.has(item)) {
      await site.db.prepare(`INSERT INTO stump_items(id,format,person_id,created_by,created_at,updated_at)
        VALUES(?,?,?,?,?,?)`).bind(item, format, person, person, at, at).run()
      recorded.add(item)
    }
    await site.db.prepare(`INSERT INTO stump_ledger(id,item_id,network,network_id,url,account_id,person_id,by_label,text,campaign,
      route,state,confirmation,posted_at,created_at,updated_at) VALUES(?,?,'bluesky',?,?,?,?,'Test',?,?,'published','posted','network',?,?,?)`)
      .bind(id, item, 'net-' + id, 'https://posts.example/' + id, account, person, 'Same launch ' + url, campaign, at, at, at).run()
  }
  return { site, manager, personal, addEntry }
}

test('a manager compares campaign posts and linked replies through MCP, counting each measured tag once', async t => {
  const reads = []
  const metrics = new Map([['first', [8, 2]], ['delayed', [0, 0]], ['shared', [11, 4]], ['answer', [2, 1]],
    ['linked', [4, 1]], ['other', [6, 2]], ['partial', [3, null]], ['star', [1000, 500]]])
  const { site, manager, personal, addEntry } = await campaignSite(t, request => {
    const url = new URL(request.url)
    if (url.origin !== origin || url.pathname !== '/api/v1/stats') return null
    const filters = url.searchParams.getAll('filter')
    reads.push(filters)
    const visits = metrics.get(filters[0]?.slice('utm_content:is:'.length))?.[filters.length - 1]
    if (visits == null) return new Response(null, { status: 503 })
    assert.equal(url.searchParams.get('period'), 'all')
    assert.ok(!url.searchParams.has('from') && !url.searchParams.has('to'))
    return Response.json({ site_id: url.searchParams.get('site_id'), from: '2026-01-01', to: '2026-12-20',
      time_zone: 'America/Chicago', imported: false, filters, results: { visits } })
  })
  const at = Date.parse('2026-12-14T09:00Z')
  // Identical copy on both accounts. The inbox answer has no campaign of its own.
  for (const [id, item, campaign, account, format = 'post'] of [
    ['a', 'first', 'Alpha', 'west'], ['b', 'delayed', 'Alpha', 'east'],
    ['c', 'shared', 'Alpha', 'west'], ['d', 'shared', 'Alpha', 'east'],
    ['e', 'answer', 'Alpha', 'west', 'reply'], ['f', 'missing', 'Alpha', 'east'],
    ['g', 'LinkED', null, 'west', 'reply'], ['h', 'other', 'Beta', 'west'], ['i', 'partial', 'Beta', 'east'],
    ['j', 'star', 'Outside', 'east'], ['k', 'invalid', 'Alpha', 'west'],
  ]) {
    await addEntry(id, item, campaign, account, at, format)
  }
  await site.db.prepare(`INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,parent_network_id,parent_own,engaged_first,received_at,reply_item_id)
    VALUES('question','west','bluesky','q','reply','https://posts.example/q','When?','net-a',1,1,?,'LinkED')`).bind(at).run()
  await manager('stump.ledger.correct', { action: 'correct', entry_id: 'k', note: 'Corrected link', text: link('invalid') })

  const alpha = { action: 'campaign', campaign: 'Alpha', period: 'week', date: '2026-12-14' }
  const compare = (args = {}) => manager(tool, { ...alpha, ...args })
  const local = await compare()
  assert.deepEqual(local.totals, { visits: null, signup_goal_visits: null, clicks: 1, preview_hits: 1, partial_clicks: false })
  assert.equal(local.items.find(item => item.utm_content === 'shared').status, 'needs_stats_key')
  assert.equal(reads.length, 0)
  await manager('stump.stack.connect', { action: 'connect', seed: 'vane', origin, site_id: 'demo',
    secret: crypto.randomUUID(), stats_key: crypto.randomUUID(), signup_goal: 'Signup' })
  const first = await compare()
  assert.deepEqual([first.measurement.period, first.measurement.from, first.measurement.to, first.measurement.time_zone],
    ['all', '2026-01-01', '2026-12-20', 'America/Chicago'])
  assert.deepEqual(first.coverage, { total_entries: 8, entries: 8, tagged_entries: 7, tags: 6, shared_tags: 1,
    measured_tags: 5, signup_goal_tags: 5, short_link_tags: 1 })
  assert.deepEqual(first.totals, { visits: 25, signup_goal_visits: 8, clicks: 1, preview_hits: 1, partial_clicks: false })
  assert.deepEqual(reads.map(filters => filters.join(',')).sort(), ['answer', 'delayed', 'first', 'linked', 'missing', 'shared']
    .flatMap(tag => ['utm_content:is:' + tag, 'utm_content:is:' + tag + ',goal:is:Signup']).sort())
  const byTag = tag => first.items.find(item => item.utm_content === tag)
  assert.deepEqual(byTag('shared').sources.map(row => [row.entry_id, row.account_id]), [['c', 'west'], ['d', 'east']])
  assert.equal(byTag('shared').shared, true)
  const [reply] = byTag('linked').sources
  assert.deepEqual([reply.entry_id, reply.format, reply.parent_entry_id, byTag('linked').signup_goal_visits], ['g', 'reply', 'a', 1])
  assert.equal((await manager('stump.ledger.search', { action: 'get', entry_id: reply.entry_id })).url, reply.url)
  assert.equal(byTag('delayed').visits, 0)
  assert.equal(byTag('missing').visits, null)
  assert.equal(byTag(null).status, 'untagged')

  metrics.set('delayed', [5, 3])
  const pages = []
  let offset = 0
  do {
    const page = await compare({ limit: 2, offset })
    assert.equal(page.coverage.total_entries, 8)
    pages.push(page)
    assert.ok(page.next_offset === null || page.next_offset > offset)
    offset = page.next_offset
  } while (offset !== null)
  assert.deepEqual(pages.flatMap(page => page.items.map(item => item.utm_content)), first.items.map(item => item.utm_content))
  assert.equal(pages.reduce((sum, page) => sum + (page.totals.visits ?? 0), 0), 30)
  assert.equal(pages.reduce((sum, page) => sum + (page.totals.signup_goal_visits ?? 0), 0), 11)
  const beta = await compare({ campaign: 'Beta' })
  assert.deepEqual([beta.totals.visits, beta.totals.signup_goal_visits, beta.coverage.measured_tags, beta.coverage.signup_goal_tags], [9, 2, 2, 1])
  assert.equal(beta.items.find(item => item.utm_content === 'partial').status, 'partial')
  assert.equal((await compare({ date: '2026-12-21' })).coverage.entries, 0)
  assert.ok(!reads.some(filters => filters.includes('utm_content:is:star')))

  reads.length = 0
  const own = await personal(tool, alpha)
  assert.deepEqual(own.items.flatMap(item => item.sources.map(source => source.entry_id)), ['b', 'd'])
  assert.equal(own.items.find(item => item.utm_content === 'shared').status, 'ambiguous')
  assert.equal(own.totals.visits, 5)
  assert.ok(reads.every(filters => filters[0] === 'utm_content:is:delayed'))
  const west = await compare({ account_id: 'west' })
  assert.equal(west.totals.visits, 14)
  assert.equal(west.totals.clicks, null)

  // A hidden, unrelated post cannot disturb a comparison. Reusing a
  // visible label elsewhere must invalidate even an unchanged page count.
  const selected = { ...alpha, account_id: 'west', limit: 1 }
  const start = (await site.action('owner', tool, selected)).body.result
  const follow = { ...selected, offset: start.next_offset, continuation: start.next_continuation }
  await addEntry('outside', 'independent', 'Other', 'east', at)
  assert.equal((await site.action('owner', tool, follow)).body.result.selection_id, start.selection_id)
  await addEntry('reuse', 'borrowed', 'Other', 'east', at, 'post', link('answer'))
  reads.length = 0
  const stale = await site.action('owner', tool, follow)
  assert.deepEqual([stale.body.code, stale.body.field], ['invalid_arguments', 'continuation'])
  assert.equal(reads.length, 0)
  const narrowed = await compare({ account_id: 'west' })
  const withheld = narrowed.items.find(item => item.utm_content === 'answer')
  assert.deepEqual([withheld.status, withheld.visits, withheld.signup_goal_visits, withheld.clicks], ['ambiguous', null, null, null])
  assert.ok(!JSON.stringify(narrowed).includes('net-reuse'))
  assert.ok(!reads.some(filters => filters.includes('utm_content:is:answer')))

  // Moving one ledger entry cannot make both campaigns claim the shared tag.
  await manager('stump.ledger.correct', { action: 'correct', entry_id: 'c', note: 'Correct campaign', campaign: 'Beta' })
  reads.length = 0
  for (const campaign of ['Alpha', 'Beta']) {
    const result = await compare({ campaign })
    const shared = result.items.find(item => item.utm_content === 'shared')
    assert.deepEqual([shared.status, shared.visits, shared.signup_goal_visits, shared.clicks], ['ambiguous', null, null, null])
  }
  assert.ok(!reads.some(filters => filters.includes('utm_content:is:shared')))

  // Pre-upgrade UUID, redirects and text snapshots. Only the first destination carried this label.
  const uuid = 'fd3b35c9-77be-4a91-a0ff-c43ae130bfd4', code = 'a1b2c3d4e5f6'
  metrics.set(uuid, [7, 2])
  await site.db.batch([
    site.db.prepare('INSERT INTO stump_short_links(code,created_at,clicks) VALUES(?,?,5)').bind(code, at),
    site.db.prepare(`INSERT INTO stump_short_link_versions(code,revision,destination,person_id,changed_at,clicks)
      VALUES(?,1,?,'fixture',?,2),(?,2,?,'fixture',?,3)`).bind(code, link(uuid), at, code, link('unrelated'), at + 1),
  ])
  await addEntry('original', uuid, 'Legacy', 'west', at)
  const short = site.origin + '/s/' + code
  await addEntry('copy', 'another', 'Legacy', 'east', at, 'post', short + ' ' + short)
  await manager('stump.ledger.correct', { action: 'correct', entry_id: 'copy', text: link('another'), note: 'Later copy' })
  const legacy = await compare({ campaign: 'Legacy', limit: 1 })
  assert.deepEqual([legacy.next_offset, legacy.items[0].utm_content, legacy.items[0].shared, legacy.coverage.tagged_entries], [null, uuid, true, 2])
  assert.deepEqual(legacy.totals, { visits: 7, signup_goal_visits: 2, clicks: 2, preview_hits: 0, partial_clicks: false })
  reads.length = 0
  const westOnly = await compare({ campaign: 'Legacy', account_id: 'west' })
  assert.deepEqual([westOnly.items[0].status, westOnly.totals.visits, westOnly.totals.clicks], ['ambiguous', null, null])
  await manager('stump.ledger.correct', { action: 'correct', entry_id: 'copy', campaign: 'Moved', note: 'Correct campaign' })
  for (const campaign of ['Legacy', 'Moved']) {
    const page = await compare({ campaign })
    assert.deepEqual([page.items[0].status, page.items[0].utm_content, page.totals.visits], ['ambiguous', uuid, null])
  }
  assert.equal(reads.length, 0)

  // With just a receipt for the post, no visit leaves the prepared tag unconfirmed.
  const { id: member } = (await site.json('owner', '/app/api/me')).body.person
  const own_words = { value: 'members_only', source_url: 'https://forum.example.org/rules', read_at: '2026-12-01' }
  async function handOff(name, kind = 'forum', campaign = 'Forums') {
    const venue = await manager('stump.venues.manage', { action: 'create', name, status: 'ready', kind, url: 'https://forum.example.org/' + name })
    await manager('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { posting: own_words, ai_text: { ...own_words, value: 'allowed' } } })
    await manager('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: member, handle: 'member', joined_on: '2024-01-15' })
    const { id, draft_text } = await manager('stump.handoffs.prepare', { action: 'prepare', venue_id: venue.id, person_id: member, product_id: product.id,
      due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire', campaign, text: 'Checklist ' + name + ': https://fern.example/' + name })
    const receipt = { action: 'record', handoff_id: id, url: 'https://forum.example.org/' + name + '/1' }
    const posted = await site.action('owner', 'stump.handoffs.check_link', receipt)
    assert.equal(posted.status, 200)
    const { ledger_id } = posted.body.result
    return { venue, ledger_id, tag: id.slice(0, 8), receipt, draft_text }
  }
  assert.equal((await site.action('owner', 'stump.team.manage', { action: 'update', person_id: member, connection: 'founder' })).status, 200)
  const product = await manager('stump.brand.manage', { action: 'product_create', name: 'Fern Planner' })
  const busy = await handOff('busy'), quiet = await handOff('quiet')
  metrics.set(busy.tag, [3, 2]).set(quiet.tag, [0, 0])
  await addEntry('forum-post', 'forumpost', 'Forums', 'west', at)
  metrics.set('forumpost', [5, 0])
  const forums = await compare({ campaign: 'Forums', period: undefined, date: undefined })
  const venueRow = ({ venue }) => forums.items.find(item => item.sources[0].venue_id === venue.id)
  assert.deepEqual([venueRow(busy).sources[0].venue_name, venueRow(busy).sources[0].route, venueRow(busy).utm_content,
    venueRow(busy).visits, venueRow(busy).signup_goal_visits], ['busy', 'handed_off', busy.tag, 3, 2])
  assert.deepEqual([venueRow(quiet).status, venueRow(quiet).visits, venueRow(quiet).signup_goal_visits], ['unconfirmed', null, null])
  assert.deepEqual([forums.coverage.total_entries, forums.totals.visits, forums.totals.signup_goal_visits, forums.measurement.status], [3, 8, 2, 'partial'])
  const { traffic } = await manager('stump.ledger.search', { action: 'get', entry_id: busy.ledger_id })
  assert.deepEqual([traffic.utm_content, traffic.visits, traffic.signups], [busy.tag, 3, 2])

  // The same member returns with the listings' actual words. Only one kept the query.
  const plain = await handOff('Almanac', 'directory', 'Listings'), kept = await handOff('Index', 'directory', 'Listings')
  const listings = { action: 'campaign', campaign: 'Listings' }
  const reopen = listing => manager('stump.ledger.search', { action: 'get', entry_id: listing.ledger_id })
  async function supply(listing, own_words) {
    const updated = await site.action('owner', 'stump.handoffs.check_link', { ...listing.receipt, own_words })
    assert.equal(updated.body.result?.text_updated, true)
  }
  metrics.set(plain.tag, [9, 1]).set(kept.tag, [0, 0])
  // A redirect carrying the same label was clicked, but has not appeared in either listing.
  const destination = plain.draft_text.split(' ').at(-1)
  const redirect = await manager('stump.links.manage', { action: 'shorten', destination })
  assert.equal((await site.request('visitor', '/s/' + redirect.code, { headers: { 'user-agent': 'Mozilla/5.0' } })).status, 302)
  await supply(plain, 'Checklist https://fern.example/Almanac')
  const beforeText = (await site.action('owner', tool, { ...listings, limit: 1 })).body.result
  await supply(kept, kept.draft_text)
  reads.length = 0
  const page = await manager(tool, listings)
  const listingRow = listing => page.items.find(item => item.sources[0].entry_id === listing.ledger_id)
  assert.deepEqual([listingRow(plain).status, listingRow(plain).sources[0].tagged, listingRow(plain).utm_content], ['untagged', false, null])
  assert.equal(page.totals.clicks, null)
  assert.deepEqual([listingRow(kept).status, page.coverage.tagged_entries, page.coverage.measured_tags,
    page.totals.visits, page.totals.signup_goal_visits], ['available', 1, 1, 0, 0])
  assert.equal((await reopen(plain)).traffic, null)
  const zero = (await reopen(kept)).traffic
  assert.deepEqual([zero.utm_content, zero.visits, zero.signups], [kept.tag, 0, 0])
  assert.ok(reads.every(filters => filters[0] === 'utm_content:is:' + kept.tag))
  const interrupted = await site.action('owner', tool, { ...listings, limit: 1, offset: beforeText.next_offset, continuation: beforeText.next_continuation })
  assert.deepEqual([interrupted.status, interrupted.body.field], [400, 'continuation'])

  await supply(kept, 'Corrected listing https://fern.example/Index')
  const revised = await reopen(kept)
  assert.equal(revised.versions.at(-2).text, kept.draft_text)
  assert.equal(revised.traffic, null)
  const corrected = await manager(tool, listings)
  assert.deepEqual([corrected.coverage.entries, corrected.coverage.tags, corrected.totals.visits], [2, 0, null])

  // Both listings used Almanac's link. Correcting only Almanac leaves Index carrying its tag.
  await supply(plain, plain.draft_text)
  await supply(kept, 'Index listing ' + destination)
  const together = await manager(tool, listings)
  assert.deepEqual([together.items.length, together.items[0].shared, together.items[0].sources.length,
    together.totals.visits, together.totals.signup_goal_visits], [1, true, 2, 9, 1])
  assert.equal((await reopen(kept)).traffic.status, 'ambiguous')

  await supply(plain, 'Almanac listing https://fern.example/Almanac')
  reads.length = 0
  const separate = await manager(tool, listings)
  assert.deepEqual([separate.coverage.tagged_entries, separate.coverage.shared_tags, separate.totals.visits,
    separate.totals.signup_goal_visits, separate.totals.clicks], [1, 0, 9, 1, null])
  const borrowed = separate.items.find(item => item.utm_content === plain.tag)
  assert.deepEqual(borrowed.sources.map(source => [source.entry_id, source.venue_name]), [[kept.ledger_id, 'Index']])
  assert.equal((await reopen(plain)).traffic, null)
  const filter = 'utm_content:is:' + plain.tag
  assert.deepEqual(reads.sort(), [[filter], [filter, 'goal:is:Signup']])
  const index = await reopen(kept)
  assert.deepEqual([index.utm_content, index.traffic.utm_content, index.traffic.visits, index.traffic.signups],
    [kept.tag, plain.tag, 9, 1])

  // A redirect now points to the quiet forum's tag. Its link-only receipt doesn't prove the old destination.
  await manager('stump.links.manage', { action: 'change_destination', short_code: redirect.code, destination: quiet.draft_text.split(' ').at(-1) })
  const pending = (await reopen(quiet)).traffic
  assert.deepEqual([pending.utm_content, pending.status, pending.visits, pending.clicks], [quiet.tag, 'unconfirmed', null, 0])
  assert.equal((await reopen(kept)).traffic.clicks, null)

  // Once the short code is in the posted text, count both destinations, even if the code repeats.
  await supply(quiet, 'Forum post without a link')
  await supply(kept, ['Index listing', destination, redirect.short_url, redirect.short_url].join(' '))
  const multiple = await manager(tool, listings)
  assert.deepEqual([multiple.coverage.tagged_entries, multiple.coverage.measured_tags, multiple.totals.visits,
    multiple.totals.clicks], [1, 2, 9, 1])
  assert.equal(multiple.items.find(item => item.utm_content === quiet.tag).visits, 0)
  assert.equal((await reopen(kept)).traffic.status, 'ambiguous')

  // A borrower in another campaign prevents a split even after the original went plain.
  await addEntry('elsewhere', 'elsewhere', 'Other', 'east', at, 'post', destination)
  reads.length = 0
  const outside = (await manager(tool, listings)).items.find(item => item.utm_content === plain.tag)
  assert.deepEqual([outside.status, outside.visits, outside.signup_goal_visits, outside.clicks], ['ambiguous', null, null, null])
  assert.ok(!reads.some(filters => filters[0] === filter))
})

test('a manager revisits Vane site dates independently of the UTC posting week and sees only verified coverage', async t => {
  const early = { vane_from: '2026-12-07', vane_to: '2026-12-14' }
  const later = { vane_from: '2026-12-14', vane_to: '2026-12-20' }
  const zone = 'America/Los_Angeles', reads = []
  let delayed = false, change = () => ({})
  const { site, manager, personal, addEntry } = await campaignSite(t, request => {
    const url = new URL(request.url)
    if (url.origin !== origin || url.pathname !== '/api/v1/stats') return null
    const p = url.searchParams, filters = p.getAll('filter')
    const from = p.get('from'), to = p.get('to'), goal = filters.length === 2
    const tag = filters[0].slice('utm_content:is:'.length)
    const params = new URLSearchParams(p)
    params.sort()
    reads.push(request.method + ' ' + params)
    const counts = tag === 'new' ? [4, 0] : from === early.vane_from ? [3, 1] : [6, delayed ? 2 : 1]
    return Response.json({ site_id: 'demo', from, to, time_zone: zone, imported: false, filters,
      results: { visits: counts[Number(goal)] }, ...change(tag, goal) })
  })
  const last = Date.parse('2026-12-13T23:59:59.999Z')
  await addEntry('c', 'shared', 'Alpha', 'west', last)
  await addEntry('d', 'shared', 'Alpha', 'east', last)
  await addEntry('b', 'new', 'Alpha', 'east', last + 1)
  const campaign = { action: 'campaign', campaign: 'Alpha' }
  const week = { ...campaign, period: 'week', date: '2026-12-07' }
  const compare = dates => manager(tool, { ...week, ...dates })
  const local = await compare(early)
  assert.equal(local.items[0].status, 'needs_stats_key')
  assert.deepEqual([local.measurement.from, local.measurement.to, local.measurement.time_zone], [null, null, null])
  assert.deepEqual(local.measurement.requested, { from: early.vane_from, to: early.vane_to })
  assert.deepEqual(local.totals, { visits: null, signup_goal_visits: null, clicks: 1, preview_hits: 1, partial_clicks: false })
  await manager('stump.stack.connect', { action: 'connect', seed: 'vane', origin, site_id: 'demo',
    secret: crypto.randomUUID(), stats_key: crypto.randomUUID(), signup_goal: 'Signup' })
  for (const invalid of [{ vane_from: early.vane_from }, { vane_to: early.vane_to }, { ...early, vane_from: '2026-02-29' },
    { ...early, vane_to: '2026-12-14T00:00Z' }, { ...early, vane_to: early.vane_from }, { ...early, vane_to: '2026-12-01' },
    { ...early, action: 'report' }]) {
    const result = await site.action('admin', tool, { ...week, ...invalid })
    assert.equal(result.body.code, 'invalid_arguments')
  }
  assert.equal(reads.length, 0)

  function checkReads({ vane_from, vane_to }, tag) {
    const query = new URLSearchParams({ site_id: 'demo', metrics: 'visits', imported: 'off',
      from: vane_from, to: vane_to, filter: 'utm_content:is:' + tag })
    query.sort()
    const visits = 'GET ' + query
    query.append('filter', 'goal:is:Signup')
    query.sort()
    assert.deepEqual(reads.splice(0).sort(), [visits, 'GET ' + query].sort())
  }
  async function checkWindow(dates, visits, goals) {
    const page = await compare(dates)
    checkReads(dates, 'shared')
    assert.deepEqual([page.from, page.through, page.coverage.entries, page.coverage.shared_tags], ['2026-12-07', '2026-12-13', 2, 1])
    const m = page.measurement
    assert.deepEqual([m.period, m.from, m.to, m.to_exclusive, m.time_zone, m.status],
      ['range', dates.vane_from, dates.vane_to, true, zone, 'available'])
    assert.deepEqual(page.totals, { visits, signup_goal_visits: goals, clicks: 1, preview_hits: 1, partial_clicks: false })
  }
  await checkWindow(early, 3, 1)
  await checkWindow(later, 6, 1)
  delayed = true
  await checkWindow(later, 6, 2)

  const nextWeek = await manager(tool, { ...week, date: '2026-12-14', ...later })
  checkReads(later, 'new')
  assert.deepEqual([nextWeek.from, nextWeek.through, nextWeek.coverage.entries, nextWeek.totals.visits,
    nextWeek.totals.signup_goal_visits], ['2026-12-14', '2026-12-20', 1, 4, 0])

  const allPosts = { ...campaign, ...later, limit: 1 }
  const newest = (await site.action('admin', tool, allPosts)).body.result
  checkReads(later, 'new')
  assert.deepEqual([newest.from, newest.through, newest.next_offset, newest.totals.visits, newest.totals.signup_goal_visits], [null, null, 1, 4, 0])
  const older = await manager(tool, { ...allPosts, offset: newest.next_offset })
  checkReads(later, 'shared')
  assert.deepEqual([older.next_offset, older.coverage.entries, older.totals.visits], [null, 2, 6])
  const scoped = await personal(tool, { ...campaign, ...later })
  checkReads(later, 'new')
  assert.deepEqual(scoped.items.map(item => item.status), ['available', 'ambiguous'])
  assert.deepEqual([scoped.totals.visits, scoped.totals.clicks], [4, null])

  for (const mismatch of [{ site_id: 'different' }, { filters: [] }, { imported: true }, { imported: undefined },
    { from: early.vane_from }, { to: '2026-12-19' }, { time_zone: 'invalid/zone' }, { time_zone: undefined }, { results: { visits: -1 } }]) {
    change = (_, goal) => goal ? {} : mismatch
    const page = await compare(later)
    assert.deepEqual([page.items[0].status, page.totals.visits, page.totals.signup_goal_visits, page.measurement.from,
      page.coverage.measured_tags, page.coverage.signup_goal_tags], ['unavailable', null, null, null, 0, 0])
  }
  for (const mismatch of [{ time_zone: 'UTC' }, { to: '2026-12-19' }, { results: { visits: 7 } }, { imported: 'false' }]) {
    change = (_, goal) => goal ? mismatch : {}
    const page = await compare(later)
    assert.deepEqual([page.measurement.status, page.items[0].status, page.totals.visits, page.totals.signup_goal_visits,
      page.coverage.measured_tags, page.coverage.signup_goal_tags], ['partial', 'partial', 6, null, 1, 0])
  }
  change = tag => tag === 'new' ? { time_zone: 'UTC' } : {}
  const conflict = await manager(tool, { ...campaign, ...later })
  assert.equal(conflict.measurement.status, 'inconsistent')
  assert.deepEqual([conflict.measurement.time_zone, conflict.coverage.measured_tags, conflict.coverage.signup_goal_tags], [null, 0, 0])
  assert.deepEqual(conflict.totals, local.totals)

  reads.length = 0
  await manager('stump.stack.connect', { action: 'connect', seed: 'vane', origin, site_id: 'demo',
    secret: crypto.randomUUID(), stats_key: crypto.randomUUID() })
  const noGoal = await compare(later)
  assert.deepEqual([noGoal.totals.visits, noGoal.totals.signup_goal_visits, noGoal.coverage.signup_goal_tags], [6, null, 0])
  assert.equal(reads.length, 1)
  assert.ok(!reads[0].includes('goal'))
})

test('the campaign comparison bound never certifies a truncated selection or removes offset access', async t => {
  const instance = await stump()
  t.after(() => instance.stop())
  const reader = await instance.owner()
  const query = { action: 'campaign', campaign: 'Long run', limit: 1 }
  const insert = async (start, end) => instance.db.prepare(`WITH RECURSIVE numbers(n) AS (
    SELECT ? UNION ALL SELECT n+1 FROM numbers WHERE n<?)
    INSERT INTO stump_ledger (id, person_id, by_label, campaign, route, state, posted_at, created_at, updated_at)
    SELECT printf('entry-%04d', n), ?, 'Writer', ?, 'published', 'posted', n, n, n FROM numbers`)
    .bind(start, end, reader.id, query.campaign).run()
  const call = args => instance.action('owner', tool, { ...query, ...args })
  await insert(1, 1024)
  const first = (await call({})).body.result
  assert.match(first.next_continuation, /^[a-f0-9]{64}$/)
  assert.equal(first.coverage.total_entries, 1024)
  await insert(1025, 1025)
  const stale = await call({ offset: first.next_offset, continuation: first.next_continuation })
  assert.deepEqual([stale.body.code, stale.body.field], ['invalid_arguments', 'continuation'])
  const over = (await call({})).body.result
  assert.deepEqual([over.selection_id, over.next_continuation, over.next_offset], [null, null, 1])
  const last = (await call({ offset: 1024 })).body.result
  assert.deepEqual([last.items[0].sources[0].entry_id, last.next_offset, last.coverage.total_entries], ['entry-1025', null, 1025])
})
