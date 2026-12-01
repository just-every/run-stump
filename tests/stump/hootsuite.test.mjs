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

async function upload(app, report, name = 'X-Post-performance.csv') {
  const bytes = Buffer.from(report), hash = sha(bytes)
  return call(app, 'uploads', { name, bundleSha256: hash, totalBytes: bytes.length,
    totalChunks: 1, index: 0, chunkSha256: hash, base64: bytes.toString('base64') })
}
async function call(app, verb, body, status = 200) {
  const result = await app.json('owner', route(verb), body)
  assert.equal(result.status, status, JSON.stringify(result.body))
  return result.body
}
async function finish(app, verb, plan, state) {
  const body = { planId: plan.planId, ...(verb === 'apply' ? { reviewedFingerprint: plan.fingerprint } : {}) }
  for (let round = 0; round < 50; round++) {
    const result = await call(app, verb, body)
    if (result.job.state === state) return result
  }
  assert.fail(`${verb} did not reach ${state}`)
}

test('Hootsuite X Post performance imports published history once, reports skipped rows and isolates company ledgers', async t => {
  const company = await stump()
  t.after(() => company.stop())
  await company.owner()

  const alias = await company.request('owner', '/app/import')
  assert.match(alias.headers.get('location') ?? '', /\/app\/settings\/import$/u)
  const page = await company.request('owner', '/app/settings/import')
  assert.equal(page.status, 200)
  assert.equal((await company.json('signed-out', route('status'), {})).status, 401)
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
