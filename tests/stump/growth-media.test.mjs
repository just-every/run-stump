import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { APP_PASSWORD, RELEASE, serveTestNetwork } from '../../scripts/stump/test-network.mjs'
import { stump } from './instance.mjs'

// A valid RGB PNG whose base64 alone exceeds the old 1 MiB MCP envelope.
function artwork(width) {
  const uint = value => {
    const bytes = Buffer.alloc(4)
    bytes.writeUInt32BE(value)
    return bytes
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    return Buffer.concat([uint(data.length), body, uint(crc32(body))])
  }
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width * 3, Buffer.of(32, 90, 180))])
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(width), uint(width), Buffer.of(8, 2, 0, 0, 0)])),
    chunk('IDAT', deflateSync(Buffer.concat(Array(width).fill(row)), { level: 0 })),
    chunk('IEND', Buffer.alloc(0))])
}

test('remote artwork needs current owner approval, recovers from a failed blob upload and receives a reply on one tagged post', async t => {
  const network = await serveTestNetwork()
  t.after(() => network.close())
  const uploads = [], writes = []
  let blob
  const app = await stump({ bindings: { AUTH_LOCAL: 'true', STUMP_NETWORK_EDGE: network.origin },
    edge: async request => {
      const url = new URL(request.url)
      if (url.origin !== network.origin) return null
      const body = request.method === 'POST' ? Buffer.from(await request.arrayBuffer()) : undefined
      const upload = url.pathname === '/xrpc/com.atproto.repo.uploadBlob'
      if (upload) {
        uploads.push({ body, type: request.headers.get('content-type') })
        if (uploads.length === 1) return Response.json({ error: 'InvalidBlob', message: 'Synthetic upload refusal' }, { status: 400 })
      }
      if (url.pathname === '/xrpc/com.atproto.repo.createRecord') writes.push(JSON.parse(body))
      // fetch counts the body itself. A second length is refused where the machine has a proxy set.
      const headers = new Headers(request.headers)
      headers.delete('content-length')
      const response = await fetch(request.url, { method: request.method, headers, body })
      if (upload) blob = (await response.clone().json()).blob
      return response
    } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const connect = async args => {
    const answer = await app.action('owner', 'stump.accounts.connect', args)
    assert.equal(answer.status, 200)
    return answer.body.result
  }
  const start = await connect({ action: 'start', network: 'bluesky', owner: 'company', handle: network.company.handle })
  const { account: { id: account_id } } = await connect({ action: 'complete', connection_id: start.connection_id, app_password: APP_PASSWORD })
  const document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true },
    rules: [{ id: 'standard', class: '*', do: 'autonomous' }, { id: 'publish', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] }
  assert.equal((await app.json('owner', '/agents/api/policy', { document }, 'PUT')).status, 200)
  const { token } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Campaign agent' })).body
  const call = (tool, args) => app.mcp(token, 'stump.' + tool, args)
  const act = async (tool, args) => {
    const answer = await call(tool, args)
    assert.equal(answer.status, 200)
    assert.equal(answer.error, null)
    return answer.result.structuredContent
  }
  const ask = async args => {
    const { result, error } = await call('items.schedule', args)
    const approval = result?.structuredContent?.approval ?? result?._meta?.['com.runeditrun/approval']
    assert.ok(approval?.id, error?.code)
    return '/agents/api/approvals/' + approval.id
  }
  const approve = async path => {
    const { revision, summary_sha256 } = (await app.json('owner', path)).body.approval
    return (await app.json('owner', path + '/approve', { revision, summary_sha256 })).body.approval
  }

  await act('links.manage', { action: 'set_rules', own_domains: [new URL(RELEASE).hostname], mediums: { published: 'social', handoff: 'community' } })
  const campaign = 'calendar'
  const { id: item_id, revision, utm_content } = await act('drafts.write', { action: 'create', format: 'post', account_id, text: 'Calendar exports are here. ' + RELEASE, campaign })
  assert.match(utm_content, /^[a-z]{16}$/)
  assert.notEqual(utm_content, item_id)
  const schema = (await app.mcp(token)).result.tools.find(tool => tool.name === 'stump.items.media').inputSchema
  assert.deepEqual(schema.properties.file.required, ['name', 'type', 'base64'])
  const bytes = artwork(780)
  const file = { name: 'campaign.png', type: 'image/png', base64: bytes.toString('base64') }
  const attach = { action: 'attach', item_id, expected_revision: revision, file, alt: 'A square', idempotency_key: 'attach' }
  const pathOnly = await call('items.media', { ...attach, idempotency_key: 'path', file: 'campaign.png' })
  assert.equal(pathOnly.error?.code, 'invalid_arguments')
  const oversized = await call('items.media', { ...attach, file: { ...file, base64: artwork(1460).toString('base64') } })
  assert.equal(oversized.status, 413)
  assert.match(JSON.stringify(oversized.rpcError), /8388608 bytes/)
  const tooBig = await call('items.media', { ...attach, idempotency_key: 'too-big', file: { ...file, base64: artwork(1000).toString('base64') } })
  assert.deepEqual([tooBig.error?.code, tooBig.error?.size, tooBig.error?.limit], ['media_too_large', artwork(1000).length, 1_900_000])
  const attached = await act('items.media', attach)
  assert.deepEqual(await act('items.media', attach), attached)
  assert.equal(attached.media.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.deepEqual(attached.item.media.map(image => image.sha256), [attached.media.sha256])
  assert.ok(Buffer.from((await act('items.media', { action: 'get', media_id: attached.media.id })).base64, 'base64').equals(bytes), 'a picture can be taken out again')
  const target = { action: 'publish', account_id, item_id }
  const stale = await ask({ ...target, idempotency_key: 'old' })
  // Whoever decides reads what goes out beside the words: the picture's public description.
  assert.match((await app.json('owner', stale)).body.approval.summary.items[0], /with one image .*described as "A square"/)
  const alt = 'A solid blue square'
  const edit = { action: 'set_alt', media_id: attached.media.id, alt }
  const revised = await act('items.media', edit)
  assert.equal(revised.item.revision, attached.item.revision + 1)
  assert.equal((await approve(stale)).code, 'approval_evidence_changed')
  // Even an executed schedule cannot carry a later media revision through the due tick.
  const due = Date.now() + 60_000
  const schedule = { ...target, action: 'schedule', at: new Date(due).toISOString(), idempotency_key: 'scheduled' }
  assert.equal((await approve(await ask(schedule))).state, 'executed')
  const changed = await act('items.media', { ...edit, alt: 'Blue campaign square' })
  assert.deepEqual([changed.item.state, changed.item.scheduled_at], ['draft', null])
  await act('items.schedule', schedule)
  await app.scheduled(due)
  assert.equal((await act('drafts.check', { action: 'run', item_id })).passed, true)
  const publish = { ...target, expected_revision: changed.item.revision, idempotency_key: 'first' }
  const first = await ask(publish)
  assert.equal(uploads.length, 0)
  await approve(first)
  const failed = await act('items.schedule', publish)
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.item.error.code, 'InvalidBlob')
  assert.deepEqual(await act('items.schedule', publish), failed)
  const ledger = async () => (await act('ledger.search', { action: 'search', campaign })).items
  const [failure] = await ledger()
  assert.equal(failure.state, 'failed')
  const retry = { ...publish, idempotency_key: 'recover' }
  const pending = await ask(retry)
  assert.deepEqual([uploads.length, writes.length, network.records.size], [1, 0, 0])
  await approve(pending)
  const posted = await act('items.schedule', retry)
  assert.equal(posted.outcome, 'posted')
  assert.deepEqual(await act('items.schedule', retry), posted)
  assert.deepEqual(await act('items.schedule', publish), failed)
  assert.equal((await call('items.media', { ...edit, alt: 'Changed' })).error?.code, 'not_editable')
  assert.equal(uploads.length, 2)
  for (const upload of uploads) {
    assert.equal(upload.type, file.type)
    assert.ok(upload.body.equals(bytes))
  }
  assert.equal(writes.length, 1)
  assert.equal(network.records.size, 1)
  const [root] = network.records.values()
  const { record } = writes[0]
  assert.deepEqual(root.value, record)
  assert.equal(blob.size, bytes.length)
  assert.equal(blob.mimeType, file.type)
  assert.deepEqual(record.embed, { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: 'Blue campaign square' }] })
  const link = record.facets[0]
  const uri = link.features[0].uri
  assert.equal(Buffer.from(record.text).subarray(link.index.byteStart, link.index.byteEnd).toString(), uri)
  assert.deepEqual(Object.fromEntries(new URL(uri).searchParams), { utm_source: 'bluesky', utm_medium: 'social', utm_campaign: campaign, utm_content })
  const entries = await ledger()
  assert.equal(entries.length, 1)
  const [entry] = entries
  assert.deepEqual([entry.id, entry.state, entry.network_id, entry.text, entry.utm_content, entry.revision],
    [failure.id, 'posted', root.uri, record.text, utm_content, changed.item.revision])
  assert.deepEqual([entry.account_id, entry.person_id, entry.agent.name, entry.approved_by[0].id], [account_id, owner.id, 'Campaign agent', owner.id])
  const reader = await (await fetch(network.origin + '/_test/posts', { method: 'POST',
    body: JSON.stringify({ author: 'reader.stump-test.example', reply_to: root.uri, text: 'Does the calendar include notes?' }) })).json()
  const poll = { action: 'poll', account_id, entry_id: entry.id }
  assert.equal((await act('inbox.read', poll)).added, 1)
  assert.equal((await act('inbox.read', poll)).added, 0)
  const replies = await act('inbox.read', { action: 'list', account_id, network_id: reader.uri })
  assert.equal(replies.total, 1)
  assert.equal(replies.items[0].company_post.ledger_id, entry.id)
  assert.deepEqual([uploads.length, writes.length], [2, 1])
})
