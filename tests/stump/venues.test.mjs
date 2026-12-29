import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { venuesCsv } from '../../src/stump/venues/csv.ts'

let app
const fitHost = 'https://fit-venues.example.test'
const fitFeeds = 'https://fit-feeds.example.test'
function fitEdge(request) {
  if (![fitFeeds + '/clinics.xml', fitFeeds + '/scheduling.xml', fitHost + '/boards'].includes(request.url)) return null
  const now = Date.now()
  const rows = {
    [fitFeeds + '/clinics.xml']: [['alpha/one', 1], ['alpha/two', 2], ['alpha/three', 3], ['alpha/four', 4], ['alpha/old', 45], ['alphabet/wrong-place', 1]],
    [fitFeeds + '/scheduling.xml']: [['beta/scheduling', 1]],
    [fitHost + '/boards']: [['boards?board=clinic&amp;topic=1', 1], ['boards?board=staff&amp;topic=2', 1], ['boards?board=unregistered&amp;topic=3', 1]],
  }[request.url]
  const items = rows.map(([path, age]) => `<item><title>Clinic operations at ${path}</title><link>${fitHost}/${path}</link>
    <guid>${path}</guid><pubDate>${new Date(now - age * 86_400_000).toUTCString()}</pubDate><description>A practical question about clinic operations.</description></item>`)
  return new Response(`<rss version="2.0"><channel><title>Clinic board</title><link>${fitHost}</link><description>Clinic board</description>${items.join('')}</channel></rss>`,
    { headers: { 'content-type': 'application/rss+xml' } })
}
before(async () => { app = await stump({ edge: fitEdge }) })
after(() => app?.stop())

const autonomous = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
const manage = (who, args) => app.action(who, 'stump.venues.manage', args)
const source = 'https://synthetic-stump-1.example/rules'

test('the register keeps one venue per place, and its rules decide the routes and its gates who can post', async () => {
  const owner = await app.owner()
  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic venue agent' })).body

  const subreddit = (await manage('owner', { action: 'create', kind: 'subreddit', name: 'r/synthetic1', url: 'https://www.reddit.com/r/synthetic1/', status: 'ready', priority: 'high' })).body.result
  assert.equal(subreddit.details.subreddit, 'r/synthetic1')
  assert.equal(subreddit.category, null)
  const journalist = await app.mcp(token, 'stump.venues.manage', { action: 'create', kind: 'journalist', name: 'Synthetic Reporter', status: 'editorial', details: { publication: 'Synthetic Times', beat: 'clinics' } })
  assert.equal(journalist.result.structuredContent.details.publication, 'Synthetic Times')
  const newsletter = (await manage('owner', { action: 'create', kind: 'newsletter', name: 'Synthetic Weekly', url: 'https://synthetic-stump-2.example/news', status: 'editorial' })).body.result

  for (const [kind, extra, field] of [['slack', { workspace: 'Synthetic', channel: '#demos' }, 'channel'], ['podcast', { details: { host: 'Synthetic Host' }, guest_intake: 'https://synthetic-stump-podcast.example/guests', topics: ['clinics', 'scheduling'] }, 'guest_intake'], ['directory', { details: { price_usd: 49 } }, 'price_usd']]) {
    const venue = (await manage('owner', { action: 'create', kind, name: `Synthetic ${kind}`, url: `https://synthetic-stump-${kind}.example/`, status: 'candidate', ...extra })).body.result
    assert.equal(venue.kind, kind); assert.ok(Object.hasOwn(venue.details, field) && venue.details[field] !== null, kind)
  }
  // What a person gives is kept or refused by name, never dropped: an exclusion's reason belongs to exclude.
  const unknown = await app.mcp(token, 'stump.venues.manage', { action: 'create', kind: 'podcast', name: 'Synthetic Show', url: 'https://synthetic-stump-show.example/', reason: 'Not ours.' })
  assert.deepEqual([unknown.error?.code, unknown.error?.field], ['invalid_arguments', 'reason'])
  // Every place to correct is named at once, with what fits there.
  const several = await app.mcp(token, 'stump.venues.manage', { action: 'create', kind: 'forums', status: 'open', reason: 'Not ours.' })
  assert.deepEqual([several.error?.code, several.error?.field], ['invalid_arguments', 'reason'])
  for (const word of ['name', 'kind', 'forum', 'status', 'candidate', 'reason']) assert.ok(several.result.content[0].text.includes(word), `${word}: ${several.result.content[0].text}`)
  // An argument no venue action takes is refused by name at both doors, and nothing is created.
  const stray = { action: 'create', kind: 'forum', name: 'Synthetic Stray', url: 'https://synthetic-stump-stray.example/', colour: 'red' }
  const undeclared = (await app.mcp(token, 'stump.venues.manage', stray)).error
  assert.deepEqual([undeclared?.code, undeclared?.arguments, (await manage('owner', stray)).body.field], ['undeclared_arguments', ['colour'], 'colour'])
  assert.equal((await manage('owner', { action: 'list', q: 'synthetic-stump-stray.example/' })).body.result.total, 0)
  // A read still answers, and says which filter it did not apply.
  const unfiltered = (await app.mcp(token, 'stump.venues.manage', { action: 'list', state: 'editorial' })).result.structuredContent
  assert.match(unfiltered._notice, /does not take state/); assert.ok(unfiltered.items.length)
  const listed = (await manage('owner', { action: 'list', status: 'editorial' })).body.result
  assert.deepEqual(listed.items.map(venue => venue.name).sort(), ['Synthetic Reporter', 'Synthetic Weekly'])
  assert.equal(listed.total, listed.items.length)
  const same = await manage('owner', { action: 'create', kind: 'subreddit', name: 'Again', url: 'https://reddit.com/R/SYNTHETIC1?utm_source=x' })
  assert.equal(same.body.code, 'duplicate_venue'); assert.equal(same.body.venue_id, subreddit.id)

  await manage('owner', { action: 'exclude', venue_id: newsletter.id, reason: 'Not our readers.', alternative: 'The subreddit.' })
  assert.ok(!(await manage('owner', { action: 'list' })).body.result.items.some(venue => venue.id === newsletter.id))
  const proposed = await app.mcp(token, 'stump.venues.manage', { action: 'propose', url: 'https://synthetic-stump-2.example/news/' })
  assert.equal(proposed.error?.code, 'venue_excluded'); assert.equal(proposed.error?.alternative, 'The subreddit.')
  assert.equal((await manage('owner', { action: 'list', include_excluded: true })).body.result.total, 6)
  assert.equal((await manage('owner', { action: 'archive', venue_id: subreddit.id })).body.result.archived, true)
  assert.ok(!(await manage('owner', { action: 'list' })).body.result.items.some(venue => venue.id === subreddit.id))
  assert.equal((await manage('owner', { action: 'restore', venue_id: subreddit.id })).body.result.archived, false)
  const stale = await manage('owner', { action: 'update', venue_id: subreddit.id, expected_revision: subreddit.revision, why: 'stale' })
  assert.equal(stale.body.code, 'revision_conflict')

  // Members keep posting for themselves; a rule decides by its value and one with no source reads as unsourced.
  const rules = await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: subreddit.id, rules: {
    posting: { value: 'members_only', source_url: source, read_at: '2026-10-28' }, ai_text: { value: 'banned', source_url: source, read_at: '2026-10-28' },
    gates: { value: { karma: 100 }, source_url: source, read_at: '2026-10-28' } } })
  assert.deepEqual(rules.body.result.routes.routes, ['handoff_brief'])
  const unsourced = await app.mcp(token, 'stump.venues.rules', { action: 'set', venue_id: journalist.result.structuredContent.id, rules: { posting: { value: 'company_account' }, ai_text: { value: 'allowed' } } })
  assert.deepEqual(unsourced.result.structuredContent.routes.routes, ['publish', 'handoff_draft', 'handoff_brief'])
  assert.deepEqual(unsourced.result.structuredContent.routes.unsourced, ['posting', 'ai_text'])
  const sourced = await app.mcp(token, 'stump.venues.rules', { action: 'set', venue_id: journalist.result.structuredContent.id, rules: { posting: { value: 'members_only', source_url: source, read_at: '2026-10-29' } } })
  assert.deepEqual(sourced.result.structuredContent.routes.routes, ['handoff_draft', 'handoff_brief'])
  assert.deepEqual(sourced.result.structuredContent.routes.unsourced, ['ai_text'])
  // Only a rule that bans AI-written text closes the draft; with no AI text rule recorded the member still gets one.
  const noAiRule = await app.mcp(token, 'stump.venues.rules', { action: 'set', venue_id: journalist.result.structuredContent.id, rules: { ai_text: null } })
  assert.deepEqual(noAiRule.result.structuredContent.routes.routes, ['handoff_draft', 'handoff_brief'])

  const limit = await app.action('owner', 'stump.venues.fit', { action: 'set_limit', venue_id: subreddit.id, limit: { posts: 1, per: 'week' } })
  assert.deepEqual(limit.body.result.venue.shared_limit, { posts: 1, per: 'week', text: null })

  await app.action('owner', 'stump.venues.members', { action: 'add', venue_id: subreddit.id, person_id: owner.id, handle: 'u/synthetic-owner', joined_on: '2025-01-01', karma: 40 })
  const below = (await app.action('owner', 'stump.venues.members', { action: 'eligibility', venue_id: subreddit.id, person_id: owner.id })).body.result
  assert.equal(below.eligible, false); assert.deepEqual(below.unmet.map(gate => [gate.gate, gate.need]), [['karma', 100]])
  const email = app.email('poster')
  const poster = (await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Poster', role: 'poster', connection: 'friend' })).body.result
  assert.equal(await app.signIn('poster', email), 303)
  const taken = await app.action('poster', 'stump.venues.members', { action: 'apply', venue_id: subreddit.id, person_id: poster.id, handle: 'U/Synthetic-Owner' })
  assert.equal(taken.body.code, 'handle_taken'); assert.equal(taken.body.person_id, owner.id)
  await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: subreddit.id, rules: { gates: { value: { approval: true }, source_url: source, read_at: '2026-10-29' } } })
  const applied = (await app.action('poster', 'stump.venues.members', { action: 'apply', venue_id: subreddit.id, handle: 'u/synthetic-poster' })).body.result.application
  assert.equal(applied.state, 'applied')
  assert.equal((await app.action('poster', 'stump.venues.members', { action: 'approve_application', application_id: applied.id })).body.code, 'forbidden')
  const approved = (await app.action('owner', 'stump.venues.members', { action: 'approve_application', application_id: applied.id })).body.result
  assert.equal(approved.application.state, 'approved'); assert.equal(approved.eligibility.eligible, true)
})

const run = createHash('sha256').update(String(process.pid)).digest('hex').slice(0, 6)
const list = (status = 'candidate') => `---
date: "2026-10-19"
---
## Synthwell

### reddit-s${run}-1 — r/s${run} weekly thread
- seed: Synthwell
- platform: Reddit
- status: ready
- priority: high
- post_type: comment
- human_written_required: true
- rules_urls: ["https://www.reddit.com/r/s${run}/wiki/rules"]
- evidence_urls: []
- sources: []
- seeds: []
- venue_id: reddit-s${run}

#### Draft

\`\`\`
Synthetic draft: recurring bookings for small clinics.
\`\`\`

## Venue directory

### reddit-s${run} — r/s${run}
- url: https://www.reddit.com/r/s${run}/
- platform: Reddit
- status: ready
- rules_urls: ["https://www.reddit.com/r/s${run}/wiki/rules"]
- shared_limit: One comment per weekly thread
- seeds: ["Synthwell"]

### forum-s${run} — Synthetic Builders ${run}
- url: https://forum-s${run}.example/
- status: ${status}
- rules_urls: ["https://forum-s${run}.example/rules"]
- seeds: ["Synthwell", "Ledgerly"]

### broken-s${run} — Broken
- url: not a url
- status: ready

## Not recommended

### Synthetic Spam ${run}
- url: https://spam-s${run}.example/
- reason: Bans self-promotion.
- alternative: The builders forum.
`
const csv = `venue_id,name,url,platform,status,shared_limit,seeds,human_written_required,rules_urls,reason,alternative,entry_id,product,draft
reddit-s${run},r/s${run},https://www.reddit.com/r/s${run}/,Reddit,ready,One comment per weekly thread,Synthwell,true,https://www.reddit.com/r/s${run}/wiki/rules,,,reddit-s${run}-1,Synthwell,"Synthetic draft: recurring bookings for small clinics."
forum-s${run},Synthetic Builders ${run},https://forum-s${run}.example/,,candidate,,Synthwell;Ledgerly,false,https://forum-s${run}.example/rules,,,,,
broken-s${run},Broken,not a url,,ready,,,false,,,,,,
,Synthetic Spam ${run},https://spam-s${run}.example/,,,,,false,,Bans self-promotion.,The builders forum.,,,
`

async function door(verb, source, body, destination = app) {
  const response = await destination.request('owner', `/api/operator/import/${verb}?source=${source}`, { method: 'POST', body: JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
async function plan(source, text, destination = app) {
  const bytes = Buffer.from(text), sha = value => createHash('sha256').update(value).digest('hex')
  const upload = await door('uploads', source, { name: `synthetic.${source === 'venues-csv' ? 'csv' : 'md'}`, bundleSha256: sha(bytes), totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: sha(bytes), base64: bytes.toString('base64') }, destination)
  assert.equal(upload.status, 200, JSON.stringify(upload.body))
  return door('plan', source, { uploadId: upload.body.uploadId }, destination)
}
async function apply(source, planned, destination = app) {
  for (let round = 0; round < 50; round++) {
    const answer = await door('apply', source, { planId: planned.planId, reviewedFingerprint: planned.fingerprint }, destination)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    if (answer.body.job.state === 'completed') return answer.body.job
  }
  assert.fail('the import did not complete')
}
const ours = async () => (await manage('owner', { action: 'list', include_excluded: true, q: run })).body.result.items

test('a venue list imports from Markdown and CSV: a dry run, apply, a rerun that changes nothing, a named conflict and Undo', async () => {
  await app.owner()
  const first = await plan('outreach-md', list())
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual([first.body.summary.venues, first.body.summary.entries, first.body.summary.excluded], [2, 1, 1])
  assert.equal(first.body.rejected.length, 1); assert.match(first.body.rejected[0].reason, /broken-s/)
  assert.equal((await ours()).length, 0, 'a dry run writes nothing')
  const elsewhere = await app.request('owner', '/api/operator/import/plan?source=outreach-md', { method: 'POST', body: '{}', headers: { origin: 'https://elsewhere.example' } })
  assert.equal(elsewhere.status, 403)
  await apply('outreach-md', first.body)

  const venues = await ours(), reddit = venues.find(venue => venue.name === `r/s${run}`), forum = venues.find(venue => venue.kind === 'forum' && venue.status !== 'excluded')
  const spam = venues.find(venue => venue.status === 'excluded')
  assert.equal(reddit.rules.ai_text.value, 'banned'); assert.equal(reddit.rules.ai_text.sourced, true)
  assert.deepEqual([reddit.shared_limit.posts, reddit.shared_limit.per], [1, 'week'])
  assert.deepEqual(spam.excluded, { reason: 'Bans self-promotion.', alternative: 'The builders forum.' })
  const review = venue => app.action('owner', 'stump.venues.rules', { action: 'review', venue_id: venue.id })
  const forumSource = `https://forum-s${run}.example/rules`
  assert.deepEqual((await review(forum)).body.result.pages.map(page => page.source_url), [forumSource])
  assert.deepEqual((await review(reddit)).body.result.pages.map(page => page.source_url), [`https://www.reddit.com/r/s${run}/wiki/rules`])
  const items = (await manage('owner', { action: 'get', venue_id: reddit.id })).body.result.items
  assert.equal(items.length, 1); assert.equal(items[0].state, 'draft'); assert.equal(items[0].product_id, reddit.products[0].product_id)
  // A shared venue: one record, read the same from both products.
  assert.equal(forum.products.length, 2)
  await manage('owner', { action: 'update', venue_id: forum.id, audience: 'Synthetic builders' })
  for (const product of forum.products) {
    const seen = (await manage('owner', { action: 'list', product_id: product.product_id, q: `forum-s${run}` })).body.result.items
    assert.deepEqual(seen.map(venue => [venue.id, venue.audience]), [[forum.id, 'Synthetic builders']])
  }
  // A rule that keeps self-promotion to its thread holds the draft aimed outside it, and the change is in its history.
  await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: reddit.id, rules: { self_promotion: { value: 'thread', source_url: source, read_at: '2026-10-29' } } })
  const held = (await manage('owner', { action: 'get', venue_id: reddit.id })).body.result.items[0]
  assert.equal(held.state, 'held'); assert.equal(held.hold.rule, 'self_promotion'); assert.ok(held.history.length >= 2)

  // The same file again is the applied import itself: applying it changes nothing.
  const rerun = await plan('outreach-md', list())
  assert.deepEqual([rerun.body.summary.created, rerun.body.summary.updated, rerun.body.planId, rerun.body.applied], [0, 0, first.body.planId, true])
  await apply('outreach-md', rerun.body)
  // A changed row names its fields; the venue edited here is a conflict and keeps its edit.
  const changed = await plan('outreach-md', list('ready'))
  const conflict = changed.body.changes.find(change => change.id === forum.id)
  assert.ok(conflict?.conflict, JSON.stringify(changed.body.changes))
  assert.ok(conflict.fields.some(field => field.field === 'status' && field.before === 'candidate' && field.after === 'ready'), JSON.stringify(conflict))
  await apply('outreach-md', changed.body)
  assert.equal((await manage('owner', { action: 'get', venue_id: forum.id })).body.result.status, 'candidate', 'the edited venue keeps its edit')

  const under = await door('undo', 'outreach-md', { planId: first.body.planId })
  assert.deepEqual([under.status, under.body.error, under.body.details?.planId], [409, 'import_superseded', changed.body.planId])
  assert.equal((await door('undo', 'outreach-md', { planId: changed.body.planId })).status, 200)
  const campaignProduct = reddit.products[0].product_id
  const campaign = await app.action('owner', 'stump.calendar.plan', { action: 'campaign_create', name: 'Venue outreach',
    product_id: campaignProduct, goal: 'Review community interest', starts_on: '2026-12-01', ends_on: '2026-12-31', utm_campaign: 'venue-outreach' })
  assert.equal(campaign.status, 200)
  const undone = await door('undo', 'outreach-md', { planId: first.body.planId })
  assert.equal(undone.body.job.state, 'undone')
  assert.ok(undone.body.kept.some(item => item.kind === 'product' && item.id === campaignProduct))
  assert.equal((await app.action('owner', 'stump.calendar.plan', { action: 'campaign_get', campaign_id: campaign.body.result.id })).status, 200)
  const kept = undone.body.kept.filter(item => item.kind === 'venue').map(item => item.id).sort()
  assert.deepEqual((await ours()).map(venue => venue.id).sort(), kept)
  assert.ok(kept.includes(forum.id) && kept.includes(reddit.id) && !kept.includes(spam.id))
  assert.deepEqual((await review(forum)).body.result.pages.map(page => page.source_url), [forumSource], 'Undo retains an edited venue and its imported rule pages')
  // The same list again after that Undo: what it kept stays as it is, and the rest comes back.
  const again = await plan('outreach-md', list('ready'))
  assert.equal(again.status, 200, JSON.stringify(again.body))
  await apply('outreach-md', again.body)
  const back = await ours()
  assert.deepEqual(back.filter(venue => kept.includes(venue.id)).map(venue => venue.status).sort(), ['candidate', 'ready'])
  assert.ok(back.some(venue => venue.status === 'excluded' && venue.name === spam.name))
  assert.deepEqual((await manage('owner', { action: 'get', venue_id: reddit.id })).body.result.items.map(item => [item.id, item.state]), [[held.id, 'held']])
  assert.equal((await door('undo', 'outreach-md', { planId: again.body.planId })).body.job.state, 'undone')

  const fromCsv = await plan('venues-csv', csv)
  assert.deepEqual([fromCsv.body.summary.venues, fromCsv.body.summary.entries, fromCsv.body.summary.excluded], [2, 1, 1])
  await apply('venues-csv', fromCsv.body)
  assert.deepEqual((await ours()).map(venue => [venue.name, venue.kind, venue.status]).sort(), venues.map(venue => [venue.name, venue.kind, venue.status]).sort())
  assert.deepEqual((await review(forum)).body.result.pages.map(page => page.source_url), [forumSource])
})

test('rule pages follow the company schedule and each observed change opens one editor review', async t => {
  let text = 'Members may share links.', theme = 'old theme', status = 200, reads = 0
  const url = 'https://community.example.test/rules'
  const site = await stump({ edge(request) {
    if (request.url !== url) return null
    reads++
    return new Response(`<main><nav>${theme}</nav><article><p>Community rules</p></article><article><p>${text}</p></article></main>`, { status, headers: { 'content-type': 'text/html' } })
  } })
  t.after(() => site.stop())
  const owner = await site.owner()
  assert.equal((await site.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await site.json('owner', '/app/api/agent-credentials', { name: 'Rule review agent' })).body
  const ok = async request => {
    const { status, body } = await request
    assert.equal(status, 200, JSON.stringify(body))
    return body.result
  }
  const tool = 'stump.venues.rules'
  const act = (action, args = {}, who = 'owner') => site.action(who, tool, { action, ...args })
  const viaMcp = async (action, args) => {
    const answer = await site.mcp(token, tool, { action, ...args })
    assert.equal(answer.error, null, JSON.stringify(answer.error))
    return answer.result.structuredContent
  }
  const venue = await ok(site.action('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', name: 'Fixture community', url: 'https://community.example.test/' }))
  const venue_id = venue.id
  const today = new Date().toISOString().slice(0, 10)
  const saved = { links: { value: 'allowed', source_url: url, read_at: '2020-01-01' },
    posting: { value: 'members_only', source_url: url, read_at: today } }
  await ok(act('set', { venue_id, rules: saved }))
  const readVenue = () => ok(site.action('owner', 'stump.venues.manage', { action: 'get', venue_id }))
  const schedule = { check_every_hours: 2, max_rule_age_days: 7 }
  assert.deepEqual(await ok(act('set_check_schedule', schedule)), schedule)
  const review = () => ok(act('review', { venue_id }))
  assert.deepEqual((await review()).stale_rules, ['links'])
  assert.equal((await act('review', { venue_id }, 'signed-out')).status, 401)

  const hour = 60 * 60 * 1000, start = Date.now() - 12 * hour
  const poll = async time => {
    assert.equal((await site.scheduled(time)).outcome, 'ok')
  }
  await poll(start)
  assert.equal(reads, 1, 'two rules citing one page make one request')
  assert.deepEqual((await review()).changes, [], 'the first read establishes the baseline')
  await poll(start + hour)
  assert.equal(reads, 1, 'the scheduler waits for the company interval')
  theme = 'new theme'
  await poll(start + 2 * hour)
  assert.equal(reads, 2)
  assert.deepEqual((await review()).changes, [], 'navigation changes leave the rules unchanged')

  text = 'Members must leave links out.'
  await Promise.all([poll(start + 4 * hour), poll(start + 4 * hour)])
  const first = await viaMcp('review', { venue_id })
  assert.equal(first.changes.length, 1)
  const [change] = first.changes
  assert.deepEqual([change.owner_id, change.source_url, change.before_text, change.after_text],
    [owner.id, url, 'Community rules\nMembers may share links.', 'Community rules\nMembers must leave links out.'])
  await poll(start + 6 * hour)
  assert.deepEqual((await review()).changes, [change], 'another scheduled check keeps the same task')
  assert.deepEqual((await viaMcp('check_page', { venue_id, source_url: url })).changes, [change])
  assert.equal((await readVenue()).rules.links.value, 'allowed', 'polls leave saved rules alone')

  const email = site.email('rule-viewer')
  await ok(site.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Rule viewer', role: 'viewer', connection: 'employee' }))
  assert.equal(await site.signIn('viewer', email), 303)
  assert.equal((await ok(act('review', { venue_id }, 'viewer'))).changes.length, 1)
  assert.equal((await act('accept_change', { venue_id, review_id: change.id }, 'viewer')).body.code, 'forbidden')
  assert.equal((await act('set_check_schedule', schedule, 'viewer')).body.code, 'forbidden')
  assert.equal((await readVenue()).rules.links.value, 'allowed')

  const checkedAt = (await review()).pages[0].succeeded_at
  status = 503
  const failed = await ok(act('check_page', { venue_id, source_url: url }))
  assert.match(failed.pages[0].error, /HTTP 503/)
  assert.equal(failed.pages[0].succeeded_at, checkedAt, 'a failure retains the last successful check')
  assert.deepEqual(failed.changes, [change])
  assert.equal((await readVenue()).rules.links.value, 'allowed')

  const draft = await ok(site.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', person_id: owner.id, venue_id, text: 'Hello, clinic builders.' }))
  const ready = args => site.action('owner', 'stump.drafts.revise', { action: 'mark_ready', item_id: draft.id, ...args })
  const warningCodes = ['venue_rules_stale', 'venue_rule_check_failed', 'venue_rule_change_pending']
  assert.deepEqual(draft.flags.filter(flag => flag.venue_id === venue_id).map(flag => flag.code), warningCodes)
  const readiness = await ready()
  assert.equal(readiness.body.code, 'checks_failed')
  assert.deepEqual(readiness.body.codes, warningCodes)
  const agentReadiness = await site.mcp(token, 'stump.drafts.revise', { action: 'mark_ready', item_id: draft.id })
  assert.equal(agentReadiness.error?.code, 'checks_failed')
  assert.equal((await ok(site.action('owner', 'stump.drafts.revise', { action: 'get', item_id: draft.id }))).state, 'draft')
  assert.equal((await ok(ready({ acknowledge_rule_warnings: true }))).state, 'ready')

  status = 200
  const recovery = await ok(act('check_page', { venue_id, source_url: url }))
  assert.equal(recovery.pages[0].error, null)
  assert.deepEqual(recovery.changes, [change], 'recovering the same text opens no new task')
  const edited = await viaMcp('accept_change', { venue_id, review_id: change.id, rules: { links: { ...saved.links, value: 'banned' } } })
  assert.deepEqual([edited.venue.rules.links.value, edited.venue.rules.links.read_at], ['banned', today])
  assert.deepEqual((await review()).stale_rules, [])
  assert.deepEqual((await review()).changes, [])
  assert.deepEqual((await ok(act('check_page', { venue_id, source_url: url }))).changes, [], 'a poll cannot reopen a reviewed change')
  assert.equal((await act('accept_change', { venue_id, review_id: change.id })).body.code, 'conflict')

  await ok(act('set', { venue_id, rules: { links: { ...saved.links, value: 'banned' } } }))
  text = 'Members may share their own links again.'
  const next = await ok(act('check_page', { venue_id, source_url: url }))
  assert.equal(next.changes.length, 1)
  assert.notEqual(next.changes[0].id, change.id)
  assert.equal(next.changes[0].before_text, change.after_text)
  text = 'Members may share links in their weekly thread.'
  const latest = (await ok(act('check_page', { venue_id, source_url: url }))).changes
  assert.equal(latest.length, 2, 'a new change keeps the earlier unreviewed task visible')
  assert.deepEqual(latest[0], next.changes[0])
  assert.equal(latest[1].before_text, latest[0].after_text)
  assert.deepEqual(latest.map(change => change.can_accept), [true, false])
  const outOfOrder = await act('accept_change', { venue_id, review_id: latest[1].id })
  assert.deepEqual([outOfOrder.body.code, outOfOrder.body.first_pending_id], ['conflict', latest[0].id])
  const other = await ok(site.action('owner', 'stump.venues.manage', { action: 'create', kind: 'forum', name: 'Another community', url: 'https://another.example.test/' }))
  assert.equal((await act('accept_change', { venue_id: other.id, review_id: latest[0].id })).body.code, 'conflict')
  assert.equal((await app.action('owner', tool, { action: 'review', venue_id })).body.code, 'not_found')
  await ok(act('accept_change', { venue_id, review_id: latest[0].id }))
  const pending = await review()
  assert.deepEqual(pending.stale_rules, ['links'], 'reviewing an old snapshot keeps the stale warning')
  assert.deepEqual(pending.changes, [{ ...latest[1], can_accept: true }])
  await viaMcp('accept_change', { venue_id, review_id: latest[1].id })
  assert.deepEqual((await review()).stale_rules, [])
  assert.deepEqual((await review()).changes, [])
  assert.equal((await readVenue()).rules.links.value, 'banned', 'confirming a review without edits keeps the saved rule')
})

test('Undo keeps a fit override and the product linked by an editor after importing a venue', async () => {
  await app.owner()
  const text = csv.replaceAll(run, `${run}-fit`).replaceAll('Synthwell', 'Fit Clinics').replaceAll('Ledgerly', 'Fit Ledger')
  const planned = await plan('venues-csv', text)
  assert.equal(planned.status, 200, JSON.stringify(planned.body))
  await apply('venues-csv', planned.body)
  const venues = (await manage('owner', { action: 'list', q: `${run}-fit` })).body.result.items
  const reddit = venues.find(venue => venue.kind === 'subreddit')
  const forum = venues.find(venue => venue.kind === 'forum')
  const product = forum.products.find(link => link.name === 'Fit Ledger')
  const linked = await manage('owner', { action: 'update', venue_id: reddit.id,
    products: [...reddit.products.map(({ product_id }) => ({ product_id })), { product_id: product.product_id, fit: 81 }] })
  assert.equal(linked.status, 200, JSON.stringify(linked.body))
  const reason = 'The new product serves this community.'
  const edited = await app.action('owner', 'stump.venues.fit', {
    action: 'set_override', venue_id: reddit.id, product_id: product.product_id, score: 89, reason,
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.body))

  const undone = await door('undo', 'venues-csv', { planId: planned.body.planId })
  assert.equal(undone.body.job.state, 'undone')
  assert.equal((await manage('owner', { action: 'get', venue_id: forum.id })).status, 404)
  const retained = (await manage('owner', { action: 'get', venue_id: reddit.id })).body.result
  const fit = retained.products.find(link => link.product_id === product.product_id)
  assert.deepEqual([fit.name, fit.fit, fit.ranking.score, fit.ranking.override.reason], ['Fit Ledger', 81, 89, reason])
})

test('venue fit ranks by priority and product, explains the scores, and clears an override against live weights', async () => {
  const owner = await app.owner()
  const ok = async promise => { const answer = await promise; assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  const act = (tool, args, who = 'owner') => app.action(who, `stump.${tool}`, args)
  const fit = (args, who) => act('venues.fit', args, who)
  const makeProduct = (name, audience) => ok(act('brand.manage', { action: 'product_create', name, audience }))
  const clinics = await makeProduct('Clinic Desktop', 'Clinics, nurses and managers')
  const scheduling = await makeProduct('Scheduling Desk', 'Scheduling')
  const products = [{ product_id: clinics.id }, { product_id: scheduling.id }]
  const makeVenue = (path, name, audience, priority, linked = products) =>
    ok(manage('owner', { action: 'create', kind: 'forum', name: `Venue fit ${name}`, url: `${fitHost}/${path}`, audience, priority, products: linked }))
  const a = await makeVenue('alpha', 'Zebra', 'Clinics nurses managers', 'high')
  const b = await makeVenue('beta', 'Atlas', 'Clinics scheduling', 'high')
  const top = await makeVenue('top', 'Top', 'Designers', 'top', [products[0]])
  const setRules = (venue, rules) => ok(act('venues.rules', { action: 'set', venue_id: venue.id, rules }))
  await setRules(top, { ai_text: { value: 'banned' } })
  await ok(act('team.manage', { action: 'update', person_id: owner.id, connection: 'founder' }))
  async function post(venue, text) {
    await ok(act('venues.members', { action: 'add', venue_id: venue.id, person_id: owner.id, handle: 'clinic-owner' }))
    const handoff = await ok(act('handoffs.prepare', { action: 'prepare', venue_id: venue.id, person_id: owner.id,
      product_id: clinics.id, due_at: new Date(Date.now() + 86_400_000).toISOString(), lapse: 'expire' }))
    return ok(act('handoffs.check_link', { action: 'record', handoff_id: handoff.id, url: `${venue.url}/post`, own_words: text }))
  }
  const removed = await post(a, 'Here are three ways to organise the waiting room.')
  await ok(act('ledger.correct', { action: 'mark_removed', entry_id: removed.ledger_id, reason: 'Moderators took the post down.' }))
  await post(b, 'This is how we keep the phone line free during the afternoon.')
  await setRules(b, { posting: { value: 'company_account' } })
  const watch = (name, product, feed) => ok(act('watches.manage', { action: 'create', name, product_ids: [product.id],
    terms: { any: ['clinic operations'] }, sources: [{ kind: 'rss', url: `${fitFeeds}/${feed}.xml` }] }))
  await watch('Clinic discussions', clinics, 'clinics')
  await watch('Clinic discussions mirror', clinics, 'clinics')
  await watch('Scheduling discussions', scheduling, 'scheduling')
  const list = product => ok(manage('owner', { action: 'list', product_id: product.id, q: 'Venue fit' }))
  const rank = (venue, product = clinics) => venue.products.find(link => link.product_id === product.id).ranking
  const scores = (result, product = clinics) => result.items.map(venue => [venue.id, rank(venue, product).score])

  const initial = await list(clinics)
  assert.deepEqual(scores(initial), [[top.id, 22.5], [a.id, 62.5], [b.id, 58.33]])
  assert.deepEqual(scores(await list(scheduling), scheduling), [[b.id, 67.5], [a.id, 30]])
  assert.deepEqual(rank(initial.items[1]).factors.map(({ factor, score, weight, contribution }) => [factor, score, weight, contribution]), [
    ['audience_match', 100, 1, 25], ['allowed_route', 70, 1, 17.5], ['past_reception', 0, 1, 0], ['recent_findings', 80, 1, 20],
  ])

  assert.equal((await app.json('owner', '/agents/api/policy', { document: autonomous }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Venue ranking agent' })).body
  const mcp = async (tool, args) => {
    const answer = await app.mcp(token, `stump.${tool}`, args)
    assert.equal(answer.error, null, JSON.stringify(answer.error))
    return answer.result.structuredContent
  }
  const target = { venue_id: a.id, product_id: clinics.id }
  const override = { action: 'set_override', ...target, score: 95, reason: 'The forum invited us to its next discussion.' }
  assert.equal((await fit({ ...override, reason: '  ' })).body.field, 'reason')
  assert.equal((await fit({ ...override, product_id: 'unlinked-product' })).body.code, 'not_found')
  const edited = await mcp('venues.fit', override)
  assert.deepEqual(rank(edited).override, { score: 95, reason: override.reason, person_id: owner.id,
    agent_id: rank(edited).override.agent_id, display_name: owner.display_name, at: rank(edited).override.at })
  assert.ok(rank(edited).override.agent_id && Number.isFinite(Date.parse(rank(edited).override.at)))
  assert.equal(rank(edited).computed_score, 62.5)
  assert.equal(rank(await ok(manage('owner', { action: 'update', venue_id: a.id, products }))).override.score, 95)

  const settings = await ok(fit({ action: 'weights' }))
  const weights = { ...settings.weights, allowed_route: 3 }
  assert.equal((await fit({ action: 'set_weights', weights: Object.fromEntries(Object.keys(weights).map(key => [key, 0])) })).body.field, 'weights')
  const viewer = app.email('fit-viewer')
  await ok(act('team.manage', { action: 'invite', email: viewer, display_name: 'Fit viewer', connection: 'employee', role: 'viewer' }))
  assert.equal(await app.signIn('fit-viewer', viewer), 303)
  assert.equal((await fit({ action: 'clear_override', ...target }, 'fit-viewer')).body.code, 'forbidden')
  assert.equal((await fit({ action: 'set_weights', weights }, 'fit-viewer')).body.code, 'forbidden')
  await ok(fit({ action: 'set_weights', weights, expected_revision: settings.revision }))
  assert.deepEqual(await mcp('venues.fit', { action: 'weights' }), { weights, revision: settings.revision + 1 })

  const overridden = await mcp('venues.manage', { action: 'list', product_id: clinics.id, q: 'Venue fit' })
  assert.deepEqual(scores(overridden), [[top.id, 28.33], [a.id, 95], [b.id, 72.22]])
  assert.equal(rank(overridden.items[1]).computed_score, 65)
  assert.equal(rank(overridden.items[1]).factors.find(factor => factor.factor === 'allowed_route').contribution, 35)
  const cleared = await ok(fit({ action: 'clear_override', ...target }))
  assert.deepEqual([rank(cleared).score, rank(cleared).override], [65, null])
  assert.deepEqual(scores(await list(clinics)), [[top.id, 28.33], [b.id, 72.22], [a.id, 65]])
  assert.deepEqual(scores(await list(scheduling), scheduling), [[b.id, 78.33], [a.id, 43.33]])
  await ok(fit({ action: 'set_weights', weights: settings.weights }))

  const network = await makeVenue('boards', 'Network', null, 'top')
  const clinicBoard = await makeVenue('boards?board=clinic', 'Clinic board', null, 'low')
  const staffBoard = await makeVenue('boards?board=staff', 'Staff board', null, 'low')
  const boards = await ok(act('watches.manage', { action: 'create', name: 'Boards', product_ids: [clinics.id],
    terms: { any: ['clinic operations'] }, sources: [{ kind: 'rss', url: `${fitHost}/boards` }] }))
  const { items } = await ok(act('findings.work', { action: 'list', watch_id: boards.id }))
  assert.deepEqual(Object.fromEntries(items.map(finding => [new URL(finding.url).searchParams.get('board'), finding.venue?.id])), {
    clinic: clinicBoard.id, staff: staffBoard.id, unregistered: network.id,
  })
  const ranked = await list(clinics)
  for (const { id } of [network, clinicBoard, staffBoard]) {
    assert.equal(rank(ranked.items.find(venue => venue.id === id)).factors.find(factor => factor.factor === 'recent_findings').score, 20)
  }
})

test('the venue export imports categories and exclusions, and keeps existing venues intact', async t => {
  await app.owner()
  const url = 'https://synthetic-stump-territory.example/news'
  const sourceList = category => `name,url,kind,status,priority,category
=Grounds Notes,${url},newsletter,ready,high,${category}
`
  const first = await plan('venues-csv', sourceList(`"'East, Portland"`))
  assert.equal(first.status, 200, JSON.stringify(first.body))
  await apply('venues-csv', first.body)
  const listed = (await manage('owner', { action: 'list', q: 'east, portland' })).body.result.items
  assert.equal(listed.length, 1)
  const [venue] = listed
  assert.equal(venue.category, "'East, Portland")
  const next = await plan('venues-csv', sourceList('Westside'))
  assert.ok(next.body.changes.find(change => change.id === venue.id)?.fields.some(field =>
    field.field === 'category' && field.before === "'East, Portland" && field.after === 'Westside'))
  const invalid = await plan('venues-csv', sourceList('x'.repeat(81)))
  assert.ok(invalid.body.rejected.some(row => row.reason.includes('category exceeds 80 characters')))

  const created = await manage('owner', { action: 'create', name: 'Area Reporter', kind: 'journalist', status: 'editorial', publication: 'Area News' })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const exclusion = await manage('owner', { action: 'exclude', venue_id: venue.id, reason: 'No pitches', alternative: 'Area Reporter' })
  assert.equal(exclusion.status, 200, JSON.stringify(exclusion.body))
  const journalist = created.body.result, excluded = exclusion.body.result
  const product = (await app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'Paper Keel' })).body.result
  const market = (await manage('owner', { action: 'create', kind: 'directory', name: 'Elm Wharf Market', status: 'hold',
    url: 'https://wharf.example/hall/7', products: [{ product_id: product.id }], why: 'Choice for quiet repairs', notes: 'Private notes' })).body.result
  const choice = await app.action('owner', 'stump.venues.fit', { action: 'set_override', venue_id: market.id,
    product_id: product.id, score: 96, reason: 'Invited to the winter hall' })
  assert.equal(choice.status, 200)
  const rules = await app.action('owner', 'stump.venues.rules', { action: 'set', venue_id: market.id,
    rules: { self_promotion: { value: 'banned', source_url: market.url + '/rules', read_at: '2026-12-22' } } })
  const banned = rules.body.result.venue
  const file = venuesCsv([excluded, journalist, banned])
  assert.match(file, /"'=Grounds Notes"/)
  assert.doesNotMatch(file, /Choice for quiet repairs|winter hall|Private notes|hall\/7\/rules/)
  const kept = await plan('venues-csv', file)
  assert.ok(kept.body.existing.some(row => row.id === venue.id))
  assert.ok(kept.body.existing.some(row => row.id === journalist.id))
  assert.ok(kept.body.existing.some(row => row.id === market.id))

  const destination = await stump()
  t.after(() => destination.stop())
  await destination.owner()
  const listAtDestination = async q => {
    const found = await destination.action('owner', 'stump.venues.manage', { action: 'list', q, include_excluded: true })
    assert.equal(found.status, 200, JSON.stringify(found.body))
    return found.body.result.items
  }
  assert.deepEqual(await listAtDestination(), [], 'a separate installation starts empty')
  const portable = await plan('venues-csv', file, destination)
  assert.equal(portable.status, 200, JSON.stringify(portable.body))
  assert.deepEqual(portable.body.rejected, [])
  await apply('venues-csv', portable.body, destination)
  const [restored] = await listAtDestination('east, portland')
  assert.deepEqual(
    [restored.name, restored.kind, restored.status, restored.priority, restored.category, restored.excluded],
    [excluded.name, excluded.kind, excluded.status, excluded.priority, excluded.category, excluded.excluded],
  )
  const [reporter] = await listAtDestination('Area Reporter')
  assert.deepEqual([reporter.kind, reporter.status, reporter.url], ['journalist', 'editorial', null])
  const [directory] = await listAtDestination('/hall/7')
  assert.notEqual(directory.id, market.id)
  assert.deepEqual([directory.url, directory.status, directory.excluded, directory.why, directory.notes, directory.rules.self_promotion, directory.products],
    [market.url, 'hold', null, null, null, null, []])
  const retained = (await manage('owner', { action: 'get', venue_id: market.id })).body.result
  assert.deepEqual([retained.why, retained.notes, retained.rules], [market.why, market.notes, banned.rules])
  assert.deepEqual(retained.products[0].ranking.override, choice.body.result.products[0].ranking.override)
})
