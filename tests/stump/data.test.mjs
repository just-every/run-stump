import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { canonicalJson, sha256 } from '@runeditrun/rer/modules/portability'
import { ArchiveVerifier, ContentVerifier, makePart } from '@runeditrun/rer/modules/portability/format'
import { journal, sourceIdentity } from '@runeditrun/rer/modules/portability/journal'
import { commandAdapter } from '../../scripts/installer/local.mjs'
import archivePolicy from '../../scripts/stump/archive-policy.mjs'
import { refusesOlderBackup } from '../../scripts/stump/later-backup.mjs'
import { installation } from './paired.mjs'
import { turnImports } from '../../src/modules/owner-claim/import-switch.mjs'
import { accessToken, autonomousPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump, wallTime } from './instance.mjs'

// Switching from Buffer through the import door, and erasing an engager. The network edge answers
// Hacker News search (Algolia's published shape) with stories by the engager and by someone else.
const at = (day, hour) => Math.floor(Date.UTC(2026, 9, day, hour) / 1000)
const next = Math.floor(Date.now() / 1000) + 30 * 86_400
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), reads = []
async function outbound(request) {
  const url = new URL(request.url)
  // Buffer's picture storage serves one file, another at the second time of asking, a third by way of an http address, and refuses the rest.
  if (url.host === 'buffer-media.example.test') reads.push(url.href)
  if (url.pathname === '/slow.png' && reads.filter(href => href === url.href).length === 1) return new Response('Busy', { status: 503 })
  if (url.pathname === '/slow.png') return new Response(PICTURE)
  if (url.pathname === '/plain.png') return new Response(null, { status: 302, headers: { location: 'http://buffer-media.example.test/hall.png' } })
  if (url.host === 'buffer-media.example.test') return url.pathname === '/hall.png' ? new Response(PICTURE, { headers: { 'content-type': 'application/octet-stream' } }) : new Response('AccessDenied', { status: 403 })
  if (url.origin !== 'https://hn.algolia.com') return null
  const hit = (id, author) => ({ objectID: String(id), author, title: `Synthwell recurring bookings ${id}`, url: `https://example.test/hn/${id}`, points: 3, num_comments: 0,
    story_text: '<p>synthwell recurring bookings</p>', comment_text: null, story_id: null, story_title: null, story_url: null, created_at_i: Math.floor(Date.now() / 1000) - 600, _tags: ['story'] })
  return Response.json({ hits: [hit(1, 'synthetic-alice'), hit(2, 'synthetic-bob')], nbHits: 2, page: 0, nbPages: 1, hitsPerPage: 1000 })
}

let app, folder
before(async () => { app = await stump({ edge: outbound, restartable: true }); folder = await mkdtemp(join(tmpdir(), 'stump-archives-')) })
after(async () => { await app?.stop(); if (folder) await rm(folder, { recursive: true }) })
// The tables that hold an erasure or a stop, by name as an archive lists them.
const KEPT = ['agent_door_agents', 'agent_door_standing_approvals', 'agent_door_state', 'bs_settings', 'ik_door_revoked_keys', 'ik_door_settings', 'stump_accounts', 'stump_blocked_authors',
  'stump_changelog_feeds', 'stump_claims', 'stump_erased_authors', 'stump_items', 'stump_notice_people', 'stump_pause', 'stump_people', 'stump_venues', 'stump_watches']
/** What a backup made now says of the erasures and stops so far, in the archive `rer export` writes: its marks of the erasures and the rows both left. */
async function archived(name, marks = {}) {
  const source = await sourceIdentity(app.db), { epoch } = await app.db.prepare('SELECT epoch FROM rer_portability_state').first(), path = join(folder, name + '.rer'), tables = [], items = []
  for (const table of KEPT) {
    const secret = archivePolicy.secretColumns[table] ?? [], { sql } = await app.db.prepare('SELECT sql FROM sqlite_master WHERE name=?').bind(table).first()
    const columns = (await app.db.prepare('SELECT name,type,"notnull",pk FROM pragma_table_info(?)').bind(table).all()).results
    const rows = (await app.db.prepare(`SELECT * FROM ${table} ORDER BY ${columns.filter(column => column.pk).map(column => column.name)}`).all()).results
    tables.push({ name: table, sql, columns, dependencies: [], count: rows.length, rowidAlias: null })
    items.push(...rows.map((row, index) => ({ kind: 'row', table, index, row: Object.fromEntries(Object.entries(archivePolicy.exportRow(table, row)).filter(([column]) => !secret.includes(column))) })))
  }
  const manifest = { kind: 'manifest', format: 'runeditrun-portability', version: 2, product: archivePolicy.product, sourceIdentity: source, exportedAt: new Date().toISOString(), epoch,
    journal: await journal(app.db, source), partCount: items.length ? 1 : 0, schema: await sha256(canonicalJson(tables.map(({ name, sql }) => ({ name, sql })))), tables,
    objects: [], payloads: [], excludedColumns: { stump_accounts: archivePolicy.secretColumns.stump_accounts }, requiredConfiguration: [], ...marks }
  const parts = items.length ? [await makePart(0, items)] : [], content = new ContentVerifier(manifest), whole = new ArchiveVerifier(manifest)
  for (const part of parts) { whole.add(part); for (const item of part.items) content.add(item) }
  await writeFile(path, [manifest, ...parts, { kind: 'closing', partCount: parts.length, contentHash: content.digest(), archiveHash: whole.digest() }].map(record => JSON.stringify(record) + '\n').join(''))
  return path
}

const bundle = {
  format: 'buffer-api-v1',
  profiles: [{ id: 'p-x', service: 'twitter', service_username: 'synthwellhq', timezone: 'America/New_York', schedules: [{ days: ['mon', 'wed'], times: ['09:00'] }] },
    { id: 'p-f', service: 'facebook', service_type: 'group', service_username: 'Synthwell', timezone: 'America/New_York' }],
  updates: {
    'p-x': {
      sent: { total: 2, updates: [
        { id: 'xs1', status: 'sent', text: 'Recurring bookings are live. Thanks @synthetic-alice for the idea.', sent_at: at(20, 15), service_update_id: '185000000000001', statistics: { favorites: 12, retweets: 3 } },
        { id: 'xs2', status: 'sent', text: 'Calendar sync handles daylight saving now.', sent_at: at(21, 15), service_update_id: '185000000000002' }] },
      pending: [{ id: 'xq1', status: 'buffer', text: 'Waitlists for cancelled slots are coming.', due_at: next },
        { id: 'xq2', status: 'buffer', text: 'Reminder texts now go out in the patient\'s own time zone.', due_at: next + 86_400 }],
    },
    'p-f': { sent: [{ id: 'fs1', status: 'sent', text: 'A Facebook post.', sent_at: at(19, 12) }] },
  },
}

async function door(verb, body, installation = app) {
  const response = await installation.request('owner', `/api/operator/import/${verb}?source=buffer`, { method: 'POST', body: JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
async function plan(text, installation = app) {
  const bytes = Buffer.from(text), sha = value => createHash('sha256').update(value).digest('hex')
  const upload = await door('uploads', { name: 'buffer.json', bundleSha256: sha(bytes), totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: sha(bytes), base64: bytes.toString('base64') }, installation)
  assert.equal(upload.status, 200, JSON.stringify(upload.body))
  return door('plan', { uploadId: upload.body.uploadId }, installation)
}
async function until(verb, planned, done, installation = app) {
  for (let round = 0; round < 50; round++) {
    const answer = await door(verb, { planId: planned.planId, ...(verb === 'apply' ? { reviewedFingerprint: planned.fingerprint } : {}) }, installation)
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    if (done.includes(answer.body.job.state)) return answer.body
  }
  assert.fail(`${verb} did not finish`)
}
const act = async (tool, args) => { const answer = await app.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }

test('switching from Buffer: a dry run, sent posts to the ledger, schedules to slots, queued posts paused until released, a rerun that changes nothing, and an Undo that keeps only edits', async () => {
  assert.equal((await app.request('anonymous', '/app/import')).headers.get('location'), '/signin?returnTo=%2Fapp%2Fimport')
  await app.owner()
  const importPage = await app.request('owner', '/app/import')
  assert.equal(importPage.status, 200)
  assert.equal((await app.request('owner', '/app/settings/import')).status, 200)
  const first = await plan(JSON.stringify(bundle))
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual([first.body.summary.channels, first.body.summary.sent, first.body.summary.queued], [1, 2, 2])
  assert.ok(first.body.rejected.some(row => /Facebook group/.test(row.reason)), 'a channel Stump does not publish to is refused by name')
  assert.equal((await act('stump.ledger.search', { action: 'search' })).total, 0, 'a dry run writes nothing')
  await until('apply', first.body, ['completed'])

  const [account] = (await act('stump.accounts.connect', { action: 'list', include_unconnected: true })).items
  assert.deepEqual([account.network, account.handle, account.owner.kind, account.state, account.connected_at], ['x', 'synthwellhq', 'company', 'expired', null])
  assert.deepEqual((await act('stump.calendar.plan', { action: 'slots', account_id: account.id })).slots, [{ days: ['mon'], times: ['09:00'] }, { days: ['wed'], times: ['09:00'] }])
  const entries = (await act('stump.ledger.search', { action: 'search' })).items
  assert.equal(entries.length, 2)
  const thanked = entries.find(entry => entry.network_id === '185000000000001')
  assert.deepEqual([thanked.route, thanked.state, thanked.confirmation, thanked.results.values.favorites], ['published', 'posted', 'network', 12])
  async function calendarAround(at) {
    const day = date => new Date(date).toISOString().slice(0, 10)
    const result = await act('stump.calendar.plan', { action: 'range', from: day(at), to: day(at + 86_400_000), account_id: account.id })
    return result.items.map(item => [item.id, item.state, item.at, item.text, item.can_reschedule])
  }
  assert.deepEqual(await calendarAround(Date.parse(thanked.posted_at)), [[thanked.id, 'posted', thanked.posted_at, thanked.text, false]])
  const [queued] = (await act('stump.drafts.revise', { action: 'list', q: 'Waitlists' })).items
  assert.deepEqual([queued.state, queued.account_id, Date.parse(queued.scheduled_at)], ['paused', account.id, next * 1000])
  assert.deepEqual(await calendarAround(next * 1000), [[queued.id, 'paused', queued.scheduled_at, queued.text, false]], 'a post on hold stands on its planned day')

  const unconfirmed = await app.action('owner', 'stump.calendar.plan', { action: 'release_import', item_ids: [queued.id], confirm_source_cleared: false })
  assert.ok(unconfirmed.status >= 400)
  // A bare assertion cannot clear an import, even with wildcard autonomy.
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic importer' })).body
  assert.equal((await app.mcp(agent.token, 'stump.calendar.plan', { action: 'release_import', item_ids: [queued.id], confirm_source_cleared: true })).error?.code, 'confirm_source_cleared')
  // Nor can an agent put it on the schedule another way, and a person's schedule points to the release.
  assert.equal((await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id: queued.id, account_id: account.id, at: queued.scheduled_at })).error?.code, 'held')
  assert.equal((await app.action('owner', 'stump.items.schedule', { action: 'schedule', item_id: queued.id, account_id: account.id, at: queued.scheduled_at })).body.code, 'held')
  await act('stump.calendar.pause', { action: 'pause', scope: 'all' })
  await act('stump.calendar.pause', { action: 'resume', scope: 'all' })
  assert.equal((await act('stump.drafts.revise', { action: 'get', item_id: queued.id })).state, 'paused')
  assert.deepEqual((await act('stump.calendar.plan', { action: 'release_import', item_ids: [queued.id], confirm_source_cleared: true })).released, [queued.id])
  assert.equal((await act('stump.drafts.revise', { action: 'get', item_id: queued.id })).state, 'scheduled')
  assert.deepEqual(await calendarAround(next * 1000), [[queued.id, 'scheduled', queued.scheduled_at, queued.text, false]])

  // The import's own release is not an edit: a rerun of the same file still changes nothing.
  const again = await plan(JSON.stringify(bundle))
  for (const kind of ['additions', 'replacements', 'conflicts']) assert.equal(again.body.differences[kind].length, 0, kind)
  assert.equal(again.body.changes.length, 0)

  // A later file with other words for the released post: the preview names them, and they wait for a release of their own.
  const rewritten = structuredClone(bundle), words = 'Waitlists for cancelled slots are half price.'
  rewritten.updates['p-x'].pending[0].text = words
  const newer = await plan(JSON.stringify(rewritten))
  assert.deepEqual(newer.body.changes.map(row => [row.kind, row.id, row.conflict, row.fields]), [['item', queued.id, false, [{ field: 'text', before: queued.text, after: words }]]])
  await until('apply', newer.body, ['completed'])
  const waits = await act('stump.drafts.revise', { action: 'get', item_id: queued.id })
  assert.deepEqual([waits.state, waits.hold.kind, waits.text], ['paused', 'import', words])
  await until('undo', newer.body, ['undone'])
  assert.deepEqual(await calendarAround(next * 1000), [[queued.id, 'paused', queued.scheduled_at, queued.text, false]], 'nor does taking that file back release it')

  const [reminder] = (await act('stump.drafts.revise', { action: 'list', q: 'Reminder texts' })).items
  await act('stump.drafts.revise', { action: 'save', item_id: reminder.id, text: 'Reminder texts now follow each patient\'s own time zone.' })

  const undone = await until('undo', again.body, ['undone'])
  assert.deepEqual(undone.kept.map(kept => `${kept.kind}:${kept.id}:${kept.reason}`).sort(), [`account:${account.id}:in_use`, `item:${reminder.id}:edited`], 'Undo keeps the edited post and the account it needs')
  assert.deepEqual((await act('stump.drafts.revise', { action: 'list', q: 'Waitlists' })).items, [], 'Undo removes the released post that has not gone out')
  assert.equal((await act('stump.ledger.search', { action: 'search' })).total, 0)
  assert.deepEqual((await act('stump.calendar.plan', { action: 'slots', account_id: account.id })).slots, [])
})

test('a move from what a Buffer customer can get: pictures and threads arrive, a lost picture holds its post, unknown results stay unknown, and a post Buffer sent meanwhile never goes out twice', async () => {
  await app.owner()
  const due = new Date((next + 86_400 * 3) * 1000).toISOString(), channel = (id, service, name, more = {}) => ({ id, service, name, displayName: name, type: 'profile', timezone: 'Europe/London', postingSchedule: [{ day: 'mon', paused: false, times: ['09:00'] }, { day: 'tue', paused: true, times: ['09:00'] }], ...more })
  const post = (id, channelId, status, text, more = {}) => ({ id, channelId, status, text, dueAt: due, sentAt: null, updatedAt: '2026-10-20T09:00:00.000Z', externalLink: null, author: { name: 'Dov' }, tags: [], notes: [], error: null, assets: [], metrics: null, metadata: null, ...more })
  const picture = name => ({ type: 'image', mimeType: 'image/png', source: `https://buffer-media.example.test/${name}`, image: { altText: 'A dance hall' } })
  const page = (nodes, hasNextPage = false) => ({ data: { posts: { edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage, endCursor: hasNextPage ? 'more' : null } } } })
  const channels = { data: { channels: [channel('g-blue', 'bluesky', 'hall.example'), channel('g-masto', 'mastodon', 'hall', { metadata: { serverUrl: 'https://dance.example.test' } }), channel('g-threads', 'threads', 'hallphotos')] } }
  const open = [post('g1', 'g-blue', 'scheduled', 'Hall drill: the big room is open. https://hall.example/?utm_campaign=big-room', { assets: [picture('hall.png')] }), post('g2', 'g-blue', 'scheduled', 'Hall drill: the lost picture.', { assets: [picture('gone.png')] }),
    post('g3', 'g-masto', 'scheduled', 'Hall drill: first part.', { metadata: { thread: [{ text: 'Hall drill: first part.', assets: [] }, { text: 'Hall drill: second part.', assets: [] }] } }),
    post('g4', 'g-masto', 'needs_approval', 'Hall drill: may this go out?', { notes: [{ text: 'Is the price final?' }] }), post('g10', 'g-blue', 'draft', 'Hall drill: the floor plan.', { metadata: { linkAttachment: { url: 'https://hall.example/plan', title: 'Floor plan' } } }), post('g8', 'g-blue', 'draft', 'Hall drill: two pictures.', { assets: [{ ...picture('slow.png'), image: { altText: null } }, picture('hall.png')] }), post('g9', 'g-blue', 'draft', 'Hall drill: a picture that moved.', { assets: [picture('plain.png')] }), post('g5', 'g-threads', 'scheduled', 'Hall drill: a photo.')]
  const sent = [post('g6', 'g-blue', 'sent', 'Hall drill: last year.', { sentAt: '2026-01-14T09:00:00.000Z', externalLink: 'https://bsky.app/profile/hall.example/post/3kaaa', metrics: [{ type: 'reactions', value: 12, unit: 'count' }, { type: 'comments', value: 0, unit: 'count' }] }),
    post('g7', 'g-threads', 'sent', 'Hall drill: last year in pictures.', { sentAt: '2026-01-15T09:00:00.000Z', externalLink: 'https://www.threads.com/@hallphotos/post/hall' })]
  const file = (queue, history, more) => JSON.stringify({ format: 'buffer-graphql', answers: [channels, page(queue), page(history, more)] })

  const refused = await plan(JSON.stringify({ format: 'buffer-graphql', answers: [{ data: { posts: { edges: [] } } }] }))
  assert.equal(refused.status, 422)
  assert.match(refused.body.details.reason, /names no Buffer channels/, 'a file that cannot be read says what it should hold')
  assert.ok((await plan(file(open, sent, true))).body.rejected.some(row => /more posts after page 2/.test(row.reason)), 'a page that is missing is named')
  const first = (await plan(file(open, sent))).body
  assert.deepEqual([first.summary.channels, first.summary.sent, first.summary.history_only, first.summary.queued, first.summary.drafts], [2, 2, 1, 3, 4])
  assert.deepEqual(first.rejected.map(row => row.sourceId.split(':').at(-1)).sort(), ['g-threads', 'g5'])
  assert.ok(first.summary.warnings.some(note => /"Hall drill: two pictures\." .* no description of its picture 1\./.test(note)), 'a picture that would keep its post from going out is named before anything is written')
  await until('apply', first, ['completed'])
  let settled; do settled = (await door('status', { planId: first.planId })).body; while (settled.pictures.waiting || settled.checks_waiting)
  assert.deepEqual([settled.pictures.attached, settled.pictures.failed.length], [3, 2])
  assert.ok(reads.every(href => href.startsWith('https:')), 'a picture is read over https only, wherever its address leads')

  const accounts = (await act('stump.accounts.connect', { action: 'list', include_unconnected: true })).items, blue = accounts.find(row => row.handle === 'hall.example')
  assert.ok(accounts.some(row => row.handle === 'hall@dance.example.test'), 'a Mastodon account keeps its server')
  assert.deepEqual((await act('stump.calendar.plan', { action: 'slots', account_id: blue.id })).slots, [{ days: ['mon'], times: ['09:00'] }], 'a paused day has no slot')
  const items = (await act('stump.drafts.revise', { action: 'list', q: 'Hall drill' })).items, item = id => act('stump.drafts.revise', { action: 'get', item_id: items.find(row => row.options.buffer_update_id === id).id })
  const [open1, lost, thread, waiting] = await Promise.all(['g1', 'g2', 'g3', 'g4'].map(item))
  assert.deepEqual([open1.state, open1.scheduled_at, open1.campaign, open1.media.map(row => row.alt)], ['paused', due, 'big-room', ['A dance hall']])
  assert.deepEqual((await item('g8')).media.map(row => row.name), ['slow.png', 'hall.png'], 'pictures keep their order when one arrives late')
  assert.deepEqual((await act('stump.drafts.preview', { action: 'item', item_id: (await item('g10')).id })).link_card, { url: 'https://hall.example/plan', title: 'Floor plan' }, 'the preview shows the link box that goes out with the post')
  assert.match(lost.flags.find(flag => flag.code === 'media_missing').reason, /HTTP 403/)
  assert.deepEqual([thread.format, thread.parts], ['thread', ['Hall drill: first part.', 'Hall drill: second part.']])
  assert.deepEqual([waiting.state, waiting.options.buffer.status, waiting.options.buffer.due_at, waiting.options.buffer.notes], ['draft', 'needs_approval', due, ['Is the price final?']])
  const history = (await act('stump.ledger.search', { action: 'search', q: 'Hall drill' })).items
  assert.deepEqual(history.find(row => row.network === 'bluesky').results.values, { reactions: 12 }, 'a number the network never gave is not shown as 0')
  assert.equal(history.find(row => row.network === 'threads').account_id, null)
  // Last year's posts in order of a result: only measured ones are ranked, and the others are counted, not shown as zero.
  const best = rank_by => act('stump.ledger.search', { action: 'search', q: 'Hall drill', from: '2026-01-01', to: '2026-01-31', rank_by })
  const liked = await best('reactions'), answered = await best('comments')
  assert.deepEqual([liked.items.map(row => [row.imported, row.ranked.value, row.ranked.source]), liked.total, liked.unmeasured], [[['buffer', 12, 'buffer']], 1, 1])
  assert.deepEqual([answered.items, answered.total, answered.unmeasured], [[], 0, 2])
  assert.deepEqual(history.map(row => row.imported), ['buffer', 'buffer'], 'an imported post without results is marked too')

  // Someone presses "share now" in Buffer before its queue is emptied, and someone approves the waiting post there: the next file shows both.
  const wentOut = (row, link) => ({ ...row, status: 'sent', sentAt: '2026-10-21T09:00:00.000Z', externalLink: link }), history1 = [{ ...sent[0], metrics: [{ type: 'reactions', value: 0 }, { type: 'comments', value: 2 }] }, sent[1], wentOut(open[0], 'https://bsky.app/profile/hall.example/post/3kbbb')]
  const queue1 = open.slice(1).map(row => row.id === 'g4' ? { ...row, status: 'scheduled' } : row)
  const later = (await plan(file(queue1, history1))).body
  assert.deepEqual(later.existing.map(row => [row.kind, row.id]), [['item', waiting.id]], 'an approved draft is the post Stump already has, not a second one')
  await until('apply', later, ['completed'])
  // The reactions this file does not give stay, ranked and named as an earlier file's.
  const measured = (await best('reactions')).items[0]
  assert.deepEqual([measured.results.values, measured.results.from_earlier_report, measured.ranked.value, measured.ranked.from_earlier_report], [{ reactions: 12, comments: 2 }, ['reactions'], 12, true])
  assert.equal((await act('stump.drafts.revise', { action: 'list', q: 'may this go out' })).total, 1)
  // Buffer can still send a draft or a post waiting for approval, so it waits for the same confirmation as the queued ones.
  assert.equal(waiting.hold.kind, 'import')
  const plannedFor = { action: 'schedule', item_id: waiting.id, account_id: waiting.account_id, at: due }
  const early = await app.action('owner', 'stump.items.schedule', plannedFor)
  assert.deepEqual([early.status, early.body.code, early.body.reason, early.body.release], [400, 'held', 'import', { tool: 'stump.calendar.plan', action: 'release_import' }])
  const release = { item_ids: [open1.id, lost.id, thread.id, waiting.id], confirm_source_cleared: true }
  assert.deepEqual((await act('stump.calendar.plan', { action: 'record_clearance', ...release })).skipped.map(row => [row.item_id, row.reason]), [[open1.id, 'already_posted']])
  const done = await act('stump.calendar.plan', { action: 'release_import', ...release })
  assert.deepEqual([done.released, done.skipped.map(row => [row.item_id, row.reason])], [[thread.id], [[open1.id, 'already_posted'], [lost.id, 'item_flagged']]])
  const confirmed = await act('stump.drafts.revise', { action: 'get', item_id: waiting.id })
  assert.deepEqual([done.drafts, confirmed.state, confirmed.hold], [[waiting.id], 'draft', null], 'a confirmed draft stays a draft')
  assert.notEqual((await app.action('owner', 'stump.items.schedule', plannedFor)).body.reason, 'import')
  for (const held of [open1, lost]) assert.equal((await act('stump.drafts.revise', { action: 'discard', item_id: held.id })).state, 'cancelled', 'an imported post nobody wants can be dropped')
  const again = (await plan(file(queue1, history1))).body
  assert.deepEqual([again.summary.created, again.summary.updated, again.applied], [0, 0, true])

  // Somebody deletes a post in Buffer: the next file cannot show it, so the preview names it, and neither the one that went out nor the one now in the queue.
  const shorter = (await plan(file(queue1.filter(row => row.id !== 'g9'), history1))).body
  assert.match(shorter.summary.warnings[0], /^1 unsent post .*"Hall drill: a picture that moved\." \(bluesky, draft, buf_/)

  // Two Pages of one name in Buffer: neither takes the place of the connected one of that name.
  await app.db.prepare("INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,state,created_at,updated_at) VALUES('hall-page','facebook','hallcafe','Hall Cafe','company','connected',1,1)").run()
  const pages = names => JSON.stringify({ format: 'buffer-graphql', answers: [{ data: { channels: names.map((name, n) => channel(`g-page${n}`, 'facebook', name, { type: 'page' })) } }, page([post('g11', 'g-page0', 'scheduled', 'Hall drill: cake.')])] })
  assert.deepEqual((await plan(pages(['Hall Cafe', 'Hall Books']))).body.existing.map(row => row.id), ['hall-page'])
  const twins = (await plan(pages(['Hall Cafe', 'Hall Cafe']))).body
  assert.deepEqual(twins.existing, []); assert.match(twins.summary.warnings[0], /does not say which/)
  await app.db.prepare("DELETE FROM stump_accounts WHERE id='hall-page'").run()

  // Buffer sends one after its release here: the file that shows it holds the copy at its time.
  const last = (await plan(file(queue1.filter(row => row.id !== 'g3'), [...history1, wentOut(open[2], 'https://dance.example.test/@hall/117')]))).body
  assert.match(last.summary.warnings[0], /^Buffer has sent 1 post Stump still holds: /)
  await until('apply', last, ['completed'])
  await app.scheduled(Date.parse(due) + 60_000)
  const copy = await act('stump.drafts.revise', { action: 'get', item_id: thread.id })
  assert.deepEqual([copy.state, copy.hold.code], ['held', 'already_posted'])
  await act('stump.drafts.revise', { action: 'save', item_id: waiting.id, text: 'Hall drill: may this go out today?' })

  // Undo keeps what was edited, and the same file can come in again beside it.
  for (const planned of [last, again, first]) await until('undo', planned, ['undone'])
  assert.equal((await act('stump.ledger.search', { action: 'search', q: 'Hall drill' })).total, 0)
  const anew = (await plan(file(open, sent))).body
  assert.ok(anew.existing.some(row => row.kind === 'item' && row.id === waiting.id))
  await until('apply', anew, ['completed'])
  assert.equal((await act('stump.drafts.revise', { action: 'list', q: 'may this go out' })).total, 1)
  await until('undo', anew, ['undone'])

  // The same move by an agent with its own credential, once the owner allows it to import.
  const policy = rules => app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }, ...rules] } }, 'PUT')
  await policy([])
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Mover' })).body, move = args => app.mcp(agent.token, 'stump.data.import', args), body = answer => { assert.ok(answer.result?.structuredContent, JSON.stringify(answer)); return answer.result.structuredContent }
  const allow = (allowed, who = 'owner') => app.json(who, `/app/api/agent-credentials/${agent.client_id}/import`, { allowed })
  assert.deepEqual([(await app.json('owner', '/app/api/agent-overview')).body.imports, (await app.json('owner', '/agents/api/imports/off', {})).status], [null, 404], 'without a Business each agent\'s own leave decides alone')
  const preview = { action: 'import_plan', source: 'buffer', file: { name: 'buffer.json', gzip: gzipSync(file(open, sent)).toString('base64') } }
  assert.equal((await move(preview)).rpcError.data.code, 'insufficient_scope', 'no agent may import until the owner says so')
  assert.deepEqual((await allow(true)).body, { client_id: agent.client_id, may_import: true })
  const planned = body(await move(preview)), apply = { action: 'import_apply', plan_id: planned.plan_id }
  assert.deepEqual([planned.counts.sent, planned.counts.queued, planned.counts.drafts, planned.rejected.items.map(row => row.source_id).sort()], [2, 3, 4, ['g-threads', 'g5']])
  assert.equal((await act('stump.ledger.search', { action: 'search', q: 'Hall drill' })).total, 0, 'a preview writes nothing')
  await policy([{ id: 'ask', class: 'sensitive', do: 'blocked' }])
  assert.equal((await move(apply)).error.code, 'policy_blocked', 'company policy decides the import with its records counted')
  await policy([{ id: 'ask', class: 'sensitive', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const asked = (await app.json('owner', '/agents/api/approvals/' + (await move(apply)).result._meta['com.runeditrun/approval'].id)).body.approval.summary
  assert.deepEqual(asked.items.filter(line => /^File|planned|drafts/.test(line)), ['File: buffer.json', 'planned posts, which wait on hold: 3', 'drafts, which stay drafts: 4'], 'the owner reads which file they say yes to, and that nothing goes out')
  await policy([])
  await allow(false)
  assert.equal((await move(apply)).rpcError.data.code, 'insufficient_scope', 'the owner can take the permission back')
  await allow(true)
  let moved; do moved = body(await move(apply)); while (!moved.done)
  assert.equal(moved.records.done, planned.counts.source_records)
  assert.deepEqual(planned.existing.items.filter(row => row.kind === 'item').map(row => row.id).sort(), [open1.id, lost.id, waiting.id].sort(), 'the three posts the Undo kept stay as they are, and the rest arrives again')
  assert.equal(body(await move(apply)).records.done, moved.records.done, 'applying again writes nothing')
  assert.deepEqual((await act('stump.drafts.revise', { action: 'list', state: 'paused', q: 'Hall drill' })).items.map(row => [row.id, row.hold.kind]), [[thread.id, 'import']], 'nothing goes out before the owner confirms the old queue is empty')
  const stands = body(await move({ action: 'import_status', source: 'buffer' })).applied
  assert.deepEqual([stands.plan_id, stands.records.as_imported, stands.changed_since.total], [planned.plan_id, planned.counts.created, 0])
  // A picture that no longer fits comes off, and the post does not go on waiting for it.
  const [two] = (await act('stump.drafts.revise', { action: 'list', state: 'draft', q: 'two pictures' })).items, pair = (await act('stump.drafts.revise', { action: 'get', item_id: two.id })).media
  const bare = (await act('stump.items.media', { action: 'remove', media_id: pair[0].id })).item
  assert.deepEqual([pair.length, bare.media.map(row => row.name), bare.flags.some(flag => flag.code === 'media_missing')], [2, ['hall.png'], false])
  const behind = new Map(stands.left_out.items.map(row => [row.source_id.split(':').at(-1), row.reason]))
  assert.equal(behind.size, stands.records.left_out)
  assert.match(behind.get('g-threads'), /Threads/, 'a later helper can still read what stayed behind and why')
  let taken; do taken = body(await move({ ...apply, undo: true })); while (!taken.done)
  assert.deepEqual([taken.state, taken.kept.total, (await act('stump.ledger.search', { action: 'search', q: 'Hall drill' })).total], ['undone', 1, 0])
})

test('an agent moves a company in from a tool without a reader of its own: its name stays on every record, late changes land in place, and nothing goes out twice', async () => {
  await app.owner()
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Cafe mover' })).body
  await app.json('owner', `/app/api/agent-credentials/${agent.client_id}/import`, { allowed: true })
  const call = async (tool, args) => { const answer = await app.mcp(agent.token, tool, args); assert.ok(answer.result?.structuredContent, JSON.stringify(answer)); return answer.result.structuredContent }
  const proposal = file => ({ action: 'import_plan', source: 'posts', file: { name: 'posts.json', text: JSON.stringify(file) } })
  const preview = file => call('stump.data.import', proposal(file))
  const apply = async plan_id => { let moved; do moved = await call('stump.data.import', { action: 'import_apply', plan_id }); while (!moved.done); return moved }
  const day = new Date((next + 86_400 * 9) * 1000).toISOString().slice(0, 10), queued = (id, text, more = {}) => ({ id, account: 'blue', status: 'scheduled', text, at: `${day}T08:30`, ...more })
  const file = posts => ({ format: 'stump-posts', from: 'Metricool', time_zone: 'Asia/Kolkata', accounts: [{ id: 'blue', network: 'bluesky', handle: 'cafe.example' }, { id: 'clips', network: 'tiktok', handle: 'cafe' }], posts })
  const past = [{ id: 's1', account: 'blue', status: 'sent', text: 'Cafe drill: the seal is back.', at: '2026-01-14T09:00:00Z', url: 'https://bsky.app/profile/cafe.example/post/3kseal', results: { likes: 114, reposts: null }, pictures: [{ url: 'https://buffer-media.example.test/hall.png', alt: 'The seal' }] },
    { id: 's2', account: 'clips', status: 'sent', text: 'Cafe drill: low tide, high cake.', at: '2026-01-15T09:00:00Z', url: 'https://www.tiktok.com/@cafe/video/123' }]
  const queue = [queued('q1', 'Cafe drill: soup is tomato.', { pictures: [{ url: 'https://buffer-media.example.test/hall.png', alt: 'A bowl' }], campaign: 'soup' }), queued('q2', 'Cafe drill: thank you, Maureen.'), queued('q3', 'Cafe drill: quiz night.'),
    { ...queued('d1', 'Cafe drill: meet Priti.', { note: 'Ask Priti first' }), status: 'draft' }, { ...queued('i1', 'Cafe drill: latte art.'), account: 'clips' }]

  const typo = await preview(file([{ ...queue[1], first_comment: 'Order here' }, { ...past[0], network_id: 1900000000000000001 }]))
  assert.deepEqual(typo.rejected.items.map(row => [/first_comment/.test(row.reason), /network_id is text/.test(row.reason)]), [[true, false], [false, true]], 'what Stump does not read is refused, never dropped in silence')
  const first = await preview(file([...past, ...queue]))
  assert.deepEqual([first.counts.sent, first.counts.queued, first.counts.drafts, first.counts.history_only], [2, 3, 1, 1])
  assert.equal(first.rejected.total, 1)
  assert.ok(first.warnings.some(note => /^1 sent post names pictures.*s1\. .*Keep the old files/.test(note)), 'what the ledger does not keep of a past post is said')
  assert.match(first.rejected.items[0].reason, /latte art.*TikTok.*Metricool/, 'a post Stump cannot send is named, with where it stays')
  await apply(first.plan_id)
  const list = async state => (await call('stump.drafts.revise', { action: 'list', state, q: 'Cafe drill' })).items
  const waiting = await list('paused'), item = id => waiting.find(row => row.options.source_post.id === id), [draft] = await list('draft')
  assert.deepEqual(waiting.map(row => [row.options.source_post.from, row.hold.kind, row.scheduled_at]), Array(3).fill(['Metricool', 'import', `${day}T03:00:00.000Z`]), 'times are read in the file\'s zone')
  assert.deepEqual([draft.options.source_post.note, draft.hold.kind], ['Ask Priti first', 'import'])
  assert.deepEqual([item('q1').campaign, (await call('stump.drafts.revise', { action: 'get', item_id: item('q1').id })).media.map(row => row.alt)], ['soup', ['A bowl']])
  const history = (await call('stump.ledger.search', { action: 'search', q: 'Cafe drill' })).items
  assert.deepEqual(history.map(row => [row.imported, row.confirmation, row.results?.values ?? null]).sort(), [['Metricool', null, null], ['Metricool', null, { likes: 114 }]].sort(), 'a number the old tool did not give is not shown as 0')

  // The second cafe used the same words at the same time. Its posts each need their own lasting id.
  const second = posts => ({ ...file(posts), accounts: [{ id: 'second', network: 'bluesky', handle: 'other.example' }, { id: 'videos', network: 'tiktok', handle: 'other' }] })
  const copies = past.map(({ id, status, text, at }, i) => ({ id, status, text, at, account: i ? 'videos' : 'second' }))
  for (const copy of copies) {
    const { error } = await app.mcp(agent.token, 'stump.data.import', proposal(second([copy])))
    assert.equal(error?.code, 'import_refused')
    assert.ok(error.reason.includes(copy.id) && error.reason.includes(copy.account) && /lasting ID/.test(error.reason))
  }
  const separate = await preview(second(copies.map(post => ({ ...post, id: 'second-' + post.id }))))
  await apply(separate.plan_id)
  const ranked = await call('stump.ledger.search', { action: 'search', q: 'Cafe drill', rank_by: 'reactions' })
  assert.deepEqual([ranked.total, ranked.unmeasured, ranked.items[0].url, ranked.items[0].ranked.value], [1, 3, past[0].url, 114])
  const clips = await call('stump.ledger.search', { action: 'search', q: 'low tide, high cake' })
  assert.deepEqual(clips.items.map(post => [post.by, post.url]).sort(), [['Metricool (cafe)', past[1].url], ['Metricool (other)', null]])
  assert.equal((await call('stump.data.import', { action: 'import_apply', plan_id: separate.plan_id, undo: true })).state, 'undone')

  // A post the next file gets wrong is still in the file: it is refused with its reason, and nobody is told to drop it.
  const wrong = await preview(file([...past, queue[0], { ...queue[1], first_comment: 'Order here' }, ...queue.slice(2)]))
  assert.ok(wrong.rejected.items.some(row => /first_comment/.test(row.reason)))
  assert.ok(!wrong.warnings?.some(note => note.includes('Maureen')), JSON.stringify(wrong.warnings))

  // The old tool goes on: the soup changes, Maureen's post is deleted there, and the quiz goes out from there.
  // Its report on last year's post now has another column, and none for the likes or the link.
  const late = await preview(file([{ ...past[0], url: null, results: { reposts: 9 } }, past[1], { ...queue[0], text: 'Cafe drill: soup is carrot.' }, { ...queue[2], status: 'sent', at: '2026-10-21T09:00:00Z' }, queue[3], queue[4]]))
  assert.deepEqual([late.counts.created, late.changes.conflicts], [1, 0])
  assert.ok(late.warnings.some(note => note.includes('Maureen')), 'a post the file no longer lists is named')
  const policy = async rules => assert.equal((await app.json('owner', '/agents/api/policy', { document: { ...document, rules } }, 'PUT')).status, 200)
  // Letting the same words go out sooner is asked about; holding them longer is everyday work.
  await policy([...document.rules, { id: 'ask', class: 'live', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const window = days => app.mcp(agent.token, 'stump.drafts.check', { action: 'set_duplicate_window', days })
  const shorter = await app.json('owner', '/agents/api/approvals/' + (await window(6)).result._meta['com.runeditrun/approval'].id)
  assert.match(shorter.body.approval.summary.target.name, /every account.*6 days instead of 30/)
  assert.deepEqual((await window(31)).result.structuredContent, { duplicate_window_days: 31 })
  await policy([...document.rules, { id: 'ask', class: 'sensitive', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const change = await app.mcp(agent.token, 'stump.data.import', { action: 'import_apply', plan_id: late.plan_id })
  const { items: told } = (await app.json('owner', '/agents/api/approvals/' + change.result._meta['com.runeditrun/approval'].id)).body.approval.summary
  assert.deepEqual(told.filter(line => /^Changes/.test(line)), ['Changes "Cafe drill: soup is carrot.": new words'], 'the owner reads which posts a later file changes')
  assert.ok(['reposts', 'likes'].every(figure => told.some(line => line.includes(figure))), 'and which saved figures change or stay: ' + JSON.stringify(told))
  const plans = (await call('stump.data.import', { action: 'import_review' })).waiting, review = await call('stump.data.import', { action: 'import_review', plan_id: late.plan_id })
  assert.deepEqual(plans.map(row => row.plan_id), [late.plan_id], 'the plan that waits is listed')
  const figures = review.items.find(row => row.name.includes('the seal is back')).fields.find(row => row.field === 'results')
  assert.deepEqual([figures.before.values, figures.after.values, figures.after.from_earlier_report], [{ likes: 114 }, { likes: 114, reposts: 9 }, ['likes']], 'every change can be read before the yes')
  await policy(document.rules)
  await apply(late.plan_id)
  const seal = (await call('stump.ledger.search', { action: 'search', q: 'the seal is back' })).items[0]
  assert.deepEqual([seal.results.values, seal.results.from_earlier_report, seal.url], [{ likes: 114, reposts: 9 }, ['likes'], past[0].url], 'a number or link the later file leaves out stays, and the number says so')
  await call('stump.drafts.revise', { action: 'discard', item_id: item('q2').id })
  const ids = [item('q1').id, item('q3').id, draft.id], release = { action: 'release_import', item_ids: ids, confirm_source_cleared: true }
  const early = await app.mcp(agent.token, 'stump.items.schedule', { action: 'schedule', item_id: ids[0], account_id: item('q1').account_id, at: item('q1').scheduled_at })
  assert.deepEqual([early.error?.code, early.error?.from], ['held', 'Metricool'])
  const cleared = await act('stump.calendar.plan', { action: 'record_clearance', item_ids: ids, confirm_source_cleared: true })
  assert.deepEqual(cleared.skipped.map(row => [row.item_id, row.reason, row.fields.from]), [[ids[1], 'already_posted', 'Metricool']])
  const asked = await app.mcp(agent.token, 'stump.calendar.plan', { ...release, clearance_id: cleared.clearance_id })
  const { summary } = (await app.json('owner', '/agents/api/approvals/' + asked.result._meta['com.runeditrun/approval'].id)).body.approval
  assert.match(JSON.stringify(summary), /Metricool/)
  assert.match(summary.items[0], /, 08:30 \(Asia\/Kolkata\)/, 'the yes names each time on the clock the file was written for')
  assert.doesNotMatch(JSON.stringify(summary), /Buffer/, 'the owner is asked about the tool they know')
  const done = await act('stump.calendar.plan', release)
  assert.deepEqual([done.released, done.drafts, done.skipped.map(row => row.item_id)], [[ids[0]], [ids[2]], [ids[1]]])
  assert.equal((await call('stump.drafts.revise', { action: 'get', item_id: ids[0] })).text, 'Cafe drill: soup is carrot.')

  // Another list names a post the ledger already has: it is found by its address, not counted a second time.
  const again = await preview(file([...past, { ...past[0], id: 'feed-3kseal', url: 'https://bsky.app/profile/did:plc:cafe/post/3kseal' }]))
  assert.equal(again.counts.created, 0)
  assert.match(again.existing.items.find(row => row.source_id.endsWith('feed-3kseal')).reason, /already on the ledger.*same address/)
  // One whose copy still waits here gets the entry that stops that copy, whoever listed the address first.
  assert.equal((await preview(file([...past, { id: 'd1', account: 'blue', status: 'sent', text: 'Cafe drill: meet Priti.', at: past[0].at, url: past[0].url }]))).counts.created, 1)

  // The company comes back from the old tool with a file that still plans a post dropped here, and one on the schedule here.
  const back = await preview(file([...past, { ...queue[0], text: 'Cafe drill: soup is carrot.' }, queue[1], { ...queue[1], id: 'q2-again' }, queue[2], queue[3]]))
  assert.ok(back.warnings.some(note => /discarded in Stump.*Maureen.*new id/.test(note)), JSON.stringify(back.warnings))
  assert.ok(back.warnings.some(note => /on the schedule here.*carrot.*go out twice/.test(note)), JSON.stringify(back.warnings))
  assert.equal(back.counts.created, 1, 'under a new id the dropped post comes in again')
  // A colleague plans a post in the old tool again after it was emptied: whoever looks there once more is told that it would go out twice.
  const twice = await preview(file([...past, { ...queue[0], id: 'q1-again', text: 'Cafe drill: soup is carrot.' }]))
  assert.ok(twice.warnings.some(note => /^Metricool plans 1 new post with the words of a post Stump already has: "Cafe drill: soup is carrot\."/.test(note) && note.includes(ids[0])), JSON.stringify(twice.warnings))
  assert.ok(!back.warnings.some(note => /^Metricool plans/.test(note)), 'a post the file plans under its own id is no second one')
  // Whoever wrote the second file gave the same account another id.
  const { accounts } = file([]), blue = accounts.find(row => row.id === 'blue')
  const renamed = await preview({ ...file([{ ...queue[0], id: 'q1-again', account: 'blue-2', text: 'Cafe drill: soup is carrot.' }]), accounts: [{ ...blue, id: 'blue-2' }] })
  assert.ok(renamed.warnings.some(note => /^Metricool plans 1 new post/.test(note)), JSON.stringify(renamed.warnings))
  // The other account may say the same: that is a post of its own, which nobody should delete.
  const elsewhere = await preview({ ...file([{ ...queue[0], id: 'q1-other', account: 'other', text: 'Cafe drill: soup is carrot.' }]), accounts: [{ id: 'other', network: 'bluesky', handle: 'second-cafe.example' }] })
  assert.ok(!elsewhere.warnings.some(note => /^Metricool plans/.test(note)), JSON.stringify(elsewhere.warnings))
  // So may the other shop of the same name, which the file tells apart by its id.
  const shops = (listed, ...from) => ({ ...file(from.map(account => ({ ...queued(`open-${account}`, 'Cafe drill: open late on Friday.'), account }))), accounts: listed.map(id => ({ id, network: 'facebook', handle: 'Cafe Drill' })) })
  await apply((await preview(shops(['leeds', 'york'], 'york'))).plan_id)
  const leeds = await preview(shops(['leeds'], 'leeds'))
  assert.deepEqual([leeds.counts.created, (leeds.warnings ?? []).filter(note => /^Metricool plans/.test(note))], [1, []])

  // A post edited here keeps its edit, and whoever says yes to the file reads what it does not bring.
  await call('stump.drafts.revise', { action: 'save', item_id: draft.id, text: 'Cafe drill: meet Priti, our baker.' })
  const other = await preview(file([...past, { ...queue[0], text: 'Cafe drill: soup is carrot.' }, { ...queue[1], id: 'q2-again' }, queue[2], { ...queue[3], text: 'Cafe drill: meet Priti on Monday.' }]))
  assert.deepEqual([other.changes.conflicts, /stay as they were edited here/.test(other.next)], [1, true])
  await policy([...document.rules, { id: 'ask', class: 'sensitive', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const named = await app.mcp(agent.token, 'stump.data.import', { action: 'import_apply', plan_id: other.plan_id })
  assert.deepEqual((await app.json('owner', '/agents/api/approvals/' + named.result._meta['com.runeditrun/approval'].id)).body.approval.summary.items.filter(line => /^Does not/.test(line)),
    ['Does not change "Cafe drill: meet Priti on Monday.", because it was edited here since. The file has new words'])
})

test('Buffer clearance survives restart, can be withdrawn, and never replaces live posting authority', async () => {
  await app.owner()
  const pending = [0, 1].map(i => ({ id: 'blue-' + i, status: 'buffer', text: i ? 'Queue drill: Read the calendar guide.' : 'Queue drill: Blue sky update.', due_at: next + i * 3600 }))
  const source = { format: bundle.format, profiles: [{ id: 'blue', service: 'bluesky', service_username: 'sky.example', timezone: 'UTC' }], updates: { blue: { sent: [], pending } } }
  const planned = await plan(JSON.stringify(source))
  await until('apply', planned.body, ['completed'])
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }] }
  const policy = async rules => assert.equal((await app.json('owner', '/agents/api/policy', { document: { ...document, rules } }, 'PUT')).status, 200)
  await policy(document.rules)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Queue manager' })).body
  const call = args => app.mcp(agent.token, 'stump.calendar.plan', args)
  const list = async offset => (await app.mcp(agent.token, 'stump.drafts.revise', { action: 'list', state: 'paused', q: 'Queue drill', offset })).result.structuredContent
  const { items, total } = await list(0)
  assert.equal(total, 2)
  assert.deepEqual((await list(1)).items, items.slice(1))
  const item_ids = items.map(item => item.id)
  const attest = { action: 'record_clearance', item_ids, confirm_source_cleared: true }
  assert.equal((await call(attest)).error.code, 'person_only')
  const record = args => act('stump.calendar.plan', args)
  const stale = await record(attest)
  assert.deepEqual(stale.recorded, item_ids)
  const release = { action: 'release_import', item_ids, confirm_source_cleared: true, clearance_id: stale.clearance_id }
  const utcDay = add => new Date((next + add * 86_400) * 1000).toISOString().slice(0, 10)
  const says = async () => (await record({ action: 'range', from: utcDay(0), to: utcDay(2) })).items.find(row => row.id === item_ids[0]).next_step
  assert.match(await says(), /removal from the old tool is recorded/)
  await record({ ...attest, confirm_source_cleared: false })
  assert.match(await says(), /^Imported from Buffer\. Clear it/)
  assert.equal((await call(release)).error.code, 'confirm_source_cleared')
  const { clearance_id } = await record(attest)
  await app.restart()
  assert.equal((await list(0)).items[0].hold.clearance.id, clearance_id)
  assert.equal((await call(release)).error.code, 'confirm_source_cleared')
  const first = { ...release, item_ids: [item_ids[0]], clearance_id, idempotency_key: 'first' }
  await policy([...document.rules, { id: 'block', class: 'live', do: 'blocked' }])
  assert.equal((await call(first)).error.code, 'policy_blocked')
  // Reading whether publishing is paused changes nothing, so what governs changes to it does not hold it.
  assert.deepEqual((await app.mcp(agent.token, 'stump.calendar.pause', { action: 'state' })).result.structuredContent.paused, [])
  await policy([...document.rules, { id: 'review', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }])
  const both = await call({ ...release, item_ids: [...items].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at)).map(item => item.id), clearance_id, idempotency_key: 'both' })
  const order = (await app.json('owner', '/agents/api/approvals/' + both.result._meta['com.runeditrun/approval'].id)).body.approval.summary.items
  assert.deepEqual(order.slice(0, 2).map(line => [next, next + 3600].findIndex(at => line.includes(`on ${wallTime(at * 1000, 'UTC')}`))), [0, 1], 'the owner reads the posts in the order they go out')
  const held = await call({ ...first, idempotency_key: 'reviewed' })
  const approval = held.result?.structuredContent?.approval ?? held.result?._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, held.error?.code)
  const path = '/agents/api/approvals/' + approval.id
  const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
  assert.equal((await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval.state, 'executed')
  const get = item_id => act('stump.drafts.revise', { action: 'get', item_id })
  assert.equal((await get(item_ids[0])).state, 'scheduled')
  await policy(document.rules)
  const second = { ...first, item_ids: [item_ids[1]], idempotency_key: 'second' }
  await act('stump.calendar.pause', { action: 'pause', scope: 'all' })
  assert.deepEqual((await call({ ...second, idempotency_key: 'paused' })).result.structuredContent.still_paused, second.item_ids)
  await act('stump.calendar.pause', { action: 'resume', scope: 'all' })
  for (let i = 0; i < 2; i++) assert.deepEqual((await call(second)).result.structuredContent.released, second.item_ids)
  const scheduled = await get(item_ids[1])
  assert.equal(scheduled.history.filter(h => h.agent_id === agent.client_id && h.to === 'scheduled').length, 1)
  assert.equal((await app.json('owner', '/app/api/agent-credentials/' + agent.client_id + '/revoke', {})).body.revoked, true)
  assert.equal((await call(second)).status, 401)
  await app.scheduled((next + 7200) * 1000)
  for (const id of item_ids) assert.equal((await get(id)).hold.kind, 'agent_revoked')
  await until('undo', planned.body, ['undone'])

  // A later file that changes a draft takes back the removal recorded for its old words: it waits again, and says so.
  const drafted = async text => {
    const read = await plan(JSON.stringify({ format: 'buffer-graphql', answers: [{ data: { channels: [{ id: 'g-kite', service: 'bluesky', name: 'kite.example', displayName: 'Kite', timezone: 'UTC', postingSchedule: [] }] } },
      { data: { posts: { edges: [{ node: { id: 'kite-1', status: 'draft', channelId: 'g-kite', text, dueAt: null, updatedAt: '2026-10-20T09:00:00.000Z', assets: [], notes: [], tags: [] } }], pageInfo: { hasNextPage: false, endCursor: null } } } }] }))
    await until('apply', read.body, ['completed'])
    return read.body
  }
  const early = await drafted('Kite drill: the first draft.')
  const kite = (await act('stump.drafts.revise', { action: 'list', q: 'Kite drill' })).items[0].id
  await record({ action: 'record_clearance', item_ids: [kite], confirm_source_cleared: true })
  assert.ok((await get(kite)).hold.clearance.id)
  const later = await drafted('Kite drill: Buffer changed it.')
  const waits = await get(kite)
  assert.deepEqual([waits.state, waits.hold.kind, waits.hold.clearance], ['draft', 'import', undefined])
  for (const read of [later, early]) await until('undo', read, ['undone'])
})

test('one yes releases a company\'s whole queue, and names the posts only a person may release', async t => {
  const own = await stump({ edge: async () => null })
  t.after(() => own.stop())
  await own.owner()
  const owner = async (tool, args) => { const answer = await own.action('owner', tool, args); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.result }
  // Ninety posts for Bluesky and X, no two alike, five without the picture they had, and twenty-eight drafts.
  const words = index => Array.from({ length: 8 }, (_, word) => createHash('sha256').update(`${index}.${word}`).digest('hex').slice(0, 9)).join(' ')
  const posts = Array.from({ length: 118 }, (_, index) => ({ id: `p${index}`, account: index % 3 ? 'sky' : 'x', text: words(index), status: index < 90 ? 'scheduled' : 'draft',
    ...(index < 90 ? { at: new Date((next + index * 7200) * 1000).toISOString() } : {}), ...(index < 90 && index % 18 === 1 ? { pictures: [{ url: 'https://buffer-media.example.test/gone.png', alt: 'A bench' }] } : {}) }))
  const file = { format: 'stump-posts', from: 'Oldtool', time_zone: 'UTC', accounts: [{ id: 'sky', network: 'bluesky', handle: 'bench.example' }, { id: 'x', network: 'x', handle: '@bench' }], posts }
  const { plan_id } = await owner('stump.data.import', { action: 'import_plan', source: 'posts', file: { name: 'posts.json', text: JSON.stringify(file) } })
  let moved; do moved = await owner('stump.data.import', { action: 'import_apply', plan_id }); while (!moved.done)
  const agent = (await own.json('owner', '/app/api/agent-credentials', { name: 'Moving agent' })).body
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await own.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const list = async state => (await owner('stump.drafts.revise', { action: 'list', state })).items.map(item => item.id)
  const item_ids = [...await list('paused'), ...await list('draft')]
  const { clearance_id, recorded } = await owner('stump.calendar.plan', { action: 'record_clearance', item_ids, confirm_source_cleared: true })
  assert.equal(recorded.length, 118)
  const release = item_ids => own.mcp(agent.token, 'stump.calendar.plan', { action: 'release_import', item_ids, clearance_id, confirm_source_cleared: true })
  const asked = await release(item_ids)
  const { id } = asked.result._meta['com.runeditrun/approval'], { approval } = (await own.json('owner', `/agents/api/approvals/${id}`)).body
  assert.equal(approval.summary.target.name, 'Release 83 imported posts, 28 of them drafts that stay drafts')
  assert.deepEqual(approval.summary.items.slice(83), ['Not in this release: 30 for @bench on X. An agent may not schedule there, so a person releases them in Settings, Import.',
    'Not in this release: 5 that still need something first, such as a picture. They stay paused.',
    'A post whose time has passed when you say yes does not go out: it is held for a new time. One whose publishing is paused by then stays paused.'])
  const yes = await own.request('owner', `/agents/api/approvals/${id}/approve`, { method: 'POST', body: JSON.stringify({ revision: approval.revision, summary_sha256: approval.summary_sha256, yes: 'once' }) })
  assert.equal((await yes.json()).approval.state, 'executed')
  // A hosted Stump gets 1,000 queries for one request.
  assert.ok(Number(yes.headers.get('stump-test-statements')) < 1000, `the yes sent ${yes.headers.get('stump-test-statements')} statements`)
  assert.deepEqual([(await list('scheduled')).length, (await list('paused')).length], [55, 35])
  // Nobody is asked for a yes to posts that would all stay where they are.
  const rest = await list('paused'), alone = await release(rest)
  assert.equal(alone.error?.code, 'act_refused')
})

test('a changed redirect invalidates Buffer release evidence and stops delivery without rewriting its history', async () => {
  await app.owner()
  await act('stump.links.manage', { action: 'set_rules', own_domains: ['fern.example'], mediums: { published: 'social', handoff: 'community' } })
  const destination = 'https://fern.example/?utm_source=bluesky&utm_medium=social&utm_content=garden'
  const { code, short_url } = await act('stump.links.manage', { action: 'shorten', destination })
  const change = url => act('stump.links.manage', { action: 'change_destination', short_code: code, destination: url })
  const pending = [{ id: 'fern-1', status: 'buffer', text: 'Planting instructions ' + short_url, due_at: next }]
  const planned = await plan(JSON.stringify({ format: bundle.format, profiles: [{ id: 'fern', service: 'bluesky', service_username: 'fern.example', timezone: 'UTC' }],
    updates: { fern: { sent: [], pending } } }))
  await until('apply', planned.body, ['completed'])
  const { items: [item] } = await act('stump.drafts.revise', { action: 'list', q: 'Planting instructions' })
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Planting agent' })).body
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sends', class: 'external', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const target = { item_ids: [item.id], confirm_source_cleared: true }
  const attest = async () => (await act('stump.calendar.plan', { action: 'record_clearance', ...target })).clearance_id
  const release = clearance_id => app.mcp(agent.token, 'stump.calendar.plan', { action: 'release_import', ...target, clearance_id })
  const stale = await attest()
  await change(destination.replace('garden', 'meadow'))
  assert.equal((await release(stale)).error.code, 'confirm_source_cleared')
  assert.deepEqual((await release(await attest())).result.structuredContent.released, [item.id])
  // Nothing waits for its removal any more, so nobody is asked for a yes that would change nothing.
  assert.equal((await release(stale)).error.code, 'invalid_state')
  await change(destination)
  await app.scheduled(next * 1000)
  const held = await act('stump.drafts.revise', { action: 'get', item_id: item.id })
  assert.deepEqual([held.state, held.hold.code, held.utm_content], ['held', 'approval_evidence_changed', item.utm_content])
  const history = await act('stump.links.manage', { action: 'short_link_history', short_code: code })
  assert.deepEqual(history.items.map(version => version.revision), [3, 2, 1])
  await until('undo', planned.body, ['undone'])
})

test('a paired Business queue agent needs current scope, consent and a running Business', async t => {
  const { app: paired, signer, settings, sync } = await installation(t, 'business-owner')
  const context = { origin: paired.origin, signer, person: { sub: settings.owner_id, email: settings.email },
    agentId: 'queue-agent', consent: 'queue-consent', business: settings.business, surface, revision: 0, seq: 0 }
  async function adopt(seq, options = {}) {
    const open = autonomousPolicy(), document = { ...open, rules: [...open.rules, { id: 'sends', class: 'external', do: 'autonomous' }] }
    const { policy } = await policyEnvelope(context, document, { seq, ...options })
    assert.equal((await paired.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  const { policy: unset } = await policyEnvelope(context, null, { seq: 0, revision: null })
  assert.equal((await paired.json('business', '/api/rer/agent-policy', { policy: unset })).status, 200)
  const scope = 'stump:calendar stump:drafts'
  const token = await accessToken(context, { scope })
  assert.equal((await paired.mcp(token, 'stump.drafts.revise', { action: 'list' })).error.code, 'policy_unset')
  await adopt(1)
  const pending = [{ id: 'paired-1', status: 'buffer', text: 'Opening hours for the winter.', due_at: next }]
  const planned = await plan(JSON.stringify({ format: bundle.format, profiles: [{ id: 'winter', service: 'bluesky', service_username: 'winter.example', timezone: 'UTC' }],
    updates: { winter: { sent: [], pending } } }), paired)
  await until('apply', planned.body, ['completed'], paired)
  const catalog = (await paired.mcp(token)).result.tools
  const schema = name => catalog.find(tool => tool.name === name).inputSchema.properties
  assert.ok(schema('stump.calendar.plan').clearance_id && schema('stump.drafts.revise').after_post)
  assert.ok(!schema('stump.calendar.plan').action.enum.includes('record_clearance'))
  assert.ok(!catalog.some(tool => tool.name === 'stump.team.manage'))
  assert.equal((await paired.mcp(token, 'stump.team.manage', { action: 'list' })).status, 403)
  const list = { action: 'list', state: 'paused' }
  const { items: [item] } = (await paired.mcp(token, 'stump.drafts.revise', list)).result.structuredContent
  const target = { item_ids: [item.id], confirm_source_cleared: true }
  const { clearance_id } = (await paired.action('owner', 'stump.calendar.plan', { action: 'record_clearance', ...target })).body.result
  const call = bearer => paired.mcp(bearer, 'stump.calendar.plan', { action: 'release_import', ...target, clearance_id })
  assert.equal((await call(await accessToken(context, { scope: 'stump:drafts' }))).status, 403)
  const now = Math.floor(Date.now() / 1000)
  assert.equal((await call(await accessToken(context, { scope, iat: now - 120, exp: now - 1 }))).status, 401)
  assert.equal((await call(await accessToken(context, { scope, iat: now, exp: now + 86401 }))).status, 401)
  await adopt(2, { paused: true })
  assert.equal((await call(token)).error.code, 'agents_paused')
  await adopt(3)
  assert.deepEqual((await call(token)).result.structuredContent.released, target.item_ids)
  const audit = (await paired.json('owner', '/app/api/agent-overview')).body.recent
  const entry = audit.find(row => row.tool === 'stump.calendar.plan' && row.outcome === 'done')
  assert.deepEqual([entry.decision, entry.agent.id, entry.consent], ['autonomous', context.agentId, context.consent])
  assert.deepEqual(entry.classes.map(fact => fact.class).sort(), ['external', 'live'])

  // The link opens imports for an agent whose token may import. The owner can turn them off, for every agent at once.
  const mover = await accessToken(context, { scope: 'stump:import' })
  const move = args => paired.mcp(mover, 'stump.data.import', args), state = async () => (await paired.json('owner', '/app/api/agent-overview')).body.imports
  const turn = (choice, who = 'owner') => paired.json(who, '/agents/api/imports/' + choice, {})
  const posts = text => ({ action: 'import_plan', source: 'posts', file: { name: 'posts.json', text: JSON.stringify({ format: 'stump-posts', from: 'Metricool', time_zone: 'UTC',
    accounts: [{ id: 'blue', network: 'bluesky', handle: 'winter.example' }], posts: [{ id: 'p1', account: 'blue', status: 'draft', text }] }) } })
  assert.equal(await state(), 'open')
  const first = (await move(posts('The hall reopens in March.'))).result.structuredContent, apply = { action: 'import_apply', plan_id: first.plan_id }
  assert.equal((await turn('off', 'stranger')).status, 401)
  assert.deepEqual((await turn('off')).body, { imports: 'off' })
  for (const args of [posts('The hall reopens in April.'), apply]) assert.equal((await move(args)).error.code, 'imports_closed')
  assert.deepEqual((await move({ action: 'import_status', source: 'posts' })).result.structuredContent.pending.plan_id, first.plan_id, 'how an import stands can still be read')
  assert.deepEqual([(await turn('on')).body.imports, await state()], ['open', 'open'])
  let moved; do moved = (await move(apply)).result.structuredContent; while (!moved.done)
  await turn('off')
  let taken; do taken = (await move({ ...apply, undo: true })).result.structuredContent; while (!taken.done)
  assert.equal(taken.state, 'undone', 'an import can be taken back while the switch is off')
  await adopt(4, { revoked: { agents: [], consents: [context.consent] } })
  assert.equal((await call(token)).status, 401)
  await paired.scheduled(next * 1000)
  const get = () => paired.action('owner', 'stump.drafts.revise', { action: 'get', item_id: item.id })
  assert.equal((await get()).body.result.hold.kind, 'agent_revoked')
  const reader = await accessToken(context, { scope: 'stump:drafts', consent: 'reader-consent' })
  assert.equal((await paired.mcp(reader, 'stump.drafts.revise', list)).status, 200)
  assert.equal((await sync({ ...settings, rev: 2, detached: true, jti: crypto.randomUUID() })).status, 200)
  assert.equal((await paired.mcp(reader, 'stump.drafts.revise', list)).status, 401)
})

test('erasing a person: an engager leaves findings, the inbox and offers, a journalist their record and route while pitches keep an anonymised reference, each company post naming them is asked to be deleted, and a legal hold keeps its entry', async () => {
  const owner = await app.owner()
  const watch = await act('stump.watches.manage', { action: 'create', name: 'Synthwell', terms: { any: ['synthwell'] }, sources: [{ kind: 'hn' }] })
  const findings = async () => (await act('stump.findings.work', { action: 'list', watch_id: watch.id })).items.map(finding => finding.author).sort()
  assert.deepEqual(await findings(), ['synthetic-alice', 'synthetic-bob'])
  const savedFinding = (await act('stump.findings.work', { action: 'list', watch_id: watch.id })).items.find(finding => finding.author === 'synthetic-alice')
  const reference = 'https://docs.example.test/bookings'
  const idea = await act('stump.ideas.manage', { action: 'create', finding_id: savedFinding.id, notes: 'Write about booked appointments.', links: [savedFinding.url, reference] })
  const { draft } = await act('stump.ideas.manage', { action: 'convert', idea_id: idea.id })
  assert.deepEqual((await act('stump.drafts.revise', { action: 'get', item_id: draft.id })).sources.map(source => source.url), [savedFinding.url, reference])
  // The engager offer the inbox writes (migration 0500), already sent to Orbit.
  await app.db.prepare(`INSERT INTO stump_stack_offers(id,seed,kind,network,handle,post_url,occurred_at,created_at,state,sent_at,outcome) VALUES('o1','orbit','engager','x','synthetic-alice','https://x.com/synthetic-alice/status/9',1,1,'sent',2,?)`)
    .bind(JSON.stringify({ ok: true, status: 201, detail: { orbit_signal_id: 'synthetic-signal-1', event_id: 'stump-engager-o1' } })).run()
  // An agent reads the findings with a key before the erasure.
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules } }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic reader' })).body
  const read = () => app.mcp(agent.token, 'stump.findings.work', { action: 'list', watch_id: watch.id, idempotency_key: 'synthetic-read-1' })
  assert.match(JSON.stringify((await read()).result.structuredContent), /synthetic-alice/)
  // What the inbox read from the company's X account: the engager's mention, and someone else's.
  for (const [id, handle] of [['i1', 'Synthetic-Alice'], ['i2', 'synthetic-bob']]) await app.db.prepare(`INSERT INTO stump_inbox_items(id,account_id,network,network_id,kind,url,text,author_handle,engaged_first,offer_id,received_at)
    VALUES(?,'a1','x',?,'mention',?,'@synthwellhq thanks',?,1,?,1)`).bind(id, id, `https://x.com/${handle}/status/${id}`, handle, id === 'i1' ? 'o1' : null).run()
  // A different person with the same name on Bluesky.
  await app.db.prepare(`INSERT INTO stump_stack_offers(id,seed,kind,network,handle,post_url,occurred_at,created_at) VALUES('o2','orbit','engager','bluesky','synthetic-alice','https://bsky.app/profile/synthetic-alice/post/9',1,1)`).run()
  await plan(JSON.stringify({ format: 'buffer-api-v1', profiles: [{ id: 'p-m', service: 'mastodon', service_username: 'synthwell', timezone: 'UTC' }],
    updates: { 'p-m': { sent: [{ id: 'ms1', status: 'sent', text: '@synthetic-alice asked, we answered.', sent_at: at(22, 9), service_update_id: '77', service_link: 'https://mastodon.example/@synthwell/77' },
      { id: 'ms2', status: 'sent', text: 'cc @synthetic-alice@mastodon.example on exports.', sent_at: at(23, 9), service_update_id: '78', service_link: 'https://mastodon.example/@synthwell/78' }] } } }))
    .then(planned => until('apply', planned.body, ['completed']))
  const naming = (await act('stump.ledger.search', { action: 'search', q: 'synthetic-alice' })).items
  assert.equal(naming.length, 2)
  const held = naming.find(entry => entry.text.startsWith('@synthetic-alice asked'))
  await act('stump.ledger.correct', { action: 'legal_hold', entry_id: held.id, reason: 'Dispute on file' })

  // What a backup made now holds of them.
  // An installation restored from a backup counts its erasures afresh, so an older backup can hold as high a count.
  const older = await archived('older'), counted = await archived('counted', { epoch: 9 }), backup = {}
  for (const [table, where] of [['stump_findings', "author='synthetic-alice'"], ['stump_stack_offers', "id='o1'"], ['stump_inbox_items', "id='i1'"]]) backup[table] = (await app.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all()).results
  // A finished restore leaves the archive it read in the database.
  await app.db.batch([app.db.prepare("INSERT INTO rer_portability_jobs(id,kind,actor,phase,metadata) VALUES('restored','import','rer-cli','complete','{}')"),
    app.db.prepare("CREATE TABLE rer_portability_stage_1 AS SELECT author FROM stump_findings WHERE author='synthetic-alice'")])
  const erased = await act('stump.data.erase', { action: 'erase', subject: { kind: 'engager', handles: { hn: 'synthetic-alice', x: '@synthetic-alice', mastodon: 'synthetic-alice@mastodon.example' } } })
  assert.deepEqual(erased.deletion_requests.map(request => request.ledger_id).sort(), naming.map(entry => entry.id).sort())
  assert.ok(erased.deletion_requests.every(request => request.network && request.outcome))
  assert.equal(erased.deletion_requests.find(request => request.ledger_id === held.id).outcome, 'kept')
  assert.deepEqual(await findings(), ['synthetic-bob'])
  const retained = await act('stump.ideas.manage', { action: 'get', idea_id: idea.id })
  assert.deepEqual([retained.finding, retained.title, retained.notes, retained.links, retained.draft], [null, 'Erased finding', idea.notes, [reference], draft])
  assert.deepEqual((await act('stump.drafts.revise', { action: 'get', item_id: draft.id })).sources, [{ url: reference }])
  assert.deepEqual((await act('stump.stack.send', { action: 'offers' })).items.map(offer => offer.id), ['o2'], 'each handle is matched on its own network only')
  assert.deepEqual([(await app.db.prepare('SELECT id FROM stump_inbox_items ORDER BY id').all()).results.map(row => row.id), erased.removed.inbox_items], [['i2'], 1], 'the engager leaves the inbox')
  assert.deepEqual((await app.db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'rer_portability_stage_*'").all()).results, [], 'what a restore left of them goes too')
  const kept = await act('stump.ledger.search', { action: 'get', entry_id: held.id })
  assert.deepEqual([kept.text, kept.legal_hold.reason], [held.text, 'Dispute on file'])
  assert.deepEqual(erased.sent_to_seeds, [{ offer_id: 'o1', seed: 'orbit', sent_at: new Date(2).toISOString(), event_id: 'stump-engager-o1', signal_id: 'synthetic-signal-1', outcome: 'manual' }], 'what Orbit already holds is listed')
  // The engager stays erased: the agent's earlier read answers current records, and later polls and a backfill do not collect them again.
  assert.doesNotMatch(JSON.stringify((await read()).result), /synthetic-alice/)
  assert.equal((await act('stump.watches.manage', { action: 'poll', watch_id: watch.id })).added, 0)
  assert.equal((await act('stump.watches.manage', { action: 'backfill', watch_id: watch.id })).added, 0)
  assert.deepEqual(await findings(), ['synthetic-bob'])

  // The journalist arrives from an outreach list too: their venue, and a pitch entry aimed at it.
  const outreach = `---
date: "2026-10-19"
---
## Synthwell

### journalist-jordanreed-1 — Pitch
- seed: Synthwell
- platform: Email
- status: editorial
- priority: high
- post_type: pitch
- human_written_required: false
- rules_urls: []
- evidence_urls: []
- sources: []
- seeds: []
- venue_id: journalist-jordanreed
- why: Jordan Reed covers clinic software
- notes: Jordan prefers mornings

#### Draft

\`\`\`
Hi Jordan, recurring bookings for small clinics shipped today.
\`\`\`

## Venue directory

### journalist-jordanreed — Jordan Reed
- url: https://example.com/staff/jordan-reed
- platform: Email
- status: editorial
- audience: Jordan Reed's readers
- seeds: ["Synthwell"]
`
  const listDoor = async (verb, body) => { const response = await app.request('owner', `/api/operator/import/${verb}?source=outreach-md`, { method: 'POST', body: JSON.stringify(body) }); return { status: response.status, body: await response.json() } }
  const uploadList = async () => {
    const bytes = Buffer.from(outreach), sha = value => createHash('sha256').update(value).digest('hex')
    const upload = await listDoor('uploads', { name: 'outreach.md', bundleSha256: sha(bytes), totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: sha(bytes), base64: bytes.toString('base64') })
    assert.equal(upload.status, 200, JSON.stringify(upload.body))
    return listDoor('plan', { uploadId: upload.body.uploadId })
  }
  const listed = await uploadList()
  assert.equal(listed.status, 200, JSON.stringify(listed.body))
  assert.deepEqual([listed.body.summary.venues, listed.body.summary.entries], [1, 1], JSON.stringify(listed.body))
  let applied
  for (let round = 0; round < 50 && applied?.job?.state !== 'completed'; round++) applied = (await listDoor('apply', { planId: listed.body.planId, reviewedFingerprint: listed.body.fingerprint })).body
  assert.equal(applied.job.state, 'completed', JSON.stringify(applied))
  assert.equal((await act('stump.drafts.revise', { action: 'list', q: 'Jordan' })).total, 1)

  const contact = await act('stump.press.contacts', { action: 'create', kind: 'journalist', name: 'Jordan Reed', contact_route: { kind: 'email', value: 'synthetic-stump-reporter@example.com', source_url: 'https://example.com/staff', read_at: '2026-10-30' } })
  const pitch = await act('stump.drafts.write', { action: 'create', format: 'pitch', person_id: owner.id, recipient: { contact_id: contact.id }, subject: 'JORDAN REED: recurring bookings', text: 'Hi Jordan, recurring bookings shipped today.', prompt: 'Pitch Jordan Reed on recurring bookings' })
  const sharePitch = revision => act('stump.drafts.share', { action: 'create', item_id: pitch.id, revision, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
  const opening = new URL((await sharePitch(1)).url).pathname
  assert.match(await (await app.request('outside', opening)).text(), /Hi Jordan/)
  await act('stump.drafts.revise', { action: 'save', item_id: pitch.id, parts: ['Hi jordan reed,', 'Recurring bookings shipped today.'] })
  // Calls an agent left waiting for the owner: one with the journalist's name, one with only their address, one about somebody else.
  const personal = [...rules, { id: 'routes', class: 'sensitive', do: 'approval', approver: ['role:owner'], wait: 'P1D' }]
  assert.equal((await app.json('owner', '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: personal } }, 'PUT')).status, 200)
  const hold = (name, value) => app.mcp(agent.token, 'stump.press.contacts', { action: 'create', kind: 'journalist', name, idempotency_key: 'hold-' + value.length, contact_route: { kind: 'email', value, source_url: 'https://example.com/staff', read_at: '2026-10-30' } })
  const holds = [['Jordan Reed', 'other@example.com'], ['News desk', 'synthetic-stump-reporter@example.com'], ['Robin Vale', 'robin.vale@example.com']], waiting = []
  for (const [name, value] of holds) waiting.push((await hold(name, value)).result._meta['com.runeditrun/approval'].id)
  const heldRow = async id => { const row = await app.db.prepare('SELECT state,saved FROM agent_door_approvals WHERE id=?').bind(id).first(); return { state: row.state, saved: JSON.parse(row.saved) } }
  // An erasure that waits for the owner says what it does and never who it is about, nor the list or key an earlier one left.
  const list = (await act('stump.data.erase', { action: 'export' })).erasures
  // An agent's own read of that list waits under the policy for personal data, and its page says nobody is erased.
  const { id: reading } = (await app.mcp(agent.token, 'stump.data.erase', { action: 'export', idempotency_key: 'hold-erasure-export' })).result._meta['com.runeditrun/approval']
  assert.match((await app.json('owner', '/agents/api/approvals/' + reading)).body.approval.summary.target.name, /erases nobody$/)
  for (const [name, args] of [['subject', { action: 'erase', subject: { kind: 'engager', handles: { x: 'synthetic-waiting' } } }], ['list', { action: 'reapply', erasures: list }]]) {
    const { id } = (await app.mcp(agent.token, 'stump.data.erase', { ...args, idempotency_key: 'hold-erasure-' + name })).result._meta['com.runeditrun/approval']
    const { summary } = (await app.json('owner', '/agents/api/approvals/' + id)).body.approval
    assert.match(summary.target.name, /^Erase /); assert.equal(summary.items.length, 1)
    assert.doesNotMatch(JSON.stringify(summary), new RegExp(`synthetic-waiting|${list.key}|${list.people[0].digest}`), name)
    assert.ok(!JSON.stringify((await heldRow(id)).saved).includes(list.key), 'the key waits sealed')
  }
  backup.stump_press_contacts = (await app.db.prepare('SELECT * FROM stump_press_contacts WHERE id=?').bind(contact.id).all()).results
  const journalist = await act('stump.data.erase', { action: 'erase', subject: { kind: 'journalist', contact_id: contact.id } })
  for (const index of [0, 1]) {
    const { state, saved } = await heldRow(waiting[index])
    assert.deepEqual([state, saved.args, saved.summary], ['refused', undefined, { withheld: ['erased'] }])
    assert.equal((await hold(...holds[index])).error?.code, 'subject_erased', 'a waiting call that named them never runs')
  }
  assert.deepEqual([(await heldRow(waiting[2])).state, (await heldRow(waiting[2])).saved.args.name], ['pending', 'Robin Vale'])
  // Nobody decides the third: the scheduled clean-up lets go of what it carried.
  await app.scheduled(Date.now() + 2 * 86_400_000)
  const lapsed = await heldRow(waiting[2])
  assert.deepEqual([lapsed.state, lapsed.saved.args, /robin/i.test(JSON.stringify(lapsed.saved))], ['expired', undefined, false])
  assert.equal(journalist.removed.press_contacts, 1)
  assert.equal((await app.action('owner', 'stump.press.contacts', { action: 'get', contact_id: contact.id })).body.code, 'not_found')
  const anonymised = await act('stump.drafts.revise', { action: 'get', item_id: pitch.id })
  assert.match(anonymised.recipient.erased, /^erasure:/)
  const revisions = await act('stump.drafts.revise', { action: 'diff', item_id: pitch.id, from: 1, to: 2 })
  assert.doesNotMatch(JSON.stringify([anonymised, revisions]), /jordan|reed/i, 'the pitch and its revisions keep no form of the name')
  assert.equal((await app.request('outside', opening)).status, 404)
  const shared = await act('stump.drafts.share', { action: 'list', item_id: pitch.id })
  assert.deepEqual(shared.links.map(link => link.status), ['revoked'])
  assert.deepEqual(shared.history.map(event => event.reason), ['preview_opened'])
  const reshare = await app.request('outside', new URL((await sharePitch(2)).url).pathname)
  assert.equal(reshare.status, 200)
  assert.doesNotMatch(await reshare.text(), /jordan|reed/i)
  assert.equal((await act('stump.drafts.revise', { action: 'list', q: 'Jordan' })).total, 0)
  // Nothing Stump keeps names them, the import's copies and the uploaded list included, and the same list is refused again.
  const tables = (await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all()).results.map(row => row.name)
  const cells = value => typeof value === 'string' ? [value, ...(/^[A-Za-z0-9+/=]{24,}$/.test(value) ? [Buffer.from(value, 'base64').toString('utf8')] : [])]
    : value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? [Buffer.from(value instanceof ArrayBuffer ? value : value.buffer).toString('utf8')] : []
  const holding = []
  for (const table of tables) for (const row of (await app.db.prepare(`SELECT * FROM "${table}"`).all()).results) if (Object.values(row).flatMap(cells).some(text => /jordan/i.test(text))) holding.push(table)
  assert.deepEqual([...new Set(holding)], [])
  assert.equal((await uploadList()).body.error, 'source_erased')

  // `rer import --journal` with a later backup does not bring an older one back: it says to restore the later one.
  const later = await archived('later'), rest = refusesOlderBackup({ import: async () => 'restored' })
  for (const path of [older, counted]) await assert.rejects(commandAdapter.portability.import({ path, journal: later }), error => error.exitCode === 4 && /someone was erased after .* Restore the later backup alone/.test(error.message))
  assert.deepEqual([await rest.import({ path: older }), await rest.import({ path: later, journal: later })], ['restored', 'restored'])

  // A backup made before both erasures is restored: the people are back and the erasures unknown, until they are applied again.
  const { erasures } = await act('stump.data.erase', { action: 'export' })
  assert.doesNotMatch(JSON.stringify(erasures), /alice|jordan/i, 'the list names nobody')
  for (const table of ['stump_erased_authors', 'stump_erased_findings', 'stump_erasure_key']) await app.db.prepare(`DELETE FROM ${table}`).run()
  for (const [table, rows] of Object.entries(backup)) for (const row of rows) await app.db.prepare(`INSERT INTO ${table}(${Object.keys(row)}) VALUES(${Object.keys(row).map(() => '?')})`).bind(...Object.values(row)).run()
  assert.deepEqual(await findings(), ['synthetic-alice', 'synthetic-bob'])
  // Someone else of the same name, at another publication, is in the backup too.
  const namesake = await act('stump.press.contacts', { action: 'create', kind: 'journalist', name: 'Jordan Reed', publication: 'Another Paper', contact_route: { kind: 'email', value: 'synthetic-stump-namesake@example.com', source_url: 'https://example.org/staff', read_at: '2026-10-30' } })
  const again = await act('stump.data.erase', { action: 'reapply', erasures })
  assert.deepEqual(again.erased.map(person => [person.earlier_erasure_id, person.kind]).sort(), [[erased.erasure_id, 'engager'], [journalist.erasure_id, 'journalist']].sort())
  assert.deepEqual([again.kept_out, again.same_name_contacts], [2, [namesake.id]])
  assert.equal((await act('stump.press.contacts', { action: 'get', contact_id: namesake.id })).name, 'Jordan Reed')
  await app.db.prepare('DELETE FROM stump_press_contacts WHERE id=?').bind(namesake.id).run()
  for (const table of Object.keys(backup)) assert.doesNotMatch(JSON.stringify((await app.db.prepare(`SELECT * FROM ${table} WHERE id<>'o2'`).all()).results), /synthetic-alice|jordan/i, table)
  assert.equal((await act('stump.watches.manage', { action: 'backfill', watch_id: watch.id })).added, 0)
  assert.deepEqual(await findings(), ['synthetic-bob'], 'someone else stays, and later polls keep the erased person out')

  // Without an erasure in between, a backup made before a stop is refused too, naming it. What was lifted, or only added, refuses nothing.
  const person = await act('stump.team.manage', { action: 'invite', email: app.email('leaver'), display_name: 'Synthetic Leaver', role: 'editor', connection: 'employee' })
  const venue = await act('stump.venues.manage', { action: 'create', kind: 'forum', name: 'Synthetic stop forum', url: 'https://stop.example.test/' })
  const planned = await act('stump.drafts.write', { action: 'create', format: 'post', network: 'x', text: 'A planned word about the autumn timetable.' })
  const account = await app.db.prepare("SELECT id FROM stump_accounts WHERE state<>'disconnected' LIMIT 1").first('id')
  const claim = await act('stump.brand.manage', { action: 'claim_create', kind: 'banned', text: 'the only one', reason: 'Nobody can show it.', owner_id: (await app.json('owner', '/app/api/me')).body.person.id })
  await app.db.prepare("INSERT INTO stump_changelog_feeds(id,url,next_poll_at) VALUES('feed','https://feed.example.test/',9e15)").run()
  const sql = (statement, ...values) => app.db.prepare(statement).bind(...values).run()
  await sql("UPDATE stump_items SET state='paused' WHERE id=?", planned.id)
  await sql(`INSERT INTO agent_door_standing_approvals(id,business,installation,owner,native_owner,surface,rule,classes,granted_at,granted_by_approval) VALUES('yes','','','','','stump.post','stump.post','[]','2026-12-01','')`)
  const free = { id: 'known', class: 'external', counterparty: 'known', do: 'autonomous' }
  const policy = (external, known) => ({ schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'rest', class: '*', do: 'autonomous' },
    { id: 'out', class: 'external', do: external, ...external === 'approval' ? { approver: ['role:owner'], wait: 'P30D' } : {} }, ...known ? [free] : []] })
  const answer = async (external, known = true) => assert.equal((await app.json('owner', '/agents/api/policy', { document: policy(external, known) }, 'PUT')).status, 200)
  const agents = async paused => assert.equal((await app.json('owner', '/agents/api/pause', { paused })).status, 200)
  await answer('autonomous')
  const stops = [
    ['a pause of publishing', () => act('stump.calendar.pause', { action: 'pause', scope: 'all' })],
    ['a pause of agents', () => agents(true)],
    ['a stricter answer for agents', () => answer('approval')],
    ['a stricter answer for agents', () => answer('approval', false)],
    ['a lasting yes taken back', () => sql("UPDATE agent_door_standing_approvals SET revoked_at='2026-12-02',revoked_by='' WHERE id='yes'")],
    ['a revoked agent', () => sql('UPDATE agent_door_agents SET revoked=1')],
    ['a blocked author', () => act('stump.watches.manage', { action: 'block_author', handle: 'synthetic-noise' })],
    ['an excluded venue', () => act('stump.venues.manage', { action: 'exclude', venue_id: venue.id, reason: 'They asked us to leave.', alternative: 'Our own page.' })],
    ['a disconnected account', () => act('stump.accounts.connect', { action: 'disconnect', account_id: account })],
    ['a planned post discarded', async () => { for (const change of [{ action: 'save', text: planned.text }, { action: 'discard' }]) await act('stump.drafts.revise', { ...change, item_id: planned.id }) }],
    ['a removed teammate', () => act('stump.team.manage', { action: 'remove', person_id: person.id })],
    ['imports turned off', () => turnImports(app.db, false)],
    ['a revoked signing key', () => sql("INSERT INTO ik_door_revoked_keys(installation_id,kid) VALUES('stump','old')")],
    ['mail somebody turned off', () => act('stump.calendar.notices', { action: 'set_mail', on: false })],
    ['a changelog no longer read', () => sql('UPDATE stump_changelog_feeds SET connected=0')],
    ['a muted watch', () => act('stump.watches.manage', { action: 'mute', watch_id: watch.id, muted: true })],
    ['a retired claim', () => act('stump.brand.manage', { action: 'claim_retire', claim_id: claim.id })],
    ['a stop from the Business', () => sql("INSERT INTO bs_settings(singleton,stopped,token) VALUES(1,1,'')")],
  ]
  const first = await archived('first')
  let before = first
  for (const [index, [name, stop]] of stops.entries()) {
    await stop()
    const after = await archived(`stop-${index}`)
    await assert.rejects(commandAdapter.portability.import({ path: before, journal: after }),
      error => error.exitCode === 4 && error.message.includes(`does not: ${name}. `) && /Restore the later backup alone/.test(error.message), name)
    before = after
  }
  await assert.rejects(rest.import({ path: first, journal: before }), error => stops.every(([name]) => error.message.includes(name)))
  await act('stump.calendar.pause', { action: 'resume', scope: 'all' })
  await agents(false)
  await answer('autonomous')
  await act('stump.watches.manage', { action: 'unblock_author', handle: 'synthetic-noise' })
  await act('stump.drafts.write', { action: 'create', format: 'post', network: 'x', text: 'A new draft since then.' })
  const lifted = await archived('lifted')
  assert.deepEqual([await rest.import({ path: before, journal: lifted }), await rest.import({ path: lifted, journal: before }), await rest.import({ path: first })], ['restored', 'restored', 'restored'])
})
