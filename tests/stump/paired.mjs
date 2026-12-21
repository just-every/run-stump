import assert from 'node:assert/strict'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'

export async function installation(t, owner_id, options = {}) {
  const keys = await claimKeys(), installationId = crypto.randomUUID()
  const trust = testTrust({ subject: installationId })
  const app = await stump({ ...options, restartable: true, signedOwner: { keys, installationId },
    bindings: origin => ({ OWNER_EMAIL: trust.email,
      RER_BUSINESS_TRUST: JSON.stringify({ ...trust, issuer: origin, audience: origin }) }) })
  t.after(() => app.stop())
  const owner = await app.owner()
  const identity = { iss: app.origin, aud: app.origin, sub: installationId }
  const settings = testDocument({ ...identity, owner_id })
  const sync = async document => app.json('business', '/api/rer/business-settings', {
    settings: await signSettings({ ...document, ...identity }),
  })
  assert.equal((await sync(settings)).status, 200)
  return { app, owner, settings, sync, signer: { ...keys, issuer: app.origin, installationId } }
}

export async function paired(t, edge = null, clock = null, checkout = undefined) {
  const { app, settings, sync, signer } = await installation(t, 'business-owner', { checkout, edge, clock })
  const context = { origin: app.origin, signer,
    person: { sub: settings.owner_id, email: settings.email }, agentId: 'planning-agent',
    consent: 'planning-consent', business: settings.business, surface }
  let seq = 0
  async function adopt(document, options = {}) {
    const { policy } = await policyEnvelope(context, document, { revision: 1, seq: ++seq, ...options })
    assert.equal((await app.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  const token = (scope, claims) => accessToken(context, { scope, ...claims })
  return { app, context, token, adopt, sync, settings }
}
