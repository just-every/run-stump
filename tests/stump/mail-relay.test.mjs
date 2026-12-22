import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MAIL_PROOF_PATH, MAIL_PROOF_PROTOCOL, mailProofSignature } from '../../node_modules/@runeditrun/rer/modules/operator-auth/mail-proof.mjs'
import { stump } from './instance.mjs'

test('the managed sender requires a confirmed owner and records each authorized proof once', async t => {
  const relay = 'https://relay.synthetic-stump.example/api/managed-mail/send'
  const sessionSecret = randomBytes(32).toString('hex'), fingerprint = randomUUID(), versionId = randomUUID()
  const sent = []
  let older = false
  const app = await stump({
    signedOwner: true,
    bindings: {
      MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay, MAIL_API_KEY: 'synthetic-stump-relay-key',
      SESSION_SECRET: sessionSecret, RER_DEPLOY_FINGERPRINT: fingerprint, RER_VERSION: { id: versionId },
    },
    async edge(request) {
      assert.equal(request.url, relay)
      const body = await request.json()
      if (older && body.kind !== undefined) return Response.json({ error: 'unknown_field' }, { status: 400 })
      sent.push({ auth: request.headers.get('authorization'), body })
      return Response.json({ accepted: true, queued: true, messageId: `<stump-${sent.length}@recorder.invalid>` }, { status: 202 })
    },
  })
  t.after(() => app.stop())
  const owner = await app.owner()
  const email = 'synthetic-stump-owner@example.com'

  async function signedRequest() {
    const nonce = randomBytes(32).toString('base64url'), expiresAt = Date.now() + 45_000
    const signature = await mailProofSignature(sessionSecret, { origin: app.origin, fingerprint, versionId, nonce, expiresAt })
    return { method: 'POST', headers: { 'rer-mail-proof': MAIL_PROOF_PROTOCOL }, body: JSON.stringify({ nonce, expiresAt, signature }) }
  }
  const check = init => app.request('visitor', MAIL_PROOF_PATH, init)
  assert.equal((await (await check(await signedRequest())).json()).status, 'unverified')
  assert.equal(sent.length, 0)

  const asked = await app.json('visitor', '/auth/magic-link', { email })
  assert.ok(asked.status < 400)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].auth, 'Bearer synthetic-stump-relay-key')
  assert.deepEqual([sent[0].body.to, sent[0].body.kind], [email, 'auth'])
  const token = new URL(sent[0].body.text.match(/https:\/\/[^\s]+\/auth\/confirm\?token=[A-Za-z0-9_-]+/)[0]).searchParams.get('token')
  assert.equal((await (await check(await signedRequest())).json()).status, 'unverified')
  assert.equal(sent.length, 1)
  const confirmation = await app.json('visitor', '/auth/confirm', { token })
  assert.equal(confirmation.status, 303)
  assert.equal((await app.json('visitor', '/app/api/me')).body.person.id, owner.id)

  const proof = await signedRequest()
  const result = await (await check(proof)).json()
  assert.equal(result.status, 'accepted')
  assert.equal(result.providerMessageId, '<stump-2@recorder.invalid>')
  assert.equal(sent[1].body.to, email)
  assert.equal((await check(proof)).status, 403)
  assert.equal(sent.length, 2)
  // An invitation nobody asked for says no kind, and a relay that does not know kinds still carries the sign-in link.
  assert.ok((await app.json('visitor', '/auth/invite', { email: 'synthetic-stump-member@example.com', displayName: 'Synthetic Member', role: 'member' })).status < 400)
  assert.deepEqual([sent[2]?.body.to, sent[2]?.body.kind], ['synthetic-stump-member@example.com', undefined])
  older = true
  assert.ok((await app.json('another visitor', '/auth/magic-link', { email })).status < 400)
  assert.deepEqual([sent[3]?.body.to, sent[3]?.body.kind, /\/auth\/confirm\?token=/.test(sent[3]?.body.text)], [email, undefined, true])
})
