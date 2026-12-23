import assert from 'node:assert/strict'
import { claimKeys } from '../../node_modules/@runeditrun/rer/modules/demo-host/claim.mjs'
import { accessToken, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { signSettings, testDocument, testTrust } from '../../src/modules/business-settings/testing/index.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { stump } from './instance.mjs'

/** `issuer` gives the Business an address of its own and leaves the owner with the session the claim began, as an installation without mail has. */
export async function installation(t, owner_id, { issuer, edge, bindings, ...options } = {}) {
  const keys = await claimKeys(), installationId = crypto.randomUUID()
  const trust = testTrust({ subject: installationId })
  const app = await stump({ ...options, restartable: true, signedOwner: { keys, installationId, issuer },
    // The mail provider stays the installation's own fake, whatever network a test brings.
    edge: edge && (request => new URL(request.url).hostname === 'api.sendgrid.com' ? null : edge(request)),
    bindings: origin => ({ OWNER_EMAIL: trust.email, ...bindings,
      RER_BUSINESS_TRUST: JSON.stringify({ ...trust, issuer: issuer ?? origin, audience: origin }) }) })
  t.after(() => app.stop())
  const owner = await app.owner()
  if (!issuer) {
    // The claim shows only that somebody holds the deployment. The owner signs in by mail, as a person who decides does.
    assert.ok((await app.request('owner', '/auth/magic-link', { method: 'POST', body: JSON.stringify({ email: trust.email }) })).status < 400)
    assert.equal(await app.signIn('owner', trust.email), 303)
  }
  const identity = { iss: issuer ?? app.origin, aud: app.origin, sub: installationId }
  const settings = testDocument({ ...identity, owner_id })
  const sync = async document => app.json('business', '/api/rer/business-settings', {
    settings: await signSettings({ ...document, ...identity }),
  })
  assert.equal((await sync(settings)).status, 200)
  return { app, owner, settings, sync, signer: { ...keys, issuer: identity.iss, installationId } }
}

export async function paired(t, edge = null, clock = null, checkout = undefined, options = {}) {
  const { app, settings, sync, signer } = await installation(t, 'business-owner', { checkout, edge, clock, ...options })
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
