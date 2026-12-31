import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { stump } from './instance.mjs'

const fixture = await readFile(new URL('./fixtures/hootsuite-x-post-performance.csv', import.meta.url), 'utf8')
const route = (verb, source = 'hootsuite') => `/api/operator/import/${verb}?source=${source}`
const sha = value => createHash('sha256').update(value).digest('hex')
const postId = '1978034597123456001'
const ledger = (app, args = { action: 'search' }) => app.action('owner', 'stump.ledger.search', args).then(({ status, body }) => {
  assert.equal(status, 200, JSON.stringify(body))
  return body.result
})

async function upload(app, report, name = 'X-Post-performance.csv', source) {
  const bytes = Buffer.from(report), hash = sha(bytes)
  return call(app, 'uploads', { name, bundleSha256: hash, totalBytes: bytes.length,
    totalChunks: 1, index: 0, chunkSha256: hash, base64: bytes.toString('base64') }, 200, source)
}
async function call(app, verb, body, status = 200, source) {
  const result = await app.json('owner', route(verb, source), body)
  assert.equal(result.status, status, JSON.stringify(result.body))
  return result.body
}
async function finish(app, verb, plan, state, source) {
  const body = { planId: plan.planId, ...(verb === 'apply' ? { reviewedFingerprint: plan.fingerprint } : {}) }
  for (let round = 0; round < 50; round++) {
    const result = await call(app, verb, body, 200, source)
    if (result.job.state === state) return result
  }
  assert.fail(`${verb} did not reach ${state}`)
}

test('Hootsuite and Sprout keep the first Ledger entry for the same X post in either import order', async t => {
  const row = (id, impressions) => `2026-10-15,${id},X,FernDesk,https://x.com/FernDesk/status/${id},The new field guide is ready.,${impressions}`
  const reports = {
    hootsuite: ['Date,Post ID,Social Network,Profile,Post URL,Message,Impressions', row(7101, 110)],
    'sprout-social': ['Date,Post ID,Network,Profile,Link,Post,Impressions', row(7101, 330), row(7102, 220),
      '2026-10-15,7101,LinkedIn,FernDesk,,The new field guide is ready.,40'],
  }
  const other = ['x', '7102', 220, 'sprout-social']
  const linkedin = ['linkedin', '7101', 40, 'sprout-social']
  for (const { first, second, created, ranking } of [
    { first: 'hootsuite', second: 'sprout-social', created: [1, 2], ranking: [other, ['x', '7101', 110, 'hootsuite'], linkedin] },
    { first: 'sprout-social', second: 'hootsuite', created: [3, 0], ranking: [['x', '7101', 330, 'sprout-social'], other, linkedin] },
  ]) {
    const app = await stump({ restartable: true })
    t.after(() => app.stop())
    await app.owner()
    const review = async (source, csv = reports[source].join('\n')) => {
      const { uploadId } = await upload(app, csv, 'Post Performance.csv', source)
      return call(app, 'plan', { uploadId }, 200, source)
    }
    const initial = await review(first)
    await finish(app, 'apply', initial, 'completed', first)
    const before = await ledger(app)
    const original = before.items.find(item => item.network === 'x' && item.network_id === '7101')
    const later = await review(second)
    assert.deepEqual([initial.summary.created, later.summary.created], created)
    assert.equal(later.summary.updated, 0)
    assert.equal(later.summary.shared, 1)
    assert.deepEqual([later.differences.additions.length, later.differences.shared.length], [created[1], 1])
    assert.deepEqual(later.existing.map(row => row.id), [original.id])
    assert.match(later.existing[0].name, /7101/)
    assert.match(later.existing[0].reason, /already in the ledger/i)
    if (second === 'sprout-social') assert.deepEqual(later.newPosts.map(post => post.metrics.impressions), [220, 40])
    assert.deepEqual(await ledger(app), before)
    await finish(app, 'apply', later, 'completed', second)
    const report = await call(app, 'reconcile', { planId: later.planId }, 200, second)
    assert.deepEqual([report.ok, report.counts.explained], [true, 1])
    assert.deepEqual([report.counts.present, report.counts.nativeTargets, report.counts.shared], [created[1], created[1], 1])
    const identical = await review(second)
    assert.equal(identical.applied, true)
    assert.deepEqual(identical.existing, later.existing)
    const all = await ledger(app)
    assert.equal(all.total, 3)
    assert.deepEqual(all.items.find(item => item.id === original.id), original)
    const ranked = await ledger(app, { action: 'search', rank_by: 'impressions' })
    assert.deepEqual([ranked.total, ranked.unmeasured], [3, 0])
    assert.deepEqual(ranked.items.map(item => [item.network, item.network_id, item.ranked.value, item.ranked.source]), ranking)
    await finish(app, 'undo', later, 'undone', second)
    assert.deepEqual(await ledger(app), before)

    // This time withdraw the first report. The second one's account, link,
    // date, words and measurements must stand on their own.
    const sprout = second === 'sprout-social'
    const url = 'https://twitter.com/FernDesk/status/7101'
    const [header, , ...neighbors] = reports[second]
    const file = [sprout ? header : header + ',Likes',
      `2026-10-16,7101,X,FernDesk,${url},Later report,${sprout ? '330' : '110,0'}`, ...neighbors].join('\n')
    const again = await review(second, file)
    await finish(app, 'apply', again, 'completed', second)
    const correction = file.replace(/Later report,\d+/, 'Corrected report,470')
    const amended = await review(second, correction)
    assert.deepEqual([amended.summary.created, amended.summary.updated, amended.changes[0].conflict], [0, 1, false])
    const metrics = amended.changes[0].fields.find(field => field.field === (sprout ? 'Metrics' : 'results'))
    assert.equal((sprout ? metrics.before : metrics.before.values).impressions, sprout ? 330 : 110)
    await finish(app, 'apply', amended, 'completed', second)
    await app.restart()
    assert.deepEqual((await ledger(app)).items.find(item => item.id === original.id), original)
    await finish(app, 'undo', initial, 'undone', first)
    await app.restart()
    const latest = (await ledger(app)).items.find(item => item.network === 'x' && item.network_id === '7101')
    assert.deepEqual([latest.imported, latest.text, latest.results.values.impressions], [second, 'Corrected report', 470])
    await finish(app, 'undo', amended, 'undone', second)
    await app.restart()
    const remaining = await ledger(app)
    assert.equal(remaining.total, sprout ? 3 : 1)
    const post = remaining.items.find(item => item.network === 'x' && item.network_id === '7101')
    assert.deepEqual([post.imported, post.by, post.text, post.url, post.posted_at],
      [second, sprout ? 'FernDesk · Sprout Social' : 'Hootsuite', 'Later report', url, '2026-10-16T00:00:00.000Z'])
    assert.deepEqual(post.results, { source: second, read_at: null, values: sprout ? { impressions: 330 } : { impressions: 110, likes: 0 } })
    const status = await call(app, 'reconcile', { planId: again.planId }, 200, second)
    assert.deepEqual([status.ok, status.counts.present, status.counts.explained], [true, remaining.total, 0])
    const repeat = await review(second, file)
    assert.deepEqual([repeat.planId, repeat.applied, repeat.summary.unchanged, repeat.existing], [again.planId, true, remaining.total, []])
    const { csv } = await ledger(app, { action: 'export_csv', network: 'x' })
    assert.equal(csv.trim().split('\n').length, sprout ? 3 : 2)
    assert.ok(csv.includes(url) && csv.includes('Later report') && csv.includes(`""source"":""${second}""`))
    const byResult = await ledger(app, { action: 'search', rank_by: 'impressions' })
    assert.deepEqual(byResult.items.map(item => [item.network, item.network_id, item.ranked.value, item.ranked.source]),
      sprout ? [['x', '7101', 330, second], other, linkedin] : [['x', '7101', 110, second]])
    const totals = await app.action('owner', 'stump.results.read', { action: 'report', period: 'week', date: '2026-10-16' })
    assert.equal(totals.body.result.totals.posts, remaining.total)
    const lines = totals.body.result.csv.trim().split('\n').map(line => line.split(','))
    assert.equal(Number(lines.find(row => row[3] === 'total')[6]), remaining.total)
    assert.equal(Number(lines.find(row => row[3] === 'network' && row[4] === 'x')[6]), sprout ? 2 : 1)

    const updated = await review(second, correction)
    assert.deepEqual([updated.summary.created, updated.summary.updated, updated.changes[0].conflict], [0, 1, false])
    await finish(app, 'apply', updated, 'completed', second)
    const changed = await ledger(app, { action: 'get', entry_id: post.id })
    assert.deepEqual([changed.text, changed.results.values.impressions], ['Corrected report', 470])
    // A newer report that leaves a figure out keeps it and names it. A zero really in the report wins.
    const figures = async (columns, cells) => {
      const partial = await review(second, [[sprout ? 'Date,Post ID,Network,Profile,Link,Post' : 'Date,Post ID,Social Network,Profile,Post URL,Message', ...columns].join(),
        [`2026-10-16,7101,X,FernDesk,${url},Corrected report`, ...cells].join()].join('\n'))
      if (partial.summary.updated) await finish(app, 'apply', partial, 'completed', second)
      const { results } = await ledger(app, { action: 'get', entry_id: post.id })
      const top = (await ledger(app, { action: 'search', rank_by: 'impressions', network: 'x' })).items.find(item => item.id === post.id).ranked
      return { partial, results, top }
    }
    const left = await figures(['Impressions', 'Likes'], ['', '30'])
    assert.deepEqual(left.results, { source: second, read_at: null, values: { impressions: 470, likes: 30 }, from_earlier_report: ['impressions'] })
    assert.deepEqual([left.top.value, left.top.from_earlier_report], [470, true])
    assert.deepEqual((await figures(['Likes'], ['30'])).partial.summary.updated, 0)
    const zero = await figures(['Impressions', 'Likes'], ['0', '-'])
    assert.deepEqual(zero.results, { source: second, read_at: null, values: { impressions: 0, likes: 30 }, from_earlier_report: ['likes'] })
    assert.deepEqual([zero.top.value, zero.top.from_earlier_report], [0, undefined])
    await finish(app, 'undo', zero.partial, 'undone', second)
    assert.deepEqual((await ledger(app, { action: 'get', entry_id: post.id })).results, left.results)
    await finish(app, 'undo', left.partial, 'undone', second)
    assert.deepEqual((await ledger(app, { action: 'get', entry_id: post.id })).results, changed.results)
    await finish(app, 'undo', updated, 'undone', second)
    assert.deepEqual((await ledger(app)).items.find(item => item.id === post.id), post)
    await finish(app, 'undo', again, 'undone', second)
    assert.equal((await ledger(app)).total, 0)
  }
})

test('Undo does not transfer a measurement to a blank report or remove a later Ledger correction', async t => {
  const app = await stump({ restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const plan = async (source, csv) => {
    const { uploadId } = await upload(app, csv, 'Post Performance.csv', source)
    return call(app, 'plan', { uploadId }, 200, source)
  }
  const sprout = 'sprout-social'
  const first = await plan(sprout, `Date,Post ID,Network,Profile,Link,Post,Likes\n2026-10-15,${postId},X,Fern,,First,80`)
  await finish(app, 'apply', first, 'completed', sprout)
  const blank = `Date,Post ID,Social Network,Message,Likes\n2026-10-15,${postId},X,Second,`
  const second = await plan('hootsuite', blank)
  await finish(app, 'apply', second, 'completed')
  await finish(app, 'undo', first, 'undone', sprout)
  await app.restart()
  const [post] = (await ledger(app)).items
  assert.deepEqual([post.network_id, post.url, post.results], [postId, `https://x.com/i/web/status/${postId}`, null])
  const ranked = await ledger(app, { action: 'search', rank_by: 'reactions' })
  assert.deepEqual([ranked.total, ranked.unmeasured], [0, 1])
  const corrected = await app.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: post.id, text: 'Local words', note: 'Fixed the title' })
  assert.equal(corrected.status, 200)
  const conflict = await plan('hootsuite', blank + '0')
  assert.equal(conflict.changes[0].conflict, true)
  assert.equal((await call(app, 'undo', { planId: conflict.planId })).state, 'cancelled')
  const undo = await finish(app, 'undo', second, 'undone')
  assert.deepEqual(undo.kept.map(row => row.id), [post.id])
  const kept = await ledger(app, { action: 'get', entry_id: post.id })
  assert.deepEqual([kept.text, kept.results, kept.versions], ['Local words', null, corrected.body.result.versions])
})

test('a corrected X identity stops counting as a shared post and both reports can still be undone', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const source = 'sprout-social'
  const hootsuite = 'Date,Post ID,Social Network,Message,Likes\n2026-10-15,7101,X,First,80'
  const sprout = 'Date,Post ID,Network,Profile,Link,Post,Likes\n2026-10-15,7101,X,Fern,,Second,100'
  const first = await call(app, 'plan', { uploadId: (await upload(app, hootsuite)).uploadId })
  await finish(app, 'apply', first, 'completed')
  const review = async status => call(app, 'plan', { uploadId: (await upload(app, sprout, 'Sprout.csv', source)).uploadId }, status, source)
  const second = await review(200)
  await finish(app, 'apply', second, 'completed', source)
  const [post] = (await ledger(app)).items
  const corrected = await app.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: post.id,
    note: 'Correct post identifier', network_id: '7800', url: 'https://x.com/fern/status/7800' })
  assert.equal(corrected.status, 200)
  const receipt = await call(app, 'reconcile', { planId: second.planId }, 200, source)
  assert.deepEqual([receipt.ok, receipt.counts.nativeTargets, receipt.sourceIds[0].status], [false, 0, 'mismatched'])
  assert.equal((await review(409)).error, 'x_report_review_required')
  await finish(app, 'undo', first, 'undone')
  await finish(app, 'undo', second, 'undone', source)
  assert.deepEqual((await ledger(app)).items.map(post => post.network_id), ['7800'])
})

test('Hootsuite X Post performance imports published history once, reports skipped rows and isolates company ledgers', async t => {
  const company = await stump()
  t.after(() => company.stop())
  await company.owner()

  const alias = await company.request('owner', '/app/import')
  assert.equal(alias.status, 200)
  const page = await company.request('owner', '/app/settings/import')
  assert.equal(page.status, 200)
  assert.equal((await company.json('signed-out', route('status'), {})).status, 401)
  const wrongOrigin = await company.request('owner', route('status'), {
    method: 'POST', headers: { origin: 'https://another-company.example' }, body: '{}',
  })
  assert.equal(wrongOrigin.status, 403)
  const email = company.email('editor')
  const invitation = await company.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: 'Synthetic Editor', role: 'editor', connection: 'employee' })
  assert.equal(invitation.status, 200, JSON.stringify(invitation.body))
  assert.equal(await company.signIn('editor', email), 303)
  assert.equal((await company.json('editor', route('status'), {})).status, 403)

  const bad = await upload(company, 'Date,Page followers\n2026-10-14,83\n')
  const refused = await call(company, 'plan', { uploadId: bad.uploadId }, 422)
  assert.match(refused.details.reason, /Post ID, Date and Message/u)
  const archive = zipSync({
    'Post performance/X posts.csv': Buffer.from(fixture),
    'Post performance/Impressions.csv': Buffer.from('Date,Impressions\n2026-10-13,1250\n'),
  })
  const file = await upload(company, archive, 'Post-performance.zip')
  const plan = await call(company, 'plan', { uploadId: file.uploadId })
  assert.equal(plan.summary.created, 10)
  assert.equal(plan.summary.sourceRecords, 14)
  assert.deepEqual(plan.summary.skippedFiles, ['Post performance/Impressions.csv'])
  assert.deepEqual(plan.rejected.map(row => row.reason.match(/on line \d+: (\w+)/u)?.[1]), ['Duplicate', 'Post', 'Date', 'Impressions'])
  assert.equal((await ledger(company)).total, 0)
  await call(company, 'apply', { planId: plan.planId, reviewedFingerprint: '0'.repeat(64) }, 403)
  assert.equal((await ledger(company)).total, 0)
  await finish(company, 'apply', plan, 'completed')
  const report = await call(company, 'reconcile', { planId: plan.planId })
  assert.equal(report.ok, true)
  assert.equal(report.counts.present, 10)
  assert.equal(report.counts.explained, 4)

  const { items, total } = await ledger(company)
  assert.equal(total, 10)
  const entry = items.find(item => item.network_id === postId)
  assert.deepEqual([entry.network, entry.url, entry.by, entry.state, entry.confirmation, entry.account_id, entry.posted_at, entry.text],
    ['x', `https://x.com/i/web/status/${postId}`, 'Hootsuite', 'posted', null, null, '2026-10-13T09:05:00.000Z',
      'Meet the new "Quick Export", built for busy clinic admins.'])
  assert.deepEqual(entry.results, { source: 'hootsuite', values: { likes: 12, replies: 3, reposts: 2, quotes: 1,
    impressions: 1250, engagements: 26, engagement_rate: 2.08 }, read_at: null })
  assert.equal(items.find(item => item.network_id === '1978478748983456012').text, 'Café con el equipo ☕\nHere are three workflow changes from today.')
  assert.equal(items.find(item => item.network_id === '1978478748983456012').results.values.likes, 0)
  assert.equal(items.find(item => item.network_id === '1979185884083456014').results, null)
  assert.equal(items.find(item => item.network_id === '1981376339523456020').posted_at, '2026-10-22T14:30:00.000Z')

  const againFile = await upload(company, archive, 'Post-performance.zip')
  const again = await call(company, 'plan', { uploadId: againFile.uploadId })
  assert.equal(again.planId, plan.planId)
  assert.equal(again.applied, true)
  assert.equal(again.rejected.length, 4)
  assert.deepEqual(again.summary.skippedFiles, plan.summary.skippedFiles)
  await finish(company, 'apply', again, 'completed')
  assert.equal((await ledger(company)).total, 10)
  assert.equal((await company.json('owner', route('status', 'buffer'), {})).body.head, null)

  const another = await stump({ bindings: { OWNER_EMAIL: 'other-synthetic-company@example.com' } })
  t.after(() => another.stop())
  await another.owner()
  assert.equal((await ledger(another)).total, 0)
  assert.equal((await call(another, 'status', {})).head, null)
  for (const [verb, body] of [['plan', { uploadId: file.uploadId }], ['status', { planId: plan.planId }]]) {
    assert.equal((await another.json('owner', route(verb), body)).status, 404)
  }
  const anotherFile = await upload(another, fixture.replace('Quick Export', 'Private Beta'))
  await finish(another, 'apply', await call(another, 'plan', { uploadId: anotherFile.uploadId }), 'completed')
  assert.match((await ledger(another)).items.find(item => item.network_id === postId).text, /Private Beta/u)
  assert.match((await ledger(company)).items.find(item => item.network_id === postId).text, /Quick Export/u)

  const correction = await company.action('owner', 'stump.ledger.correct', { action: 'correct', entry_id: entry.id, note: 'Historical copy corrected', text: 'Edited in Stump.' })
  assert.equal(correction.status, 200, JSON.stringify(correction.body))
  const undone = await finish(company, 'undo', plan, 'undone')
  assert.deepEqual(undone.kept.map(record => [record.id, record.reason]), [[entry.id, 'edited']])
  assert.equal((await ledger(company)).total, 1)
  assert.equal((await ledger(another)).total, 10)
  const afterUndo = await call(company, 'plan', { uploadId: (await upload(company, fixture)).uploadId })
  assert.equal(afterUndo.summary.created, 9)
  assert.equal(afterUndo.existing[0].id, entry.id)
  await finish(company, 'apply', afterUndo, 'completed')
  assert.equal((await ledger(company)).total, 10)
  assert.equal((await ledger(company, { action: 'get', entry_id: entry.id })).text, 'Edited in Stump.')
})

test('Hootsuite review reports excluded columns and preserves the source URL and metrics through Ledger CSV and Undo', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const url = `https://twitter.com/clinic/status/${postId}`
  const report = [
    'Post performance',
    'Date,Message,Post ID,Post URL,Post detail expands,Post key interactions,Engagement rate,Author,Tags',
    `10/13/2026 9:05 AM,Historical post,${postId},${url},9,7,3.25%,S. Kim,Launch`,
    '10/13/2026 9:10 AM,Unrelated post,100,https://www.linkedin.com/feed/update/100,0,0,0%,S. Kim,Launch',
  ].join('\n')
  const plan = await call(app, 'plan', { uploadId: (await upload(app, report)).uploadId })
  assert.equal(plan.summary.created, 1)
  assert.deepEqual(plan.summary.omittedColumns, ['Author', 'Tags'])
  assert.match(plan.rejected[0].reason, /Post URL must link to the same X post/u)
  assert.equal((await ledger(app)).total, 0)
  await finish(app, 'apply', plan, 'completed')
  const [entry] = (await ledger(app)).items
  assert.equal(entry.url, url)
  assert.deepEqual(entry.results.values, { detail_expands: 9, key_interactions: 7, engagement_rate: 3.25 })
  const { csv } = await ledger(app, { action: 'export_csv', network: 'x' })
  assert.match(csv.split('\n')[0], /,results$/u)
  assert.ok(csv.includes('""detail_expands"":9'))

  // A report without Post URL keeps the link the earlier one gave.
  const updatedReport = ['Date,Message,Post ID,Social Network,Post detail expands,Post key interactions,Engagement rate',
    `10/13/2026 9:05 AM,Historical post,${postId},X,19,7,3.25%`].join('\n')
  const update = await call(app, 'plan', { uploadId: (await upload(app, updatedReport)).uploadId })
  assert.equal(update.summary.updated, 1)
  const results = update.changes[0].fields.find(field => field.field === 'results')
  assert.equal(results.before.values.detail_expands, 9)
  assert.equal(results.after.values.detail_expands, 19)
  await finish(app, 'apply', update, 'completed')
  const [kept] = (await ledger(app)).items
  assert.deepEqual([kept.results.values.detail_expands, kept.url], [19, url])
  await finish(app, 'undo', update, 'undone')
  assert.equal((await ledger(app)).items[0].results.values.detail_expands, 9)

  const reply = await app.action('owner', 'stump.ledger.correct', {
    action: 'correct', entry_id: entry.id, note: 'Reviewed for the migration.',
  })
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  const undone = await finish(app, 'undo', plan, 'undone')
  assert.deepEqual(undone.kept.map(item => [item.id, item.reason]), [[entry.id, 'edited']])
  const retained = await ledger(app, { action: 'get', entry_id: entry.id })
  assert.ok(retained.versions.some(version => version.note === 'Reviewed for the migration.'))
})
