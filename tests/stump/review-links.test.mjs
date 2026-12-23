import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createPortability } from '../../node_modules/@runeditrun/rer/modules/portability/index.mjs'
import archivePolicy from '../../scripts/stump/archive-policy.mjs'
import { stump } from './instance.mjs'

let app
before(async () => { app = await stump(); await app.owner() })
after(() => app?.stop())

const ok = answer => { assert.equal(answer.status, 200, JSON.stringify(answer.body?.code ?? null)); return answer.body.result }
const draft = fields => app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', network: 'bluesky', ...fields }).then(ok)
const share = (fields, who = 'owner') => app.action(who, 'stump.drafts.share', fields)
const revise = (action, item, fields = {}) => app.action('owner', 'stump.drafts.revise', { action, item_id: item.id, ...fields }).then(ok)
const link = (item, fields = {}) => share({
  action: 'create', item_id: item.id, revision: item.revision, expires_at: new Date(Date.now() + 3_600_000).toISOString(), ...fields,
}).then(ok)
const pathOf = preview => new URL(preview.url).pathname
const open = path => app.request('outside', path)
const comment = (path, fields = { name: 'Riley', comment: 'Use a shorter first sentence.' }, headers = {}) =>
  app.request('outside', path, { method: 'POST', type: 'application/x-www-form-urlencoded', headers, body: new URLSearchParams(fields).toString() })

test('an outside reviewer sees one saved revision and sends named comments only through a comment-enabled link', async () => {
  const original = await draft({ format: 'thread', parts: ['Shared <script> & notes', 'Another shared part'] })
  const unrelated = await draft({ text: 'Unrelated private draft' })
  const discussion = await link(original, { allow_comments: true })
  const viewOnly = await link(original)
  const path = pathOf(discussion)
  assert.equal(new URL(discussion.url).origin, app.origin)
  const first = await open(path)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('cache-control'), 'no-store')
  assert.match(first.headers.get('x-robots-tag'), /noindex/)
  assert.match(first.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const originalHtml = await first.text()
  assert.match(originalHtml, /Revision 1/)
  assert.match(originalHtml, /Bluesky · Part 1/)
  assert.match(originalHtml, /Bluesky · Part 2/)
  assert.match(originalHtml, /\/ 300/)
  assert.match(originalHtml, /Shared &lt;script&gt; &amp; notes/)
  assert.match(originalHtml, /Another shared part/)
  assert.match(originalHtml, /<form/)
  assert.doesNotMatch(originalHtml, /Unrelated private draft|synthetic-stump-owner|<script/)
  assert.ok(!originalHtml.includes(original.id) && !originalHtml.includes(unrelated.id))

  const edited = await revise('save', original, { parts: ['Private update after sharing', 'A different second part'] })
  assert.equal(edited.revision, 2)
  assert.equal(await (await open(path)).text(), originalHtml)
  const stale = await share({ action: 'create', item_id: original.id, revision: 1, expires_at: discussion.expires_at })
  assert.equal(stale.status, 409)
  const replacement = await link(edited)
  const replacementHtml = await (await open(pathOf(replacement))).text()
  assert.match(replacementHtml, /Revision 2/)
  assert.match(replacementHtml, /Private update after sharing/)
  assert.doesNotMatch(replacementHtml, /Shared &lt;script&gt;/)

  const readOnly = await open(pathOf(viewOnly))
  assert.equal(readOnly.status, 200)
  assert.doesNotMatch(await readOnly.text(), /<form|Send comment/)
  assert.equal((await comment(pathOf(viewOnly))).status, 403)
  assert.equal((await comment(path, { name: ' ', comment: 'Missing name' })).status, 400)
  assert.equal((await comment(path, undefined, { origin: 'https://outside.example' })).status, 403)
  const sent = await comment(path, { name: ' Riley & Co. ', comment: ' Please keep the <draft> private. ' })
  assert.equal(sent.status, 303)
  assert.equal(sent.headers.get('location'), `${path}?comment=sent`)
  const confirmation = await open(sent.headers.get('location'))
  assert.match(await confirmation.text(), /Comment sent\./)
  const privateRead = await app.json('outside', '/app/api/me')
  assert.equal(privateRead.status, 401)
  assert.equal((await share({ action: 'list', item_id: original.id }, 'outside')).status, 401)

  const review = ok(await share({ action: 'list', item_id: original.id }))
  assert.equal(review.can_manage, true)
  assert.equal(review.links.length, 3)
  assert.ok(review.links.every(entry => !Object.hasOwn(entry, 'url')))
  const onItem = (await revise('get', original)).history.filter(event => event.outside)
  assert.deepEqual(review.history, onItem)
  assert.equal(onItem.length, 6)
  assert.ok(onItem.every(event => Number.isFinite(Date.parse(event.at))))
  assert.equal(onItem.filter(event => event.reason === 'preview_opened').length, 5)
  assert.deepEqual(onItem.filter(event => event.reason === 'outside_comment').map(event => [
    event.link_id, event.revision, event.outside, event.reviewer_name, event.comment,
  ]), [[discussion.id, 1, true, 'Riley & Co.', 'Please keep the <draft> private.']])

  const custom = await link(await draft({ network: '__proto__', text: 'A draft for a custom network.' }))
  const customPreview = await open(pathOf(custom))
  assert.equal(customPreview.status, 200)
  assert.match(await customPreview.text(), /<h2>__proto__<\/h2>/)
})

test('expired, revoked and tampered review links reveal nothing and record no failed opens or comments', async () => {
  const item = await draft({ text: 'Private after access ends' })
  const other = await draft({ text: 'Another item on this installation' })
  const revoked = await link(item, { allow_comments: true })
  const mismatch = await share({ action: 'revoke', item_id: other.id, link_id: revoked.id })
  assert.equal(mismatch.status, 404)
  assert.equal((await open(pathOf(revoked))).status, 200)
  const revoke = { action: 'revoke', item_id: item.id, link_id: revoked.id }
  assert.equal(ok(await share(revoke)).status, 'revoked')
  assert.equal(ok(await share(revoke)).status, 'revoked')

  const valid = await link(item, { allow_comments: true })
  const validPath = pathOf(valid)
  const tampered = validPath.slice(0, -1) + (validPath.endsWith('a') ? 'b' : 'a')
  const until = Date.now() + 3000
  const short = await link(item, { allow_comments: true, expires_at: new Date(until).toISOString() })
  assert.equal((await open(pathOf(short))).status, 200)
  await wait(Math.max(0, until - Date.now()) + 20)
  for (const path of [tampered, pathOf(revoked), pathOf(short), '/review/unknown']) {
    for (const response of [await open(path), await comment(path)]) {
      assert.equal(response.status, 404)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.has('location'), false)
      assert.equal(await response.text(), 'Preview link unavailable.')
    }
    const head = await app.request('outside', path, { method: 'HEAD' })
    assert.equal(head.status, 404)
    assert.equal(await head.text(), '')
  }
  const review = ok(await share({ action: 'list', item_id: item.id }))
  assert.equal(review.links.find(entry => entry.id === short.id).status, 'expired')
  assert.deepEqual(review.history.map(event => [event.link_id, event.reason]), [
    [revoked.id, 'preview_opened'], [short.id, 'preview_opened'],
  ])
})

test('an installation archive keeps outside review history without the signed link returned to an agent', async () => {
  const owner = await app.owner()
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [{ id: 'all', class: '*', do: 'autonomous' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const issued = await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic reviewer liaison' })
  assert.equal(issued.status, 201)
  const item = await draft({ text: 'A draft for an outside review before backup.' })
  const args = { action: 'create', item_id: item.id, revision: item.revision, allow_comments: true,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(), idempotency_key: crypto.randomUUID() }
  const created = await app.mcp(issued.body.token, 'stump.drafts.share', args)
  assert.equal(created.error, null)
  const preview = created.result.structuredContent
  const replay = await app.mcp(issued.body.token, 'stump.drafts.share', args)
  assert.ok(replay.result.structuredContent.url === preview.url, 'the original installation can replay the result')
  const path = pathOf(preview)
  assert.equal((await open(path)).status, 200)
  assert.equal((await comment(path)).status, 303)
  const originalHistory = ok(await share({ action: 'list', item_id: item.id })).history
  // An agent reads the outside comment marked as someone else's words, wherever it meets it.
  for (const [tool, action] of [['stump.drafts.share', 'list'], ['stump.drafts.revise', 'get']]) {
    const read = await app.mcp(issued.body.token, tool, { action, item_id: item.id })
    assert.match(JSON.stringify(read.result.structuredContent), /Use a shorter first sentence/)
    assert.equal(read.result._meta['com.runeditrun/untrusted'], true, tool)
  }

  document.rules.push({ id: 'share', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' })
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const approvedArgs = { ...args, idempotency_key: crypto.randomUUID() }
  const pending = await app.mcp(issued.body.token, 'stump.drafts.share', approvedArgs)
  const approval = pending.result?.structuredContent?.approval ?? pending.result?._meta?.['com.runeditrun/approval']
  assert.ok(approval?.id, 'sharing waits for the owner when policy requires approval')
  const approvalPath = `/agents/api/approvals/${approval.id}`
  const detail = (await app.json('owner', approvalPath)).body.approval
  const decided = await app.json('owner', `${approvalPath}/approve`, { revision: detail.revision, summary_sha256: detail.summary_sha256 })
  assert.equal(decided.body.approval.state, 'executed')
  const approved = await app.mcp(issued.body.token, 'stump.drafts.share', approvedArgs)
  const approvedPath = pathOf(approved.result.structuredContent)
  assert.equal((await open(approvedPath)).status, 200)

  const { exports } = await createPortability({ db: app.db, policy: archivePolicy })
  const job = await exports.create(owner.id)
  let snapshot
  for (let step = 0; step < 25 && snapshot?.phase !== 'complete'; step++) {
    snapshot = await exports.advance(job, { maxParts: 10 })
  }
  assert.equal(snapshot.phase, 'complete')
  const archive = await new Response(await exports.download(job)).text()
  assert.ok(!archive.includes(path) && !archive.includes(approvedPath), 'bearer URLs must never travel with a backup')
  const rows = archive.trim().split('\n').flatMap(line => JSON.parse(line).items ?? [])
  const archivedLink = rows.find(entry => entry.table === 'stump_draft_review_links' && entry.row.id === preview.id)
  assert.deepEqual(archivedLink?.row, { id: preview.id, item_id: item.id, revision: item.revision, network: 'bluesky', allow_comments: 1,
    created_at: Date.parse(preview.created_at), expires_at: Date.parse(preview.expires_at), revoked_at: Date.parse(preview.created_at) })
  const events = rows.filter(entry => entry.table === 'stump_draft_review_events' && entry.row.link_id === preview.id).map(entry => entry.row)
  for (const event of originalHistory) {
    assert.deepEqual(events.find(row => row.id === event.id), { id: event.id, link_id: event.link_id,
      kind: event.reason, at: Date.parse(event.at), reviewer_name: event.reviewer_name, comment: event.comment })
  }
  assert.equal(events.length, originalHistory.length)
})
