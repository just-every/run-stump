import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MAIL_PROOF_PATH, MAIL_PROOF_PROTOCOL, mailProofSignature } from '../../node_modules/@runeditrun/rer/modules/operator-auth/mail-proof.mjs'
import { stump } from './instance.mjs'

test('the managed sender requires a confirmed owner and records each authorized proof once', async t => {
  const relay = 'https://relay.synthetic-stump.example/api/managed-mail/send'
  const sessionSecret = randomBytes(32).toString('hex'), fingerprint = randomUUID(), versionId = randomUUID()
  const sent = []
  const app = await stump({
    signedOwner: true,
    bindings: {
      MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay, MAIL_API_KEY: 'synthetic-stump-relay-key',
      SESSION_SECRET: sessionSecret, RER_DEPLOY_FINGERPRINT: fingerprint, RER_VERSION: { id: versionId },
    },
    async edge(request) {
      assert.equal(request.url, relay)
      sent.push({ auth: request.headers.get('authorization'), body: await request.json() })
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
  assert.equal(sent[0].body.to, email)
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
})
