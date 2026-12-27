// Run node tests/stump/draft-returns.mjs [path/to/built-0.1.72] from this build.
// The regular sign-off journey also exercises the linked post in Compose.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const words = ['Willow Studio opens Saturday. Use the west door.', 'Willow Studio opens Saturday. Use the garden gate.', 'Willow Studio opens Sunday. Use the garden gate.']
const reasons = ['The west door is closed for repairs.', 'The opening moved to Sunday.']

async function desk(t, checkout) {
  // Even with every return in the same millisecond, keep the order Stump recorded.
  const now = Date.now()
  const app = await stump({ checkout, restartable: true, clock: () => now })
  t.after(() => app.stop())
  await app.owner()
  const act = async (who, tool, args) => {
    const response = await app.action(who, tool, args)
    assert.equal(response.status, 200, response.body?.code)
    return response.body.result
  }
  // Fictional channel names only, without credentials, posts or a queue.
  const profiles = ['willow_example', 'willow_other'].map(id => ({ id, service: 'twitter', service_username: id, timezone: 'UTC' }))
  const file = { format: 'buffer-api-v1', profiles, updates: {} }
  const { plan_id } = await act('owner', 'stump.data.import', { action: 'import_plan', source: 'buffer', file: { name: 'channel.json', text: JSON.stringify(file) } })
  assert.equal((await act('owner', 'stump.data.import', { action: 'import_apply', plan_id })).done, true)
  const { items: channels } = await act('owner', 'stump.drafts.preview', { action: 'targets' })
  assert.deepEqual(channels.map(c => c.state), ['expired', 'expired'])
  const account_id = channels.find(c => c.handle === 'willow_example').id, people = {}
  for (const [who, role] of [['writer', 'contributor'], ['reviewer', 'editor'], ['editor', 'editor'], ['poster', 'poster'], ['other', 'contributor']]) {
    const email = app.email(who)
    people[who] = (await act('owner', 'stump.team.manage', { action: 'invite', email, display_name: who, role, connection: 'employee' })).id
    assert.equal(await app.signIn(who, email), 303)
  }
  const path = person => act('owner', 'stump.team.signoff', { action: 'set', account_id, steps: [{ person_ids: [people[person]], mode: 'one' }] })
  await path('reviewer')
  const create = (text, linked = true) => act('writer', 'stump.drafts.write', { action: 'create', format: 'post', network: 'x', text, ...(linked ? { account_id } : {}) })
  const revise = (item_id, args, who = 'writer') => act(who, 'stump.drafts.revise', { item_id, ...args })
  const submit = (id, revision) => revise(id, { action: 'submit', revision, account_id })
  const save = (id, expected_revision, text) => revise(id, { action: 'save', expected_revision, text })
  const sendBack = (id, { revision, review_id }, comment, who = 'reviewer') =>
    revise(id, { action: 'request_changes', revision, review_id, step: 1, account_id, comment }, who)
  return { app, people, act, channels, account_id, path, create, revise, submit, save, sendBack }
}

export async function checkChannelHistory(t, browser) {
  const { app, people, act, account_id, create, revise, submit, save, sendBack } = await desk(t)
  const { id: item_id, options } = await create(words[0])
  const attempt = (who, args) => app.action(who, 'stump.drafts.revise', { item_id, ...args })
  const get = who => revise(item_id, { action: 'get' }, who)
  const diff = { action: 'diff', from: 1, to: 2 }
  const requests = []
  for (const [i, comment] of reasons.entries()) {
    const revision = i + 1
    const round = await submit(item_id, revision)
    assert.equal(round.state, 'pending')
    assert.equal((await submit(item_id, revision)).review_id, round.review_id)
    const decision = { action: 'request_changes', revision, review_id: round.review_id, step: 1, comment }
    assert.equal((await attempt('editor', decision)).body.code, 'signoff_out_of_order')
    const returned = await sendBack(item_id, round, comment)
    assert.deepEqual([returned.state, returned.comment], ['returned', comment])
    assert.equal((await attempt('reviewer', decision)).body.code, 'conflict')
    assert.equal((await submit(item_id, revision)).state, 'returned')
    const draft = await get('writer')
    assert.deepEqual([draft.state, draft.person_id, draft.revision], ['draft', people.writer, revision])
    assert.equal(draft.editorial, undefined)
    assert.equal(draft.revisions[i].change_requests?.length, 1, 'the submitted revision keeps its one formal return')
    const [request] = draft.revisions[i].change_requests
    assert.deepEqual([request.revision, request.reason], [revision, comment])
    requests.push(request)
    const edited = await save(item_id, revision, words[i + 1])
    assert.deepEqual(edited.revisions[i].change_requests, [request])
    assert.equal((await attempt('writer', { action: 'save', expected_revision: revision, text: 'Stale words.' })).body.code, 'revision_conflict')
    assert.equal((await attempt('writer', { action: 'submit', revision })).body.code, 'revision_conflict')
    assert.equal((await attempt('reviewer', decision)).body.code, 'revision_conflict')
    const review = await revise(item_id, { action: 'review' })
    assert.deepEqual([review.state, review.comment], ['unsubmitted', null])
  }
  assert.notEqual(requests[0].id, requests[1].id)
  assert.equal(requests[0].at, requests[1].at)
  const [latest, retry] = await Promise.all([submit(item_id, 3), submit(item_id, 3)])
  assert.equal(retry.review_id, latest.review_id)
  await app.restart()
  for (const who of ['writer', 'editor']) {
    const draft = await get(who)
    assert.deepEqual([draft.state, draft.person_id, draft.account_id, draft.revision, draft.text], ['draft', people.writer, account_id, 3, words[2]])
    assert.deepEqual(draft.revisions.map(r => r.change_requests), [[requests[0]], [requests[1]], []])
    assert.deepEqual(draft.history.map(event => event.reason).filter(reason => /^(submitted|returned) revision/.test(reason)), [
      'submitted revision 1 for sign-off', 'returned revision 1 for changes',
      'submitted revision 2 for sign-off', 'returned revision 2 for changes', 'submitted revision 3 for sign-off',
    ])
    assert.deepEqual(draft.draft_summary, { change_requests: 2 })
    assert.deepEqual(draft.options, options)
    const pair = await revise(item_id, diff, who)
    assert.deepEqual(pair.before, { revision: 1, change_requests: [requests[0]] })
    assert.deepEqual(pair.after, { revision: 2, change_requests: [requests[1]] })
    assert.equal(pair.changes.filter(c => c.op !== 'insert').map(c => c.text).join(''), words[0])
    assert.equal(pair.changes.filter(c => c.op !== 'delete').map(c => c.text).join(''), words[1])
    const review = await revise(item_id, { action: 'review' }, who)
    assert.deepEqual([review.state, review.comment, review.may_sign, review.review_id], ['pending', null, false, latest.review_id])
    for (const change of [{ comment: 'An inline comment' }, { talking_points: 'A note' }, { add_alternate: { label: 'Monday', text: 'Try Monday.' } }])
      assert.equal((await attempt(who, { action: 'save', expected_revision: 3, editorial: { revision: 3, ...change } })).body.code, 'not_editable')
  }
  assert.equal((await revise(item_id, { action: 'review' }, 'reviewer')).may_sign, true)
  for (const args of [{ action: 'get' }, diff]) {
    assert.equal((await attempt('anonymous', args)).status, 401)
    assert.equal((await attempt('poster', args)).body.code, 'not_found')
  }
  assert.equal((await attempt('other', { action: 'submit', revision: 3 })).body.code, 'forbidden')
  const sign = { action: 'sign_off', revision: 3, review_id: latest.review_id, step: 1 }
  for (const who of ['writer', 'editor']) assert.equal((await attempt(who, sign)).body.code, 'signoff_out_of_order')
  const list = await act('writer', 'stump.drafts.revise', { action: 'list', state: 'draft' })
  assert.deepEqual(list.items[0].draft_summary, { change_requests: 2 })
  const preview = await act('writer', 'stump.drafts.preview', { action: 'item', item_id })
  for (const reason of reasons) assert.ok(!JSON.stringify([list, preview]).includes(reason))

  for (const [who, width] of [['writer', 390], ['editor', 1440]]) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width, height: 844 } })
    await page.context().addCookies(app.browserCookies(who))
    await page.goto(app.origin + '/app/compose')
    await page.getByRole('link', { name: /Willow Studio.*2 change requests.*In review/ }).click()
    await expect(page.getByLabel('X text')).toHaveValue(words[2])
    await expect(page.getByText(/Revision 3.*Waiting for reviewer/)).toBeVisible()
    await expect(page.getByRole('button', { name: /Add comment|Add alternate|Add talking points|Sign off|Request changes/ })).toHaveCount(0)
    await page.getByText('Earlier change requests · 2').click()
    await page.getByRole('button', { name: 'Compare returned revision 1' }).click()
    const pair = page.locator('.st-revision-texts')
    await expect(pair.getByRole('group', { name: 'Revision 3' })).toHaveText(words[2])
    await expect(pair.getByRole('group', { name: 'Formal change request for revision 1' })).toContainText(reasons[0])
    await expect(pair.getByText(reasons[1])).toHaveCount(0)
    await page.getByLabel('Later revision').selectOption('2')
    for (const [i, reason] of reasons.entries()) {
      await expect(pair.getByRole('group', { name: 'Revision ' + (i + 1), exact: true })).toHaveText(words[i])
      await expect(pair.getByRole('group', { name: 'Formal change request for revision ' + (i + 1) })).toContainText(reason)
    }
    await page.close()
  }

  // An editor losing their role may still read the words. That never
  // exposes private reasons through a fresh get, comparison or list.
  await act('owner', 'stump.team.manage', { action: 'set_role', person_id: people.editor, role: 'viewer' })
  for (const who of ['editor', 'other']) {
    const draft = await get(who), pair = await revise(item_id, diff, who)
    assert.equal(draft.text, words[2])
    assert.ok(draft.revisions.every(r => !r.change_requests))
    assert.equal(pair.before, undefined)
    assert.equal(pair.after, undefined)
    const listing = await act(who, 'stump.drafts.revise', { action: 'list', state: 'draft' })
    assert.equal(listing.items[0].draft_summary, undefined)
    for (const reason of reasons) assert.ok(!JSON.stringify([draft, pair, listing]).includes(reason))
    assert.equal((await attempt(who, { action: 'restore', revision: 1, expected_revision: 3 })).body.code, 'forbidden')
  }
  assert.equal((await revise(item_id, sign, 'reviewer')).state, 'approved')
  assert.deepEqual((await get('writer')).revisions.flatMap(r => r.change_requests), requests)
  const restored = await revise(item_id, { action: 'restore', revision: 1, expected_revision: 3 })
  assert.deepEqual([restored.revision, restored.text, restored.person_id], [4, words[0], people.writer])
  assert.deepEqual(restored.revisions.map(r => r.change_requests), [[requests[0]], [requests[1]], [], []])
  assert.equal((await revise(item_id, { action: 'review' })).state, 'unsubmitted')
  const picture = await act('writer', 'stump.items.media', { action: 'attach', item_id,
    file: { name: 'gate.png', type: 'image/png', base64: await readFile('public/favicon-32.png', 'base64') }, alt: 'Gate' })
  assert.deepEqual(picture.item.options, options)
  assert.deepEqual((await get('writer')).revisions.flatMap(r => r.change_requests), requests)
}

const direct = import.meta.filename === process.argv[1]
const stock = direct && process.argv[2] ? resolve(process.argv[2]) : null
if (stock) {
  assert.notEqual(stock, process.cwd())
  assert.equal(JSON.parse(await readFile(resolve(stock, 'package.json'), 'utf8')).version, '0.1.72')
}

if (direct) test('the writer and a second editor can reopen each returned channel revision without gaining review or note powers', async t => {
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())
  await checkChannelHistory(t, browser)
})

async function checkStandalone(t, checkout) {
  const { app, create, revise, submit, save, sendBack } = await desk(t, checkout)
  const { id } = await create(words[0], false)
  let first
  for (const [i, reason] of reasons.entries()) {
    const revision = i + 1
    const round = await submit(id, revision)
    const noted = await revise(id, { action: 'save', expected_revision: revision, editorial: {
      revision, comment: i ? 'Use the new opening date.' : 'Check the west door.', ...(first ? { supersedes: first } : {}),
    } })
    assert.equal(noted.revision, revision)
    first ??= noted.editorial.comments[0].id
    await sendBack(id, round, reason)
    await save(id, revision, words[i + 1])
  }
  await submit(id, 3)
  await app.restart()
  const draft = await revise(id, { action: 'get' }, 'editor')
  assert.deepEqual([draft.state, draft.revision, draft.text], ['draft', 3, words[2]])
  assert.deepEqual((await revise(id, { action: 'get' })).editorial, draft.editorial)
  assert.deepEqual(draft.editorial.change_requests.map(r => [r.revision, r.reason]), [[1, reasons[0]], [2, reasons[1]]])
  assert.deepEqual(draft.editorial.current.change_requests, [])
  assert.deepEqual(draft.editorial.comments.map(c => [c.revision, c.status]), [[1, 'superseded'], [2, 'earlier']])
  assert.equal(draft.editorial.comments[1].supersedes, first)
  const pair = await revise(id, { action: 'diff', from: 1, to: 2 })
  assert.equal(pair.changes.filter(c => c.op !== 'insert').map(c => c.text).join(''), words[0])
  assert.equal(pair.changes.filter(c => c.op !== 'delete').map(c => c.text).join(''), words[1])
  for (const [i, side] of [pair.before, pair.after].entries()) {
    assert.deepEqual(side.change_requests, [draft.editorial.change_requests[i]])
    assert.deepEqual(side.comments, [draft.editorial.comments[i]])
  }
}

if (stock) test('stock .72 keeps both standalone returns and the separate inline comments', t => checkStandalone(t, stock))
if (direct) test('standalone returns and replacements of inline comments stay separate on the same three texts', t => checkStandalone(t))

if (direct) test('two paths returning the same revision stay on the right variant even with identical words and times', async t => {
  const { app, act, account_id, channels, path, revise, submit, sendBack } = await desk(t)
  const { master, variants } = await act('writer', 'stump.drafts.write', { action: 'master', account_ids: channels.map(c => c.id), text: words[0] })
  const { id } = variants.find(v => v.account_id === account_id)
  const other = variants.find(v => v.id !== id)
  await sendBack(id, await submit(id, 1), reasons[0])
  await path('editor')
  await sendBack(id, await submit(id, 1), reasons[1], 'editor')
  await revise(id, { action: 'save', expected_revision: 1, text: words[0] })
  await submit(id, 2)
  await app.restart()
  const sibling = await revise(other.id, { action: 'get' })
  assert.deepEqual(sibling.revisions[0].change_requests, [])
  const preview = await act('writer', 'stump.drafts.preview', { action: 'master', master_id: master.id })
  for (const reason of reasons) assert.ok(!JSON.stringify(preview).includes(reason))
  const pair = await revise(id, { action: 'diff', from: 1, to: 2 })
  assert.deepEqual(pair.changes, [{ op: 'equal', text: words[0] }])
  assert.deepEqual(pair.before.change_requests.map(r => r.reason), reasons)
  assert.deepEqual(pair.after.change_requests, [])
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  await page.context().addCookies(app.browserCookies('writer'))
  await page.goto(app.origin + '/app/compose')
  await page.getByRole('link', { name: /Willow Studio.*2 change requests/ }).click()
  await page.getByRole('link', { name: 'View revision history for willow_example' }).click()
  await page.getByText('Earlier change requests · 2').click()
  assert.equal(new URL(page.url()).searchParams.get('item'), id)
  const requests = page.getByRole('group', { name: 'Formal change request for revision 1' })
  for (const [i, reason] of reasons.entries()) await expect(requests.nth(i)).toContainText(reason)
  await expect(page.getByRole('button', { name: 'Add comment' })).toHaveCount(0)
})

// For the separate reversal drill run this file with the built stock .72 directory.
if (stock) test('lost reasons stay missing across .72, a return on the new writer survives reversal, and a live old reason survives upgrade', async t => {
  const candidate = process.cwd()
  const { app, people, path, create, revise, submit, save, sendBack } = await desk(t, stock)
  const { id } = await create(words[0])
  const get = who => revise(id, { action: 'get' }, who)
  const review = () => revise(id, { action: 'review' })
  const history = draft => draft.revisions.flatMap(r => r.change_requests.map(c => [r.revision, c.reason]))
  for (const [i, reason] of reasons.entries()) {
    await sendBack(id, await submit(id, i + 1), reason)
    await save(id, i + 1, words[i + 1])
  }
  const third = await submit(id, 3)
  await app.restart(stock)
  for (const who of ['writer', 'editor']) {
    const draft = await get(who)
    assert.deepEqual(draft.revisions.map(r => r.revision), [1, 2, 3])
    const pair = await revise(id, { action: 'diff', from: 1, to: 2 }, who)
    assert.equal(pair.changes.filter(c => c.op !== 'insert').map(c => c.text).join(''), words[0])
    assert.equal(pair.changes.filter(c => c.op !== 'delete').map(c => c.text).join(''), words[1])
    assert.equal(draft.text, words[2])
    for (const reason of reasons) assert.ok(!JSON.stringify([draft, pair]).includes(reason))
  }
  await app.restart(candidate)
  const missing = [[1, null], [2, null]]
  assert.deepEqual(history(await get('editor')), missing)
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  await page.context().addCookies(app.browserCookies('editor'))
  await page.goto(app.origin + '/app/compose?item=' + id)
  await page.getByText('Earlier change requests · 2').click()
  await page.getByRole('button', { name: 'Compare returned revision 1' }).click()
  await page.getByLabel('Later revision').selectOption('2')
  const comparison = page.locator('.st-revision-texts')
  for (const [revision] of missing) await expect(comparison.getByRole('group', { name: 'Formal change request for revision ' + revision }))
    .toContainText('The reason for this earlier return is no longer available.')
  await page.close()
  assert.equal((await review()).review_id, third.review_id)
  const fresh = 'Name the entrance on Oak Street.'
  await sendBack(id, third, fresh)
  const kept = [...missing, [3, fresh]]
  assert.deepEqual(history(await get('writer')), kept)

  // Deliberately use the old writer on this disposable copy. It cannot show
  // the archive. It overwrites the only copy of reasons it writes itself.
  await app.restart(stock)
  assert.equal((await review()).comment, fresh)
  assert.ok(!JSON.stringify(await get('writer')).includes(fresh))
  await save(id, 3, 'Meet at the Oak Street gate.')
  await sendBack(id, await submit(id, 4), 'This old return will be overwritten.')
  await save(id, 4, 'Meet just inside the Oak Street gate.')
  const surviving = 'Give the time in the invitation.'
  await sendBack(id, await submit(id, 5), surviving)
  await save(id, 5, 'Meet at noon inside the Oak Street gate.')
  await app.restart(candidate)
  const mixed = [...kept, [4, null], [5, surviving]]
  assert.deepEqual(history(await get('editor')), mixed)
  const sixth = await submit(id, 6)
  await app.restart(stock)
  assert.equal((await review()).review_id, sixth.review_id)
  assert.equal((await get('writer')).person_id, people.writer)
  await app.restart(candidate)
  assert.deepEqual(history(await get('writer')), mixed)
  const latest = 'Use the full name of the studio.'
  await sendBack(id, sixth, latest)
  await save(id, 6, 'Meet Willow Studio at noon inside the Oak Street gate.')
  await submit(id, 7)
  await app.restart(candidate)
  assert.deepEqual(history(await get('editor')), [...mixed, [6, latest]])
  assert.equal((await review()).state, 'pending')

  // Marking ready leaves the revision number unchanged. An old review of
  // the ready post must never supply the missing reason for the draft.
  await app.restart(stock)
  const separate = (await create('Friday classes are open.')).id
  await sendBack(separate, await submit(separate, 1), 'This draft reason was lost.')
  await path('editor')
  assert.equal((await revise(separate, { action: 'mark_ready', expected_revision: 1 })).state, 'ready')
  await sendBack(separate, await submit(separate, 1), 'This reason belongs to the ready post.', 'editor')
  await save(separate, 1, 'Friday classes have space.')
  await app.restart(candidate)
  assert.deepEqual(history(await revise(separate, { action: 'get' })), [[1, null]])
  await submit(separate, 2)
  assert.deepEqual(history(await revise(separate, { action: 'get' })), [[1, null]])
})
