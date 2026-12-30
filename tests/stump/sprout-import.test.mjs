import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const fixture = await readFile(new URL('./fixtures/sprout-post-performance.csv', import.meta.url))
const source = 'sprout-social'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

const door = (app, verb, body, who = 'owner') => app.json(who, `/api/operator/import/${verb}?source=${source}`, body)

async function upload(app, bytes) {
  const hash = sha256(bytes)
  const response = await door(app, 'uploads', { name: 'Post Performance.csv', bundleSha256: hash, totalBytes: bytes.length,
    totalChunks: 1, index: 0, chunkSha256: hash, base64: bytes.toString('base64') })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body.uploadId
}

async function plan(app, bytes) {
  const response = await door(app, 'plan', { uploadId: await upload(app, bytes) })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body
}

async function finish(app, verb, plan, state) {
  const body = { planId: plan.planId, ...(verb === 'apply' ? { reviewedFingerprint: plan.fingerprint } : {}) }
  for (let round = 0; round < 50; round++) {
    const response = await door(app, verb, body)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    if (response.body.job?.state === state) return response.body
  }
  assert.fail(`${verb} did not reach ${state}`)
}

async function ledger(app) {
  const response = await app.action('owner', 'stump.ledger.search', { action: 'search' })
  assert.equal(response.status, 200)
  return response.body.result.items
}

test('a Sprout Post Performance report is reviewed, applied, reconciled, re-imported and undone through the owner door', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()

  assert.equal((await door(app, 'status', {}, 'signed-out')).status, 401)
  assert.equal((await app.request('owner', '/app/import')).status, 200)
  const wrongOrigin = await app.request('owner', `/api/operator/import/status?source=${source}`, {
    method: 'POST', body: '{}', headers: { origin: 'https://other-company.example' },
  })
  assert.equal(wrongOrigin.status, 403)
  const email = app.email('sprout-editor')
  const invite = await app.action('owner', 'stump.team.manage', {
    action: 'invite', email, display_name: 'Juniper Editor', role: 'editor', connection: 'employee',
  })
  assert.equal(invite.status, 200, JSON.stringify(invite.body))
  assert.equal(await app.signIn('editor', email), 303)
  assert.equal((await door(app, 'status', {}, 'editor')).status, 403)

  const wrong = await door(app, 'plan', { uploadId: await upload(app, Buffer.from('Date,Impressions\n11/18/2026,5\n')) })
  assert.equal(wrong.body.error, 'source_raw_reader_failed')
  assert.match(wrong.body.details.reason, /Post Performance CSV/)

  const first = await plan(app, fixture)
  assert.equal(first.summary.created, 9)
  assert.equal(first.rejected.length, 6)
  assert.deepEqual(first.omittedColumns, ['Post Type', 'Content Type', 'Linked Content', 'Tags'])
  assert.ok(first.newPosts.some(row => row.by === 'Maya Chen · Juniper Tools · Sprout Social' && row.metrics.impressions === 1204))
  for (const reason of [/Duplicate Post ID/, /invalid publication Date/, /Post ID and Profile/, /web URL/, /Invalid count/, /Stories/]) {
    assert.ok(first.rejected.some(row => reason.test(row.reason) && /^Line \d+:/.test(row.reason)), String(reason))
  }
  assert.deepEqual(await ledger(app), [], 'review writes no Ledger entries')
  const badApply = await door(app, 'apply', { planId: first.planId, reviewedFingerprint: '0'.repeat(64) })
  assert.ok(badApply.status >= 400)
  await finish(app, 'apply', first, 'completed')

  const entries = await ledger(app)
  assert.equal(entries.length, 9)
  const launch = entries.find(row => row.network_id === '1991123456789012345')
  assert.deepEqual([launch.network, launch.route, launch.state, launch.account_id, launch.person_id, launch.confirmation],
    ['x', 'published', 'posted', null, null, null])
  assert.equal(launch.posted_at, '2026-11-18T09:05:00.000Z')
  assert.equal(launch.url, 'https://x.com/junipertools/status/1991123456789012345')
  assert.equal(launch.text, 'Maya called it "finally", and we agree. Café hours are live. ☕')
  assert.equal(launch.by, 'Maya Chen · Juniper Tools · Sprout Social')
  assert.deepEqual(launch.results, {
    source, values: { impressions: 1204, engagements: 31, reactions: 19, comments: 4, shares: 3, link_clicks: 5 }, read_at: null,
  })
  assert.match(entries.find(row => row.network === 'linkedin').text, /Montréal, thank you\.\nRead/)
  assert.equal(entries.find(row => row.network === 'pinterest').posted_at, '2026-11-16T17:03:00.000Z')
  const photo = entries.find(row => row.network === 'instagram')
  assert.equal(photo.text, '')
  assert.equal(photo.results.values.link_clicks, undefined)
  assert.equal(entries.find(row => row.network_id === '1990123456789012301').results.values.link_clicks, 0)
  assert.equal(entries.find(row => row.network_id === '1990102345678901244').url, null)

  const report = await door(app, 'reconcile', { planId: first.planId })
  assert.equal(report.status, 200, JSON.stringify(report.body))
  assert.equal(report.body.ok, true)
  assert.equal(report.body.counts.nativeTargets, 9)
  assert.equal(report.body.counts.explained, 6)
  const again = await plan(app, fixture)
  assert.equal(again.applied, true)
  assert.equal(again.planId, first.planId)
  assert.deepEqual([again.summary.created, again.summary.updated], [0, 0])
  await finish(app, 'apply', again, 'completed')
  assert.deepEqual((await ledger(app)).map(entry => entry.id), entries.map(entry => entry.id))

  const refreshed = Buffer.from(fixture.toString().replaceAll('"1,204"', '"1,500"'))
  const update = await plan(app, refreshed)
  assert.equal(update.summary.updated, 1)
  assert.equal(update.changes[0].fields.find(field => field.field === 'Metrics').after.impressions, 1500)
  await finish(app, 'apply', update, 'completed')
  assert.equal((await ledger(app)).find(row => row.id === launch.id).results.values.impressions, 1500)
  await finish(app, 'undo', update, 'undone')
  assert.equal((await ledger(app)).find(row => row.id === launch.id).results.values.impressions, 1204)

  const corrected = await app.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: launch.id, note: 'Verified against the original.' })
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body))
  const undone = await finish(app, 'undo', first, 'undone')
  assert.deepEqual(undone.kept.map(row => row.id), [launch.id])
  assert.deepEqual((await ledger(app)).map(row => row.id), [launch.id])
  const afterUndo = await plan(app, fixture)
  assert.equal(afterUndo.summary.created, 8)
  assert.deepEqual(afterUndo.existing.map(row => row.id), [launch.id])
  await finish(app, 'apply', afterUndo, 'completed')
  assert.equal((await ledger(app)).find(row => row.id === launch.id).versions.at(-1).note, 'Verified against the original.')
})

test('an All Metrics CSV keeps documented metrics and explains unsaved fields and nonpublished rows', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()

  const header = 'Date,Post ID,Network,Profile,Link,Post,Published Status,Engagement Rate (Per Impression),Dislikes,Full Video Views,Advocacy Story Views,Collaboration Type,Custom Column'
  const published = '11/18/2026,abc123,YouTube,Juniper Tools,https://www.youtube.com/watch?v=abc123,Release video,Published,2.75%,5,900,0,Standard,example'
  const scheduled = '11/18/2026,def456,YouTube,Juniper Tools,,Queued video,Scheduled,,,,,Standard,'
  const report = await plan(app, Buffer.from([header, published, scheduled].join('\r\n')))
  const metrics = { engagement_rate_per_impression: 2.75, dislikes: 5, full_video_views: 900, advocacy_story_views: 0 }
  assert.equal(report.summary.created, 1)
  assert.deepEqual(report.omittedColumns, ['Published Status', 'Collaboration Type', 'Custom Column'])
  assert.match(report.rejected[0].reason, /Line 3: Only published posts/)
  assert.deepEqual(report.newPosts[0].metrics, metrics)
  await finish(app, 'apply', report, 'completed')
  assert.deepEqual((await ledger(app)).map(row => row.results.values), [metrics])
  const exported = await app.action('owner', 'stump.ledger.search', { action: 'export_csv', network: 'youtube' })
  assert.equal(exported.status, 200)
  assert.match(exported.body.result.csv, /versions,results\n/)
  assert.match(exported.body.result.csv, /""engagement_rate_per_impression"":2\.75/)

  const narrower = await plan(app, Buffer.from([
    'Date,Post ID,Network,Profile,Link,Post,Full Video Views',
    '11/18/2026,abc123,YouTube,Juniper Tools,—,Release video,1000',
  ].join('\n')))
  assert.equal(narrower.summary.updated, 1)
  assert.deepEqual(narrower.changes[0].fields, [{
    field: 'Metrics', before: metrics, after: { ...metrics, full_video_views: 1000 },
  }])
  await finish(app, 'apply', narrower, 'completed')
  const [{ results }] = await ledger(app)
  assert.deepEqual(results.values, { ...metrics, full_video_views: 1000 })
  assert.deepEqual(results.from_earlier_report, ['advocacy_story_views', 'dislikes', 'engagement_rate_per_impression'])
  await finish(app, 'undo', narrower, 'undone')

  const dark = await door(app, 'plan', { uploadId: await upload(app, Buffer.from(
    ['Published Status:,Unpublished', header, published.replace(',Published,', ',,')].join('\n'),
  )) })
  assert.equal(dark.body.error, 'source_raw_reader_failed')
  assert.match(dark.body.details.reason, /Published Status set to Published/)
  assert.equal((await ledger(app)).length, 1)
})

test('separate report date ranges add history and Undo keeps a later Ledger correction', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const header = 'Date,Post ID,Network,Profile,Link,Post,Impressions'
  const report = (date, ids) => Buffer.from([header, ...ids.map(id =>
    `${date},${id},X,Juniper Tools,https://x.com/juniper/status/${id},Post ${id},10`,
  )].join('\n'))

  const earlier = await plan(app, report('11/14/2026', Array.from({ length: 125 }, (_, i) => 1000 + i)))
  assert.equal(earlier.summary.created, 125)
  await finish(app, 'apply', earlier, 'completed')
  const checked = await door(app, 'reconcile', { planId: earlier.planId })
  assert.equal(checked.status, 200, JSON.stringify(checked.body))
  assert.equal(checked.body.counts.nativeTargets, 125)

  const later = await plan(app, report('11/16/2026', [2000]))
  assert.deepEqual([later.summary.created, later.summary.gone], [1, 125])
  await finish(app, 'apply', later, 'completed')
  const entries = await ledger(app)
  assert.equal(entries.length, 126)
  const entry = entries.find(row => row.network_id === '2000')
  assert.equal((await app.action('owner', 'stump.ledger.correct', {
    action: 'correct', entry_id: entry.id, note: 'Kept after importing the later date range.',
  })).status, 200)
  const undone = await finish(app, 'undo', later, 'undone')
  assert.deepEqual(undone.kept.map(row => row.id), [entry.id])
  await finish(app, 'undo', earlier, 'undone')
  assert.deepEqual((await ledger(app)).map(row => row.id), [entry.id])
})

test('person erasure withdraws Sprout source records and preserves the native Ledger and legal holds', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const contents = Buffer.from([
    'Date,Post ID,Network,Profile,Link,Post,Sent by',
    '11/18/2026,1100,X,Juniper Tools,https://x.com/juniper/status/1100,Release note,@synthetic-sprout-engager',
    '11/18/2026,1200,LinkedIn,Juniper Tools,,Feature announcement,Casey Roe',
    '11/18/2026,1300,LinkedIn,Juniper Tools,,Demo recording,Unrelated Author',
  ].join('\n'))
  const imported = await plan(app, contents)
  await finish(app, 'apply', imported, 'completed')

  const unrelated = await app.action('owner', 'stump.data.erase', {
    action: 'erase', subject: { kind: 'engager', handles: { x: 'absent-user' } },
  })
  assert.equal(unrelated.status, 200, JSON.stringify(unrelated.body))
  assert.equal(unrelated.body.result.removed.import_records, 0)
  assert.equal((await door(app, 'reconcile', { planId: imported.planId })).body.ok, true)

  const erased = await app.action('owner', 'stump.data.erase', {
    action: 'erase', subject: { kind: 'engager', handles: { x: 'synthetic-sprout-engager' } },
  })
  assert.equal(erased.status, 200, JSON.stringify(erased.body))
  assert.equal(erased.body.result.removed.import_records, 1)
  const entries = await ledger(app)
  assert.equal(entries.find(row => row.network_id === '1100').by, 'Juniper Tools · Sprout Social')
  const heldId = entries.find(row => row.network_id === '1200').id
  assert.equal((await app.action('owner', 'stump.ledger.correct', {
    action: 'legal_hold', entry_id: heldId, reason: 'Retain the recorded attribution.',
  })).status, 200)
  const contact = await app.action('owner', 'stump.press.contacts', {
    action: 'create', kind: 'journalist', name: 'Casey Roe',
    contact_route: { kind: 'email', value: 'casey@example.com', source_url: 'https://example.com/staff', read_at: '2026-11-01' },
  })
  assert.equal(contact.status, 200, JSON.stringify(contact.body))
  const journalist = await app.action('owner', 'stump.data.erase', {
    action: 'erase', subject: { kind: 'journalist', contact_id: contact.body.result.id },
  })
  assert.equal(journalist.status, 200, JSON.stringify(journalist.body))
  assert.equal(journalist.body.result.removed.import_records, 1)
  const retained = await ledger(app)
  assert.equal(retained.length, 3)
  assert.equal(retained.find(row => row.id === heldId).by, 'Casey Roe · Juniper Tools · Sprout Social')
  assert.equal(retained.find(row => row.network_id === '1300').by, 'Unrelated Author · Juniper Tools · Sprout Social')
  const repeated = await door(app, 'plan', { uploadId: await upload(app, contents) })
  assert.equal(repeated.status, 409, JSON.stringify(repeated.body))
  assert.equal(repeated.body.error, 'source_erased')
})

test('Sprout upload and plan IDs and Ledger entries stay with the company installation', async t => {
  const first = await stump({ bindings: { OWNER_EMAIL: 'juniper-owner@example.com' } })
  t.after(() => first.stop())
  const second = await stump({ bindings: { OWNER_EMAIL: 'fern-owner@example.com' } })
  t.after(() => second.stop())
  await Promise.all([first.owner(), second.owner()])
  const uploadId = await upload(first, fixture)
  const own = await door(first, 'plan', { uploadId })
  assert.equal(own.status, 200, JSON.stringify(own.body))
  await finish(first, 'apply', own.body, 'completed')

  assert.equal((await door(second, 'plan', { uploadId })).status, 404)
  for (const verb of ['status', 'apply', 'undo']) {
    const body = { planId: own.body.planId, ...(verb === 'apply' ? { reviewedFingerprint: own.body.fingerprint } : {}) }
    assert.equal((await door(second, verb, body)).status, 404, verb)
  }
  assert.deepEqual(await ledger(second), [])
  const other = await plan(second, Buffer.from(fixture.toString().replaceAll('Juniper Tools', 'Fern Works')))
  await finish(second, 'apply', other, 'completed')
  assert.equal((await ledger(second)).find(row => row.network_id === '1991123456789012345').by, 'Maya Chen · Fern Works · Sprout Social')
  await finish(first, 'undo', own.body, 'undone')
  assert.deepEqual(await ledger(first), [])
  assert.equal((await ledger(second)).length, 9)
})
