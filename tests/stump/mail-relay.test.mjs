import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stump } from './instance.mjs'

// MAIL_PROVIDER=rer sends through Run Edit Run's relay at MAIL_RELAY_URL with the key as a bearer.
test('with the rer provider, a sign-in link is sent through the assigned relay', async t => {
  const relay = 'https://relay.synthetic-stump.example/api/managed-mail/send', sent = []
  const app = await stump({ bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay, MAIL_API_KEY: 'synthetic-stump-relay-key' }, async edge(request) {
    if (request.url !== relay) return null
    sent.push({ auth: request.headers.get('authorization'), body: await request.json() })
    return Response.json({ accepted: true, queued: true, messageId: 'synthetic-stump-relay-1' }, { status: 202 })
  } })
  t.after(() => app.stop())
  await app.owner()
  const email = 'synthetic-stump-owner@example.com'
  const asked = await app.json('visitor', '/auth/magic-link', { email }, 'POST')
  assert.ok(asked.status < 400, JSON.stringify(asked))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].auth, 'Bearer synthetic-stump-relay-key')
  assert.equal(sent[0].body.to, email)
})
