import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { stump } from './instance.mjs'

const fixture = await readFile(new URL('./fixtures/brand24-mentions.xlsx', import.meta.url))
const endpoint = verb => `/api/operator/import/${verb}?source=brand24`
const door = (app, verb, body, who = 'owner') => app.json(who, endpoint(verb), body)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
let company, other

before(async () => {
  company = await stump()
  other = await stump({ bindings: { OWNER_EMAIL: 'other-brand24-owner@example.com' } })
  await Promise.all([company.owner(), other.owner()])
})
after(async () => { await Promise.all([company?.stop(), other?.stop()]) })

async function upload(app, bytes) {
  const result = await door(app, 'uploads', {
    name: 'brand24-mentions.xlsx', bundleSha256: hash(bytes), totalBytes: bytes.length,
    totalChunks: 1, index: 0, chunkSha256: hash(bytes), base64: Buffer.from(bytes).toString('base64'),
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  return result.body.uploadId
}

async function step(app, verb, plan, state) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await door(app, verb, {
      planId: plan.planId, ...(verb === 'apply' ? { reviewedFingerprint: plan.fingerprint } : {}),
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    if (result.body.job?.state === state) return result.body
  }
  assert.fail(`${verb} did not reach ${state}`)
}

async function act(app, tool, args) {
  const result = await app.action('owner', tool, args)
  assert.equal(result.status, 200, JSON.stringify(result.body))
  return result.body.result
}

const watches = app => act(app, 'stump.watches.manage', { action: 'list' })
const findings = (app, watch) => act(app, 'stump.findings.work', { action: 'list', watch_id: watch.id })

test('Brand24 Excel mentions arrive in Listening after review, stay in their installation, and can be undone', async () => {
  const settings = await company.request('owner', '/app/settings/import')
  assert.equal(settings.status, 200)
  const redirect = await company.request('owner', '/app/import')
  assert.equal(redirect.status, 307)
  assert.equal(redirect.headers.get('location'), '/app/settings/import')

  assert.equal((await door(company, 'status', {}, 'signed-out')).status, 401)
  const uploadId = await upload(company, fixture)
  assert.equal((await door(other, 'plan', { uploadId })).status, 404)
  const review = await door(company, 'plan', { uploadId })
  assert.equal(review.status, 200, JSON.stringify(review.body))
  const plan = review.body
  assert.deepEqual([plan.summary.mentions, plan.summary.linksOnly, plan.summary.skipped], [10, 1, 4])
  assert.equal(plan.differences.additions.length, 11, 'ten findings and a watch')
  assert.equal(plan.rejected.length, 4)
  assert.ok(plan.rejected.some(row => /Row 11.*earlier/.test(row.reason)))
  assert.ok(plan.rejected.some(row => /Row 12.*withhold/.test(row.reason)))
  assert.ok(plan.rejected.some(row => /Row 13.*invalid/.test(row.reason)))
  assert.ok(plan.rejected.some(row => /Row 15.*URL/.test(row.reason)))

  assert.deepEqual((await watches(company)).items, [])
  const approval = { planId: plan.planId, reviewedFingerprint: plan.fingerprint }
  assert.equal((await door(company, 'apply', { ...approval, reviewedFingerprint: '0'.repeat(64) })).status, 403)
  assert.equal((await door(other, 'apply', approval)).status, 404)
  await step(company, 'apply', plan, 'completed')
  assert.deepEqual((await watches(other)).items, [])
  assert.equal((await door(other, 'status', { planId: plan.planId })).status, 404)

  const [watch] = (await watches(company)).items
  assert.deepEqual([watch.name, watch.sources, watch.findings], ['Brand24 history', [], { total: 10, backfill: 10 }])
  const { items } = await findings(company, watch)
  const byHost = host => items.find(item => new URL(item.url).hostname === host)
  assert.deepEqual(
    [byHost('news.example').title, byHost('news.example').text, byHost('news.example').author, byHost('news.example').published_at],
    ['Northshore adds waitlists, says “bonjour”', '“It just works,” said Zoë.\nCafé owners can set a second reminder.', 'Zoë Fischer', '2026-11-09T14:25:10.000Z'],
  )
  assert.equal(byHost('clinic.example').published_at, '2026-11-09T08:45:00.000Z')
  assert.equal(byHost('community.example').title, '予約の同期')
  assert.equal(byHost('community.example').author, '')
  assert.equal(byHost('review.example').published_at, '2026-11-08T00:00:00.000Z')
  assert.equal(byHost('pod.example').url, 'https://pod.example/episode/28')
  const reddit = byHost('reddit.com')
  assert.deepEqual([reddit.title, reddit.text, reddit.author, reddit.routes], ['', '', '', []])
  assert.ok(items.every(item => item.source === 'brand24' && item.backfill))
  assert.equal((await door(company, 'reconcile', { planId: plan.planId })).body.ok, true)

  const twice = await door(company, 'plan', { uploadId: await upload(company, fixture) })
  assert.equal(twice.status, 200, JSON.stringify(twice.body))
  assert.equal(twice.body.applied, true)
  assert.equal(twice.body.planId, plan.planId)
  await step(company, 'apply', twice.body, 'completed')
  assert.equal((await findings(company, watch)).total, 10)

  await act(company, 'stump.findings.work', { action: 'dismiss', finding_id: byHost('clinic.example').id })
  const result = await step(company, 'undo', plan, 'undone')
  assert.deepEqual(result.kept.map(row => row.kind).sort(), ['finding', 'watch'])
  const [retained] = (await watches(company)).items
  assert.equal(retained.id, watch.id)
  assert.equal((await findings(company, retained)).total, 0)

  const again = await door(company, 'plan', { uploadId: await upload(company, fixture) })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  await step(company, 'apply', again.body, 'completed')
  assert.equal((await findings(company, retained)).total, 9, 'the dismissed mention stays dismissed after another import')
})

test('Brand24 refuses malformed or nonportable source files and explains the next step', async () => {
  const plain = await upload(other, Buffer.from('event,description\n2026-11-09,Not a workbook\n'))
  const refused = await door(other, 'plan', { uploadId: plain })
  assert.equal(refused.status, 422, JSON.stringify(refused.body))
  assert.match(refused.body.details.reason, /Excel report/)
  assert.equal((await door(other, 'uploads', { uploadId: plain })).status, 404)

  const archive = unzipSync(fixture)
  const sheet = strFromU8(archive['xl/worksheets/sheet1.xml'])
  archive['xl/worksheets/sheet1.xml'] = strToU8(sheet.replace('<c r="D9"', '<c r="C9" t="inlineStr"><is><t>Sample Reddit text</t></is></c><c r="D9"'))
  const protectedId = await upload(other, zipSync(archive))
  const protectedReport = await door(other, 'plan', { uploadId: protectedId })
  assert.equal(protectedReport.status, 422, JSON.stringify(protectedReport.body))
  assert.match(protectedReport.body.details.reason, /Reddit text/)
  assert.equal((await door(other, 'uploads', { uploadId: protectedId })).status, 404)
  assert.deepEqual((await watches(other)).items, [])
})

test('Brand24 erasure removes imported copies and blocks the original workbook from bringing them back', async () => {
  const [watch] = (await watches(company)).items
  const result = await act(company, 'stump.data.erase', { action: 'erase', subject: { kind: 'engager', handles: { brand24: 'ÉMILE GIRARD' } } })
  assert.equal(result.removed.findings, 1)
  assert.ok(result.removed.import_records > 0)
  assert.equal((await findings(company, watch)).items.some(item => item.author === 'Émile Girard'), false)
  const uploadId = await upload(company, fixture)
  const refused = await door(company, 'plan', { uploadId })
  assert.equal(refused.status, 409, JSON.stringify(refused.body))
  assert.equal(refused.body.error, 'source_erased')
  assert.match(refused.body.details.reason, /mention Stump erased/)
  assert.equal((await door(company, 'uploads', { uploadId })).status, 404)
})
