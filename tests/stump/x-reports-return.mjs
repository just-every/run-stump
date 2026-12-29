// node tests/stump/x-reports-return.mjs PATH_TO_BUILT_A83F46C
// Each case switches Workers on the same installation, with the original CSV.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { stump } from './instance.mjs'

const previous = resolve(process.argv[2])
const reports = {
  hootsuite: [
    'Date,Post ID,Social Network,Post URL,Message,Impressions,Likes',
    '2026-10-15,7101,X,https://twitter.com/fern/status/7101,Hootsuite words,110,0',
  ],
  'sprout-social': [
    'Date,Post ID,Network,Profile,Link,Post,Impressions,Comments',
    '2026-10-14,7101,X,Fern,https://x.com/fern/status/7101,Sprout words,330,4',
    '2026-10-16,7102,X,Fern,https://x.com/fern/status/7102,Neighbor,220,7',
  ],
}

async function installation(t) {
  const app = await stump({ checkout: previous, restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const act = async (tool, args) => {
    const { status, body } = await app.action('owner', tool, args)
    assert.equal(status, 200, args.action)
    return body.result
  }
  const ledger = () => act('stump.ledger.search', { action: 'search' })
  const request = (source, text = reports[source].join('\n')) => ({
    action: 'import_plan', source, file: { name: 'Post Performance.csv', text },
  })
  const review = (source, text) => act('stump.data.import', request(source, text))
  const refused = async (source, text, cause = 'x_report_review_required') => {
    const { status, body } = await app.action('owner', 'stump.data.import', request(source, text))
    assert.deepEqual([status, body.code, body.cause], [400, 'import_refused', cause])
  }
  const api = (source, verb, args) => app.json('owner', '/api/operator/import/' + verb + '?source=' + source, args)
  const finish = async ({ plan_id }, undo = false) => {
    for (let i = 0; i < 50; i++) {
      const run = await act('stump.data.import', { action: 'import_apply', plan_id, undo })
      if (run.done) return assert.equal(run.state, undo ? 'undone' : 'completed')
    }
    assert.fail('Import did not finish')
  }
  return { app, act, ledger, review, refused, finish, api }
}

test('a pending Sprout date range on another network keeps its original approval path', async t => {
  const { app, api, ledger, review, finish } = await installation(t)
  const source = 'sprout-social'
  const plan = id => review(source, [reports[source][0], `2026-10-1${id.at(-1)},${id},LinkedIn,Fern,,Field guide,330,4`].join('\n'))
  await finish(await plan('7101'))
  await finish(await plan('7102'))
  const third = await plan('7103')
  const { pending } = (await api(source, 'status', {})).body
  await app.restart(process.cwd())
  assert.deepEqual((await api(source, 'status', {})).body.pending, pending)
  const applied = await api(source, 'apply', { planId: third.plan_id, reviewedFingerprint: pending.fingerprint })
  assert.equal(applied.status, 200)
  assert.deepEqual((await ledger()).items.map(post => post.network_id).sort(), ['7101', '7102', '7103'])
})

test('an explanation and an empty slot cannot establish a Hootsuite withdrawal', async t => {
  const { app, ledger, review, refused, finish } = await installation(t)
  const archive = await review('posts', JSON.stringify({
    format: 'stump-posts', from: 'Metricool', accounts: [{ id: 'fern', network: 'x', handle: 'ferndesk' }],
    posts: [{ id: 'one', account: 'fern', status: 'sent', text: 'Other archive', at: '2026-10-01T12:00:00Z',
      network_id: '7101', url: 'https://x.com/fern/status/7101' }],
  }))
  await finish(archive)
  const sprout = await review('sprout-social')
  assert.equal(sprout.existing.total, 1)
  await finish(sprout)
  await finish(archive, true)
  const before = await ledger()
  assert.deepEqual(before.items.map(post => post.network_id), ['7102'])
  await app.restart(process.cwd())
  await refused('sprout-social')
  assert.deepEqual(await ledger(), before)
})

test('erasing a skipped row prevents recovery and leaves unrelated X IDs importable', async t => {
  const { app, act, ledger, review, refused, finish } = await installation(t)
  const first = await review('hootsuite')
  await finish(first)
  const source = 'sprout-social'
  const file = reports[source].join('\n').replace('Comments', 'Comments,Sent by').replace('330,4', '330,4,@synthetic-fern').replace('220,7', '220,7,tiller')
  const second = await review(source, file)
  assert.equal(second.existing.total, 1)
  await finish(second)
  await finish(first, true)
  const erased = await act('stump.data.erase', { action: 'erase', subject: { kind: 'engager', handles: { x: 'synthetic-fern' } } })
  assert.equal(erased.removed.import_records, 1)
  await app.restart(process.cwd())
  const before = await ledger()
  await refused(source, file)
  assert.deepEqual(await ledger(), before)
  const unrelated = await review(source, reports[source].join('\n').replaceAll('7101', '8101').replaceAll('7102', '8102'))
  assert.deepEqual([unrelated.counts.created, unrelated.counts.updated], [2, 0])
  await finish(unrelated)
  assert.deepEqual((await ledger()).items.map(post => post.network_id).sort(), ['7102', '8101', '8102'])
})

for (const [first, second] of [['hootsuite', 'sprout-social'], ['sprout-social', 'hootsuite']]) {
  test(`${second} only repairs from its latest reviewed file and keeps pending work`, async t => {
    const { app, api, ledger, review, refused, finish } = await installation(t)
    const status = async () => (await api(second, 'status', {})).body
    const earlier = reports[second].join('\n') + (second === 'hootsuite'
      ? '\n2026-10-16,7103,X,https://x.com/fern/status/7103,Neighbor,220,7' : '')
    const newer = earlier.replace(/(Sprout|Hootsuite) words,\d+/, 'Latest words,551').replace('Neighbor,220', 'Revised,999')
    const firstPlan = await review(first)
    await finish(firstPlan)
    await finish(await review(second, earlier))
    await finish(await review(second, newer))
    await finish(firstPlan, true)
    const before = await ledger()
    assert.deepEqual(before.items.map(row => row.results.values.impressions), [999])
    const pending = await review(second, earlier)
    assert.deepEqual([pending.counts.created, pending.counts.updated], [1, 1])
    const prior = await status()
    await app.restart(process.cwd())
    await refused(second, newer, 'namespace_has_pending_import')
    const old = await api(second, 'apply', { planId: pending.plan_id, reviewedFingerprint: prior.pending.fingerprint })
    assert.equal(old.status, 409)
    assert.equal(old.body.error, 'x_report_review_required')
    const replay = await app.action('owner', 'stump.data.import', { action: 'import_apply', plan_id: pending.plan_id })
    assert.deepEqual([replay.status, replay.body.cause], [400, 'x_report_review_required'])
    assert.deepEqual(await ledger(), before)
    assert.deepEqual((await status()).pending, prior.pending)
    assert.equal((await api(second, 'undo', { planId: pending.plan_id })).body.state, 'cancelled')
    await refused(second, earlier)
    assert.equal((await status()).pending, null)
    const repair = await review(second, newer)
    assert.deepEqual([repair.counts.created, repair.counts.updated, repair.counts.unchanged], [1, 0, 1])
    assert.deepEqual(repair.previously_skipped_x.items, ['7101'])
    const stale = await api(second, 'apply', { planId: repair.plan_id, reviewedFingerprint: prior.head.fingerprint })
    assert.ok(stale.status >= 400 && stale.status < 500)
    assert.deepEqual(await ledger(), before)
    await finish(repair)
    const after = await ledger()
    const recovered = after.items.find(row => row.network_id === '7101')
    assert.deepEqual([recovered.text, recovered.results.values.impressions], ['Latest words', 551])
    assert.deepEqual(after.items.find(row => row.id === before.items[0].id), before.items[0])
    await refused(second, earlier)
    assert.deepEqual(await ledger(), after)
    await finish(repair, true)
    assert.deepEqual(await ledger(), before)
    // Undo deliberately withdrew the repair. The prior gap alone no longer
    // establishes that this target was only ever skipped.
    await refused(second, newer)
    assert.deepEqual(await ledger(), before)
  })

  test(`${second} rechecks competing work and the X identity at Apply`, async t => {
    const { app, act, api, review, finish, ledger } = await installation(t)
    const firstPlan = await review(first)
    await finish(firstPlan)
    await finish(await review(second))
    await finish(firstPlan, true)
    await app.restart(process.cwd())
    const repair = await review(second)
    const { pending } = (await api(second, 'status', {})).body
    let rival
    if (second === 'sprout-social') {
      // A different native ID now supplies the very same X post.
      await act('stump.ledger.correct', { action: 'correct', entry_id: (await ledger()).items[0].id,
        note: 'Correct the original identifier', network_id: '7101', url: 'https://x.com/fern/status/7101' })
    } else rival = await review(first)
    const before = await ledger()
    const response = await api(second, 'apply', { planId: repair.plan_id, reviewedFingerprint: pending.fingerprint })
    assert.equal(response.status, 409)
    assert.deepEqual(await ledger(), before)
    if (rival) assert.equal((await api(first, 'status', {})).body.pending.planId, rival.plan_id)
  })

  for (const withdrawn of [true, false]) {
    test(`${first} then ${second} on an older store, identical review ${withdrawn ? 'after' : 'before'} Undo`, async t => {
      const { app, act, api, ledger, review, refused, finish } = await installation(t)
      const firstPlan = await review(first)
      await finish(firstPlan)
      const skipped = await review(second)
      assert.equal(skipped.existing.total, 1)
      await finish(skipped)
      const receipt = async plan => {
        const { status, body } = await app.json('owner', '/api/operator/import/reconcile?source=' + second, { planId: plan.plan_id })
        assert.equal(status, 200)
        return body
      }
      const original = await receipt(skipped)
      assert.equal(original.counts.explained, 1)
      if (withdrawn) await finish(firstPlan, true)
      const sprout = second === 'sprout-social', count = sprout ? 2 : 1
      const before = await ledger()
      assert.equal(before.total, withdrawn ? count - 1 : 2)
      const stale = await review(second)
      assert.deepEqual([stale.already_applied, stale.plan_id, stale.counts.unchanged], [true, skipped.plan_id, count])

      await app.restart(process.cwd())
      assert.deepEqual(await ledger(), before)
      if (withdrawn) {
        // Explicit catch-up and the normal file picker must both require a
        // fresh review. The same bytes cannot replace a review still waiting.
        const bytes = Buffer.from(reports[second].join('\n')), hash = original.bundleSha256
        const uploaded = await api(second, 'uploads', { name: 'Post Performance.csv', bundleSha256: hash,
          totalBytes: bytes.length, totalChunks: 1, index: 0, chunkSha256: hash, base64: bytes.toString('base64') })
        assert.equal(uploaded.status, 200)
        const explicit = await api(second, 'plan', { uploadId: uploaded.body.uploadId, catchup: true })
        assert.equal(explicit.status, 200)
        assert.notEqual(explicit.body.fingerprint, original.fingerprint)
        assert.deepEqual(explicit.body.summary.previouslySkippedX, ['7101'])
        await refused(second, undefined, 'namespace_has_pending_import')
        assert.equal((await api(second, 'status', {})).body.pending.planId, explicit.body.planId)
        assert.equal((await api(second, 'undo', { planId: explicit.body.planId })).body.state, 'cancelled')
        assert.deepEqual(await ledger(), before)
      }
      const plan = await review(second)
      assert.equal(plan.already_applied, false)
      assert.notEqual(plan.plan_id, skipped.plan_id)
      assert.deepEqual([plan.counts.created, plan.counts.shared ?? 0, plan.counts.unchanged, plan.counts.updated],
        [Number(withdrawn), Number(!withdrawn), count - 1, 0])
      assert.deepEqual(await ledger(), before)
      await finish(plan)
      const repaired = await receipt(plan)
      assert.ok(original.bundleSha256)
      assert.equal(repaired.bundleSha256, original.bundleSha256)
      assert.notEqual(repaired.fingerprint, original.fingerprint)
      const records = async () => (await act('stump.data.import', { action: 'import_status', source: second })).applied.records
      if (!withdrawn) {
        assert.deepEqual(await ledger(), before)
        const saved = await records()
        assert.deepEqual([saved.shared, saved.as_imported, saved.left_out], [1, count - 1, 0])
        // An older Worker can read Ledger. Manage the pair on the updated Worker.
        await app.restart(previous)
        assert.deepEqual(await ledger(), before)
        await app.restart(process.cwd())
        assert.equal((await receipt(plan)).ok, true)
        await finish(firstPlan, true)
      }
      assert.equal((await records()).as_imported, count)
      const after = await ledger()
      assert.equal(after.total, count)
      const post = after.items.find(row => row.network_id === '7101')
      assert.deepEqual([post.imported, post.text, post.results.source, post.results.values], sprout
        ? [second, 'Sprout words', second, { impressions: 330, comments: 4 }]
        : [second, 'Hootsuite words', second, { impressions: 110, likes: 0 }])
      const neighbor = rows => rows.items.find(row => row.network_id === '7102')
      if (sprout) assert.deepEqual(neighbor(after), neighbor(before))
      await app.restart(previous)
      assert.deepEqual(await ledger(), after)
      assert.equal((await receipt(plan)).counts.present, count)
      await app.restart(process.cwd())
      const repeat = await review(second)
      assert.deepEqual([repeat.already_applied, repeat.plan_id, repeat.counts.unchanged], [true, plan.plan_id, count])
      await finish(plan, true)
      assert.deepEqual(await receipt(skipped), original)
      assert.deepEqual((await ledger()).items, sprout ? [neighbor(before)] : [])
      await finish(skipped, true)
      assert.equal((await ledger()).total, 0)
    })
  }
}
