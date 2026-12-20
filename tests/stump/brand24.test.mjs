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

function editWorkbook(edits) {
  const archive = unzipSync(fixture)
  for (const [number, edit] of Object.entries(edits)) {
    const name = `xl/worksheets/sheet${number}.xml`
    archive[name] = strToU8(edit(strFromU8(archive[name])))
  }
  return zipSync(archive)
}

const anotherMentionsSheet = sheet => sheet.replace(/<sheetData>.*?<\/sheetData>/s, `<sheetData>
  <row r="1"><c r="A1" t="inlineStr"><is><t>Mention created date (day)</t></is></c><c r="B1" t="inlineStr"><is><t>Link to mention</t></is></c><c r="C1" t="inlineStr"><is><t>Reach</t></is></c></row>
  <row r="2"><c r="A2" t="inlineStr"><is><t>2026-11-10</t></is></c><c r="B2" t="inlineStr"><is><t>https://extra.example/new-mention</t></is></c><c r="C2" t="n"><v>42</v></c></row>
  <row r="3"><c r="A3" t="inlineStr"><is><t>2026-11-09</t></is></c><c r="B3" t="inlineStr"><is><t>https://news.example/booking/waitlists</t></is></c></row>
  </sheetData>`)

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
  const alias = await company.request('owner', '/app/import')
  assert.equal(alias.status, 200)

  assert.equal((await door(company, 'status', {}, 'signed-out')).status, 401)
  const uploadId = await upload(company, fixture)
  assert.equal((await door(other, 'plan', { uploadId })).status, 404)
  assert.equal((await company.request('owner', endpoint('plan'), {
    method: 'POST', headers: { origin: other.origin }, body: JSON.stringify({ uploadId }),
  })).status, 403)
  const review = await door(company, 'plan', { uploadId })
  assert.equal(review.status, 200, JSON.stringify(review.body))
  const plan = review.body
  assert.deepEqual([plan.summary.mentions, plan.summary.linksOnly, plan.summary.skipped], [10, 1, 4])
  assert.equal(plan.differences.additions.length, 11, 'ten findings and a watch')
  assert.equal(plan.changes.length, 10, 'the review identifies each new mention')
  assert.deepEqual(plan.summary.omittedColumns, ['Category', 'Sentiment'])
  assert.equal(plan.summary.ignoredSheets, 4)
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
  assert.deepEqual([reddit.title, reddit.text, reddit.author, reddit.published_at, reddit.routes], ['', '', '', null, []])
  assert.ok(items.every(item => item.source === 'brand24' && item.backfill))
  const mixed = await company.action('owner', 'stump.findings.work', { action: 'list', watch_id: watch.id, offset: 0, history_offset: 0 })
  assert.equal(mixed.body.code, 'invalid_arguments')
  for (const query of [{ action: 'list', view: 'compact', history_offset: 0 }, { action: 'get', finding_id: items[0].id }]) {
    const response = await company.action('owner', 'stump.findings.work', { watch_id: watch.id, ...query })
    assert.equal(response.body.code, 'invalid_arguments')
  }
  for (const offset of [0, 4, 8]) {
    const page = await act(company, 'stump.findings.work', { action: 'list', watch_id: watch.id, history_offset: offset, limit: 4 })
    assert.equal(page.total, 10)
    assert.deepEqual(page.items.map(item => item.id), items.slice(offset, offset + 4).map(item => item.id))
  }
  assert.equal((await door(company, 'reconcile', { planId: plan.planId })).body.ok, true)

  const twice = await door(company, 'plan', { uploadId: await upload(company, fixture) })
  assert.equal(twice.status, 200, JSON.stringify(twice.body))
  assert.equal(twice.body.applied, true)
  assert.equal(twice.body.planId, plan.planId)
  await step(company, 'apply', twice.body, 'completed')
  assert.equal((await findings(company, watch)).total, 10)

  const overlap = editWorkbook({ 1: sheet => sheet.replace('Northshore adds waitlists', 'Northshore expands waitlists'), 2: anotherMentionsSheet })
  const changed = await door(company, 'plan', { uploadId: await upload(company, overlap) })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.deepEqual(changed.body.summary.omittedColumns, ['Category', 'Reach', 'Sentiment'])
  assert.equal(changed.body.summary.ignoredSheets, 3)
  assert.ok(changed.body.rejected.some(row => /Row 3, worksheet 2.*earlier/.test(row.reason)))
  assert.equal(changed.body.differences.additions.length, 1)
  assert.equal(changed.body.differences.replacements.length, 1)
  assert.deepEqual(changed.body.changes.find(change => change.id === byHost('news.example').id).fields, [
    { field: 'title', before: 'Northshore adds waitlists, says “bonjour”', after: 'Northshore expands waitlists, says “bonjour”' },
  ])
  await step(company, 'apply', changed.body, 'completed')
  assert.equal((await findings(company, watch)).total, 11)
  await step(company, 'undo', changed.body, 'undone')
  const restored = await findings(company, watch)
  assert.equal(restored.total, 10)
  assert.equal(restored.items.find(item => item.id === byHost('news.example').id).title, byHost('news.example').title)

  await act(company, 'stump.watches.manage', { action: 'update', watch_id: watch.id, expected_revision: watch.revision, terms: { any: ['Northshore'] } })
  await act(company, 'stump.findings.work', { action: 'dismiss', finding_id: byHost('clinic.example').id })
  const result = await step(company, 'undo', plan, 'undone')
  assert.deepEqual(result.kept.map(row => row.kind).sort(), ['finding', 'watch'])
  const [retained] = (await watches(company)).items
  assert.equal(retained.id, watch.id)
  assert.deepEqual(retained.terms, { any: ['Northshore'] })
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

  const protectedId = await upload(other, editWorkbook({
    1: sheet => sheet.replace('<c r="D9"', '<c r="C9" t="inlineStr"><is><t>Sample Reddit text</t></is></c><c r="D9"'),
  }))
  const protectedReport = await door(other, 'plan', { uploadId: protectedId })
  assert.equal(protectedReport.status, 422, JSON.stringify(protectedReport.body))
  assert.match(protectedReport.body.details.reason, /Reddit text/)
  assert.equal((await door(other, 'uploads', { uploadId: protectedId })).status, 404)
  assert.deepEqual((await watches(other)).items, [])
})

test('Brand24 erasure removes imported copies and blocks the original workbook from bringing them back', async () => {
  const [watch] = (await watches(company)).items
  const before = await findings(company, watch)
  const erased = before.items.find(item => item.author === 'Émile Girard')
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

  const withoutErased = sheet => sheet.replace(/<row r="\d+">.*?<\/row>/gs, row => row.includes(erased.url) ? '' : row)
  const skippedRow = editWorkbook({
    1: withoutErased,
    2: sheet => anotherMentionsSheet(sheet).replace('2026-11-10', 'invalid date').replace('https://extra.example/new-mention', erased.url),
  })
  assert.equal((await door(company, 'plan', { uploadId: await upload(company, skippedRow) })).body.error, 'source_erased')

  const clean = editWorkbook({ 1: withoutErased, 2: anotherMentionsSheet })
  const next = await door(company, 'plan', { uploadId: await upload(company, clean) })
  assert.equal(next.status, 200, JSON.stringify(next.body))
  assert.equal(next.body.differences.additions.length, 1, 'an overlapping clean report can add new mentions after erasure')
  await step(company, 'apply', next.body, 'completed')
  assert.equal((await findings(company, watch)).total, before.total)
  assert.equal((await findings(company, watch)).items.some(item => item.url === erased.url), false)
})
