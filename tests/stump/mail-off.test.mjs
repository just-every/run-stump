import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ownerSigninDigest } from '../../src/modules/operator-auth/owner-signin-grant.mjs'
import { stump } from './instance.mjs'

test('a mail-off installation refuses email and lets its owner in by a one-time owner link or their owner key', async t => {
  const app = await stump({ bindings: {
    MAIL_PROVIDER: 'none', MAIL_FROM: undefined, MAIL_API_KEY: undefined,
    RER_DEPLOY_FINGERPRINT: 'synthetic-fingerprint', RER_DEPLOY_VERSION: '0.1.6', RER_VERSION: { id: randomUUID() },
  } })
  t.after(() => app.stop())
  const owner = await app.owner()
  const email = 'synthetic-stump-owner@example.com'
  const cannotSend = { status: 409, body: { error: 'mail_off' } }
  const headers = { 'CF-Connecting-IP': '192.0.2.1' }

  const proof = await app.request('visitor', '/auth/rer-mail-proof', { method: 'HEAD' })
  assert.equal(proof.status, 200)
  assert.equal(proof.headers.get('rer-mail-proof-availability'), 'none')
  assert.equal(await proof.text(), '')

  const signIn = await app.request('visitor', '/signin?notice=sent')
  assert.equal(signIn.status, 200)
  assert.doesNotMatch(await signIn.text(), /action="\/auth\/magic-link"/)
  assert.deepEqual(await app.json('visitor', '/auth/magic-link', { email }), cannotSend)
  const invitation = { email: app.email('member'), displayName: 'Riley Green' }
  assert.deepEqual(await app.json('owner', '/auth/invite', invitation), cannotSend)
  assert.deepEqual(await app.json('owner', '/auth/step-up', { action: 'email:change' }), cannotSend)
  assert.deepEqual(app.sentTo(email), [])
  assert.deepEqual(app.sentTo(invitation.email), [])

  // Put the grant in D1 as rer signin would through Cloudflare's D1 API.
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  await app.db.prepare(`INSERT INTO oa_owner_signins(id, token_hash, operator_id, operator_version, created_at, expires_at)
    SELECT ?, ?, id, version, ?, ? FROM oa_operators WHERE id = ?`)
    .bind(randomUUID(), await ownerSigninDigest(token), now, now + 60_000, owner.id).run()
  const preview = await app.request('visitor', `/auth/owner-signin?token=${token}`)
  assert.equal(preview.status, 200)
  assert.match(await preview.text(), /action="\/auth\/owner-signin"/)
  const confirm = { method: 'POST', headers, body: JSON.stringify({ token }) }
  assert.equal((await app.request('visitor', '/auth/owner-signin', confirm)).status, 303)
  assert.equal((await app.json('visitor', '/app/api/me')).body.person.id, owner.id)
  assert.equal((await app.request('replay', '/auth/owner-signin', confirm)).status, 400)

  // The owner's own way back, with no one minting a link: the owner key made in the app, pasted on the sign-in page.
  assert.match(await (await app.request('visitor', '/signin')).text(), /href="\/auth\/owner-key\/signin"/)
  assert.equal((await app.request('stranger', '/auth/owner-key', { method: 'POST', headers, body: '{}' })).status, 403)
  const made = await app.request('owner', '/auth/owner-key', { method: 'POST', headers, body: '{}' })
  assert.equal(made.status, 201)
  const { key } = await made.json()
  const withKey = (who, value) => app.request(who, '/auth/owner-key/signin', { method: 'POST', headers, body: JSON.stringify({ key: value }) })
  assert.equal((await withKey('keyed', key)).status, 303)
  assert.equal((await app.json('keyed', '/app/api/me')).body.person.id, owner.id)
  assert.equal((await withKey('guess', '0000-0000-0000-0000-0000-0000-0000-0000')).status, 400)
  assert.equal((await app.json('guess', '/app/api/me')).status, 401)
})
