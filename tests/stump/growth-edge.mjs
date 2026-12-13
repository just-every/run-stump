// An isolated provider edge for the publication journey. The repository and
// AppView share records, but their reads and delivery attempts are independent.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { transform } from 'esbuild'

const PDS = 'https://pds.meadowline.example'
const APPVIEW = 'https://public.api.bsky.app'
const COLLECTION = 'app.bsky.feed.post'
const DID = 'did:plc:meadowlineworkshop'
const HANDLE = 'meadowline.example'
const READER = 'did:plc:syntheticworkshopreader'
const readerHandle = 'workshop-reader.example'
const CHANGELOG = 'https://meadowline.example/changelog.xml'
export const RELEASE = 'https://meadowline.example/changelog/patterns'
export const replyText = 'Can a workshop run on alternating Saturdays?'

const atUri = (did, key) => `at://${did}/${COLLECTION}/${key}`
const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
const recordCid = value => {
  const digest = createHash('sha256').update(JSON.stringify(value)).digest()
  const bits = [...Buffer.from([1, 0x71, 0x12, 0x20]), ...digest].map(byte => byte.toString(2).padStart(8, '0')).join('')
  return 'b' + bits.match(/.{1,5}/g).map(part => alphabet[parseInt(part.padEnd(5, '0'), 2)]).join('')
}
const miss = () => Response.json({ error: 'RecordNotFound', message: 'Record unavailable.' }, { status: 404 })

export async function publicationEdge() {
  const installationKey = randomBytes(32).toString('hex')
  const access = randomBytes(32).toString('base64url')
  const records = new Map(), writes = [], reads = []
  let unhandled = 0
  const view = rec => ({
    uri: rec.uri, cid: rec.cid, record: rec.value, indexedAt: rec.value.createdAt,
    author: { did: rec.did, handle: rec.did === DID ? HANDLE : readerHandle },
    replyCount: [...records.values()].filter(r => r.value.reply?.parent.uri === rec.uri).length,
  })
  async function edge(request) {
    const url = new URL(request.url), method = request.method
    if (url.href === CHANGELOG && method === 'GET') {
      return new Response(`<rss version="2.0"><channel><title>Meadowline releases</title>
        <item><guid isPermaLink="false">patterns</guid><title>Flexible workshop dates</title>
        <link>${RELEASE}</link><description>Workshop bookings now support alternating weeks.</description></item></channel></rss>`,
      { headers: { 'content-type': 'application/rss+xml' } })
    }
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.createRecord' && method === 'POST') {
      assert.equal(request.headers.get('authorization'), 'Bearer ' + access)
      const { repo, collection, rkey, record } = await request.json()
      assert.equal(repo, DID)
      assert.equal(collection, COLLECTION)
      assert.ok(rkey)
      const uri = atUri(repo, rkey)
      writes.push(uri)
      if (records.has(uri)) return Response.json({ error: 'InvalidRequest', message: 'Record already exists.' }, { status: 400 })
      const row = { uri, cid: recordCid(record), value: record, did: repo }
      records.set(uri, row)
      return Response.json({ uri, cid: row.cid })
    }
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.getRecord' && method === 'GET') {
      const repo = url.searchParams.get('repo')
      assert.equal(repo, DID, "The connected PDS can read only its account's repository")
      const uri = atUri(repo, url.searchParams.get('rkey'))
      reads.push(uri)
      const row = records.get(uri)
      if (!row) return miss()
      const { did: _did, ...record } = row
      return Response.json(record)
    }
    if (url.origin === PDS && url.pathname === '/xrpc/app.bsky.actor.getProfile' && method === 'GET') {
      return Response.json({ did: DID, handle: HANDLE, followersCount: 42 })
    }
    if ([PDS, APPVIEW, 'https://api.bsky.app'].includes(url.origin) && url.pathname === '/xrpc/app.bsky.feed.getPostThread' && method === 'GET') {
      const uri = url.searchParams.get('uri'), root = records.get(uri)
      reads.push(uri)
      if (!root) return miss()
      return Response.json({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: view(root),
        replies: [...records.values()].filter(r => r.value.reply?.parent.uri === uri).map(r => ({ $type: 'app.bsky.feed.defs#threadViewPost', post: view(r) })) } })
    }
    unhandled++
    return new Response('Undeclared test network call', { status: 502 })
  }
  async function account(app, owner) {
    const entry = new URL('../../src/stump/accounts/seal.ts', import.meta.url)
    const { code } = await transform(await readFile(entry, 'utf8'), { loader: 'ts', target: 'node22', format: 'esm' })
    const { seal } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
    const id = randomUUID(), now = Date.now()
    const credentials = await seal({ INSTALLATION_KEY: installationKey }, `account:${id}`, {
      network: 'bluesky', pds_url: PDS, auth: { kind: 'password', did: DID, handle: HANDLE,
        accessJwt: access, refreshJwt: randomBytes(32).toString('base64url'),
        accessExpiresAtMs: now + 86400000, refreshExpiresAtMs: now + 86400000, passwordKind: 'app' },
    })
    await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,connected_by,connected_at,state,instance,credentials,network_user_id,created_at,updated_at)
      VALUES(?,'bluesky',?,?,'company',?,?,'connected',?,?,?,?,?)`)
      .bind(id, HANDLE, 'Meadowline Workshop', owner.id, now, PDS, credentials, DID, now, now).run()
    return id
  }
  function receiveReply(parent) {
    const record = records.get(parent)
    assert.ok(record)
    const uri = atUri(READER, 'alternating-saturdays')
    const ref = { uri: record.uri, cid: record.cid }
    const value = { $type: COLLECTION, text: replyText, createdAt: new Date().toISOString(), reply: { root: ref, parent: ref } }
    records.set(uri, { uri, did: READER, cid: recordCid(value), value })
    return uri
  }
  return {
    edge, account, bindings: { INSTALLATION_KEY: installationKey, MAIL_PROVIDER: 'none', MAIL_FROM: undefined, MAIL_API_KEY: undefined },
    feedUrl: CHANGELOG, receiveReply, records, reads, writes, unhandled: () => unhandled,
  }
}
