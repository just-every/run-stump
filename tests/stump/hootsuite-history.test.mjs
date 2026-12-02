import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const fixture = name => readFile(new URL(`./fixtures/hootsuite-northstar/${name}`, import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const route = (source, verb) => `/api/operator/import/${verb}?source=${source}`
const readHistory = (app, kind, fields = {}, who = 'owner') =>
  app.action(who, 'stump.inbox.read', { action: 'hootsuite_history', kind, ...fields })
const team = app => app.action('owner', 'stump.team.manage', { action: 'list' })

async function call(app, source, verb, body, expectedStatus = 200) {
  const answer = await app.json('owner', route(source, verb), body)
  assert.equal(answer.status, expectedStatus, JSON.stringify(answer.body))
  return answer.body
}

async function plan(app, source, name, bytes) {
  bytes ??= await fixture(name)
  const chunkSize = 65_536, totalChunks = Math.ceil(bytes.length / chunkSize)
  const bundleSha256 = sha(bytes)
  let uploadId
  for (let index = 0; index < totalChunks; index++) {
    const chunk = bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
    const uploaded = await call(app, source, 'uploads', { uploadId, name, bundleSha256, totalBytes: bytes.length,
      totalChunks, index, chunkSha256: sha(chunk), base64: chunk.toString('base64') })
    uploadId = uploaded.uploadId
  }
  return call(app, source, 'plan', { uploadId })
}

async function finish(app, source, verb, reviewed) {
  const state = verb === 'apply' ? 'completed' : 'undone'
  const body = { planId: reviewed.planId, ...(verb === 'apply' ? { reviewedFingerprint: reviewed.fingerprint } : {}) }
  for (let i = 0; i < 100; i++) {
    const answer = await call(app, source, verb, body)
    if (answer.job?.state === state) return answer
    assert.ok(['queued', 'applying', 'running', 'pending', 'undoing'].includes(answer.job?.state), JSON.stringify(answer.job))
  }
  assert.fail(`${verb} did not reach ${state}`)
}

test('Hootsuite Inbox CSVs reconcile against private history without changing team access or sending anything', { timeout: 180_000 }, async t => {
  let outgoing = 0
  const app = await stump({ bindings: { OWNER_EMAIL: 'northstar-owner@example.com' }, edge: () => { outgoing++; return null } })
  t.after(() => app.stop())
  await app.owner()
  const initialTeam = await team(app)
  assert.equal(initialTeam.status, 200)
  assert.equal(outgoing, 0)

  const contacts = 'hootsuite-inbox-contacts', conversations = 'hootsuite-inbox-conversations'
  const messages = 'hootsuite-inbox-messages', users = 'hootsuite-inbox-users'
  assert.equal((await app.json('signed-out', route(contacts, 'status'), {})).status, 401)
  const wrongOrigin = await app.request('owner', route(contacts, 'status'), {
    method: 'POST', headers: { origin: 'https://other.example.com' }, body: '{}',
  })
  assert.equal(wrongOrigin.status, 403)
  assert.equal((await readHistory(app, 'contact', {}, 'signed-out')).status, 401)

  const cases = [
    { source: contacts, file: 'contacts.csv', kind: 'contact', in: 73, carried: 72, notCarried: 1, total: 72 },
    { source: conversations, file: 'open-conversations.csv', kind: 'conversation', in: 39, carried: 39, notCarried: 0, total: 39 },
    { source: conversations, file: 'resolved-conversations.csv', kind: 'conversation', in: 45, carried: 45, notCarried: 0, total: 84 },
    { source: messages, file: 'messages.csv', kind: 'message', in: 254, carried: 252, notCarried: 2, total: 252 },
    { source: users, file: 'users.csv', kind: 'user', in: 24, carried: 0, notCarried: 24 },
  ]
  for (const row of cases) {
    const started = performance.now()
    const before = row.kind === 'user' ? null : (await readHistory(app, row.kind)).body.result
    const review = await plan(app, row.source, row.file)
    assert.equal(review.summary.sourceRecords, row.in)
    assert.equal(review.summary.created, row.carried)
    assert.equal(review.rejected.length, row.notCarried)
    if (row.kind === 'user') {
      assert.ok(review.rejected.every(({ reason }) => /does not establish current membership/u.test(reason)))
      continue
    }
    assert.deepEqual((await readHistory(app, row.kind)).body.result, before)
    if (row.kind === 'message') {
      assert.match(review.rejected[0].reason, /Duplicate ID msg-0006/u)
      assert.match(review.rejected[1].reason, /different number of columns/u)
      assert.ok(review.summary.fieldOmissions.some(note => note.includes('msg-0001') && note.includes('no attachment file')))
      assert.ok(review.summary.fieldOmissions.some(note => note.includes('msg-0003') && note.includes('hidden or deleted')))
      assert.ok(review.summary.fieldOmissions.some(note => note.includes('LinkedIn message bodies')))
    }
    await finish(app, row.source, 'apply', review)
    const receipt = await call(app, row.source, 'reconcile', { planId: review.planId })
    assert.equal(receipt.ok, true)
    assert.equal(receipt.counts.present, row.carried)
    assert.equal(receipt.counts.sourceRecords, row.in + review.summary.gone)
    assert.equal(receipt.counts.explained, row.notCarried + review.summary.gone)
    assert.equal((await readHistory(app, row.kind)).body.result.total, row.total)
    t.diagnostic(`${row.file} ${row.in}/${row.carried}/${row.notCarried} in ${Math.round(performance.now() - started)} ms`)
  }

  const sample = JSON.parse(await fixture('sample.json'))
  const assertSample = async () => {
    for (const { kind, ...expected } of sample) {
      const record = await readHistory(app, kind, { source_id: expected.id })
      assert.equal(record.status, 200)
      assert.deepEqual(record.body.result, { total: 1, items: [expected] })
    }
  }
  await assertSample()
  for (const row of cases) {
    const review = await plan(app, row.source, row.file)
    assert.equal(review.summary.sourceRecords, row.in)
    assert.equal(review.rejected.length, row.notCarried)
    assert.deepEqual(review.differences.additions, [])
    assert.deepEqual(review.differences.replacements, [])
    if (row.kind === 'user') continue
    assert.equal(review.applied, true)
    await finish(app, row.source, 'apply', review)
  }
  for (const { kind, total } of cases.slice(0, -1).filter(row => row.file !== 'open-conversations.csv')) {
    assert.equal((await readHistory(app, kind)).body.result.total, total)
  }
  await assertSample()
  assert.deepEqual(await team(app), initialTeam)
  const live = await app.action('owner', 'stump.inbox.triage', { action: 'list', view: 'active' })
  assert.equal(live.status, 200)
  assert.deepEqual(live.body.result.items, [])
  assert.equal(outgoing, 0)

  const editor = app.email('editor')
  const invitation = await app.action('owner', 'stump.team.manage', {
    action: 'invite', email: editor, display_name: 'Northstar Editor', role: 'editor', connection: 'employee',
  })
  assert.equal(invitation.status, 200)
  assert.equal(await app.signIn('editor', editor), 303)
  assert.equal((await readHistory(app, 'contact', {}, 'editor')).status, 403)
  assert.equal((await app.json('editor', route(contacts, 'status'), {})).status, 403)
  assert.equal(outgoing, 1)
})

test('Hootsuite history catches up and Undo restores the exact previous record', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const source = 'hootsuite-inbox-conversations'
  const header = 'Conversation ID,Contact Profile ID,Medium,Current Status,Last Updated'
  const file = (status, date) => Buffer.from(`${header}\ncv-01,ct-01,X,${status},${date}\n`)
  const original = await plan(app, source, 'open.csv', file('Pending', '2026-10-25T01:20:00+01:00'))
  await finish(app, source, 'apply', original)
  const before = (await readHistory(app, 'conversation')).body.result
  const update = await plan(app, source, 'resolved.csv', file('Resolved', '2026-10-25T01:20:00+00:00'))
  assert.equal(update.summary.updated, 1)
  assert.deepEqual(update.changes[0].fields, [
    { field: 'Current Status', before: 'Pending', after: 'Resolved' },
    { field: 'Last Updated', before: '2026-10-25T01:20:00+01:00', after: '2026-10-25T01:20:00+00:00' },
  ])
  await finish(app, source, 'apply', update)
  assert.deepEqual((await readHistory(app, 'conversation')).body.result.items[0].fields[3], ['Current Status', 'Resolved'])
  const stale = await plan(app, source, 'open.csv', file('Pending', '2026-10-25T01:20:00+01:00'))
  assert.equal(stale.summary.updated, 0)
  assert.equal(stale.changes[0].conflict, true)
  assert.match(stale.changes[0].reason, /newer Last Updated timestamp/u)
  await call(app, source, 'undo', { planId: stale.planId })
  await finish(app, source, 'undo', update)
  assert.deepEqual((await readHistory(app, 'conversation')).body.result, before)
})

test('Hootsuite X reports count a delimited row with missing post data', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const source = 'hootsuite'
  const review = await plan(app, source, 'x-post-performance.csv')
  assert.equal(review.summary.sourceRecords, 38)
  assert.equal(review.summary.created, 36)
  assert.equal(review.rejected.length, 2)
  assert.match(review.rejected[0].reason, /Duplicate Post ID/u)
  assert.match(review.rejected[1].reason, /Post ID must be/u)
  assert.deepEqual(review.summary.omittedColumns, ['Author', 'Tags'])
  await finish(app, source, 'apply', review)
  const receipt = await call(app, source, 'reconcile', { planId: review.planId })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.counts.present, 36)
  assert.equal(receipt.counts.explained, 2)
  const applied = await app.action('owner', 'stump.ledger.search', { action: 'search' })
  assert.equal(applied.body.result.total, 36)
  const replay = await plan(app, source, 'x-post-performance.csv')
  await finish(app, source, 'apply', replay)
  assert.deepEqual(await app.action('owner', 'stump.ledger.search', { action: 'search' }), applied)
})

const messageSource = 'hootsuite-inbox-messages'
const messageFile = (...rows) => Buffer.from([
  'Message ID,Conversation ID,Medium,Direction,Contact Profile ID,Contact Primary Identifier,Content,Last Updated,Hidden At,Deleted At',
  ...rows,
].join('\n'))

test('history reads follow the owner’s sensitive-data policy on MCP', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const initial = await plan(app, messageSource, 'messages.csv', messageFile(
    'm1,c1,X,Inbound,p1,@customer,Example text,2026-11-01T00:00:00Z,,',
  ))
  await finish(app, messageSource, 'apply', initial)
  const rules = [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'private', class: 'sensitive', do: 'blocked' }]
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { body: agent } = await app.json('owner', '/app/api/agent-credentials', { name: 'Import reviewer' })
  const history = await app.mcp(agent.token, 'stump.inbox.read', { action: 'hootsuite_history', kind: 'message' })
  assert.equal(history.error?.code, 'policy_blocked')
  assert.equal(history.result.isError, true)
  assert.doesNotMatch(JSON.stringify(history.result), /Example text/u)
  assert.equal((await readHistory(app, 'message')).body.result.total, 1)

  const other = await stump()
  t.after(() => other.stop())
  await other.owner()
  const separate = await plan(other, messageSource, 'messages.csv', messageFile(
    'm1,c1,X,Inbound,p1,@customer,Separate installation,2026-11-01T00:00:00Z,,',
  ))
  await finish(other, messageSource, 'apply', separate)
  for (const [company, expected] of [[app, 'Example text'], [other, 'Separate installation']]) {
    const record = (await readHistory(company, 'message', { source_id: 'm1' })).body.result.items[0]
    assert.equal(new Map(record.fields).get('Content'), expected)
  }
  assert.equal((await other.json('owner', route(messageSource, 'reconcile'), { planId: initial.planId })).status, 404)
})

test('credential checks also cover the original bytes of review-only Inbox rows', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const source = 'hootsuite-inbox-users'
  const bytes = Buffer.from('User ID,User Name,User Email Address,User Reference,Password\nu1,User,local@example.test,01,fixture-value\n')
  const hash = sha(bytes)
  const { uploadId } = await call(app, source, 'uploads', { name: 'contacts.csv', bundleSha256: hash,
    totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: hash, base64: bytes.toString('base64') })
  const review = await app.json('owner', route(source, 'plan'), { uploadId })
  assert.equal(review.status, 422)
  assert.doesNotMatch(JSON.stringify(review.body), /fixture-value/u)
  const retry = await app.json('owner', route(source, 'plan'), { uploadId })
  assert.equal(retry.status, 404)
  assert.equal((await readHistory(app, 'contact')).body.result.total, 0)
})

test('message updates and conflicting duplicates respect the source’s moderation state', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const visible = 'm1,c1,X,Inbound,p1,@customer,Previous body,2026-11-01T00:00:00Z,,'
  const removed = 'm1,c1,X,Inbound,p1,@customer,Removed body,2026-11-01T00:00:00Z,,2026-11-02T00:00:00Z'
  const initial = await plan(app, messageSource, 'visible.csv', messageFile(visible))
  await finish(app, messageSource, 'apply', initial)
  const change = await plan(app, messageSource, 'deletion.csv', messageFile(removed))
  assert.equal(change.summary.updated, 1)
  assert.doesNotMatch(JSON.stringify(change.changes), /Previous body|Removed body/u)
  await finish(app, messageSource, 'apply', change)
  const replay = await plan(app, messageSource, 'visible.csv', messageFile(visible))
  assert.equal(replay.summary.updated, 0)
  assert.ok(replay.changes.some(row => row.conflict && row.reason))
  assert.doesNotMatch(JSON.stringify(replay.changes), /Previous body/u)
  assert.doesNotMatch(JSON.stringify((await readHistory(app, 'message')).body.result), /Previous body|Removed body/u)

  const duplicate = await plan(app, messageSource, 'duplicates.csv', messageFile(visible.replace('m1', 'm2'), removed.replace('m1', 'm2')))
  assert.equal(duplicate.summary.sourceRecords, 2)
  assert.equal(duplicate.rejected.length, 1)
  await finish(app, messageSource, 'apply', duplicate)
  const record = (await readHistory(app, 'message', { source_id: 'm2' })).body.result.items[0]
  assert.ok(record.fields.some(([k, v]) => k === 'Deleted At' && v))
  assert.equal(record.fields.some(([k]) => k === 'Content'), false)
})

test('erasure removes linked Hootsuite history, preserves other contacts and fences replay', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const contacts = 'hootsuite-inbox-contacts'
  const bytes = Buffer.from('Contact Profile ID,Medium,Primary Identifier,Number of Conversations\np1,X,@customer,1\np2,LinkedIn,@customer,1')
  const contactPlan = await plan(app, contacts, 'contacts.csv', bytes)
  await finish(app, contacts, 'apply', contactPlan)
  const messagePlan = await plan(app, messageSource, 'messages.csv', messageFile(
    'm1,c1,X,Inbound,p1,,Personal text,2026-11-01T00:00:00Z,,',
    'm2,c2,LinkedIn,Inbound,p2,,,2026-11-01T00:00:00Z,,',
  ))
  await finish(app, messageSource, 'apply', messagePlan)
  const erased = await app.action('owner', 'stump.data.erase', { action: 'erase', subject: { kind: 'engager', handles: { x: '@customer' } } })
  assert.equal(erased.status, 200)
  const contactIds = (await readHistory(app, 'contact')).body.result.items.map(row => row.id)
  const messageIds = (await readHistory(app, 'message')).body.result.items.map(row => row.id)
  const priorPlan = await app.json('owner', route(contacts, 'reconcile'), { planId: contactPlan.planId })
  const replay = await app.json('owner', route(contacts, 'uploads'), { name: 'contacts.csv', bundleSha256: sha(bytes),
    totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: sha(bytes), base64: bytes.toString('base64') })
  assert.equal(replay.status, 200)
  const replayPlan = await app.json('owner', route(contacts, 'plan'), { uploadId: replay.body.uploadId })
  assert.deepEqual({ contactIds, messageIds, priorReceipt: priorPlan.status, replay: replayPlan.status },
    { contactIds: ['p2'], messageIds: ['m2'], priorReceipt: 410, replay: 409 })
})

test('a scheduled Messages export without Content keeps an on-demand body and accounts for the row', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const bytes = messageFile('m1,c1,X,Inbound,p1,@customer,Full message,2026-11-01T00:00:00Z,,')
  await finish(app, messageSource, 'apply', await plan(app, messageSource, 'on-demand.csv', bytes))
  const scheduled = Buffer.from('Message ID,Conversation ID,Medium,Direction,Last Updated\nm1,c1,X,Inbound,2026-11-02T00:00:00Z')
  const review = await plan(app, messageSource, 'scheduled.csv', scheduled)
  assert.equal(review.summary.sourceRecords, 1)
  assert.equal(review.summary.updated, 0)
  assert.ok(review.changes.some(row => row.source_id === 'm1' && row.conflict && row.reason))
  const record = (await readHistory(app, 'message', { source_id: 'm1' })).body.result.items[0]
  assert.equal(new Map(record.fields).get('Content'), 'Full message')
})
