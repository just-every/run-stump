import assert from 'node:assert/strict'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'

export async function paired(t, edge = null, clock = null, checkout = undefined) {
  const trust = testTrust(), keys = await claimKeys(), installationId = crypto.randomUUID()
  const app = await stump({ checkout, edge, clock, restartable: true, signedOwner: { keys, installationId },
    bindings: { OWNER_EMAIL: trust.email, RER_BUSINESS_TRUST: JSON.stringify(trust) } })
  t.after(() => app.stop())
  await app.owner()
  const settings = testDocument({ owner_id: 'business-owner' })
  const sync = async document => app.json('business', '/api/rer/business-settings', { settings: await signSettings(document) })
  assert.equal((await sync(settings)).status, 200)
  const context = { origin: app.origin, signer: { ...keys, issuer: app.origin, installationId },
    person: { sub: settings.owner_id, email: trust.email }, agentId: 'planning-agent',
    consent: 'planning-consent', business: settings.business, surface }
  let seq = 0
  async function adopt(document, options = {}) {
    const { policy } = await policyEnvelope(context, document, { revision: 1, seq: ++seq, ...options })
    assert.equal((await app.json('business', '/api/rer/agent-policy', { policy })).status, 200)
  }
  const token = (scope, claims) => accessToken(context, { scope, ...claims })
  return { app, context, token, adopt, sync, settings }
}
