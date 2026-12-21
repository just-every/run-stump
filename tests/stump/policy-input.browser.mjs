import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { autonomousPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { stump } from './instance.mjs'
import { paired } from './paired.mjs'

const ownerPath = '/agents/api/policy'
const delivery = '/api/rer/agent-policy'
const receipt = 'Rer-Adopted-Policy-Sha256'
const digest = text => createHash('sha256').update(text).digest('hex')
const rule = { id: 'limit', seed: 'stump', class: 'money', counterparty: 'x', do: 'blocked' }
const count = { id: 'count', class: 'external', do: 'blocked', seed: 'stump' }
const source = rules => JSON.stringify({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules, ...rules] }, null, 2)
const amount = token => ({ amount: JSON.rawJSON(token), currency: 'uSd' })
const exact = source([
  { ...rule, max: amount('50e-4'), max_per_day: amount('8589934591.999999') },
  { ...rule, id: 'micro', class: 'commitment', max: amount('0.000001') },
  { ...count, max: JSON.rawJSON('250e-1') },
])

function* rejected() {
  for (const key of ['max', 'max_per_day']) {
    const path = '$.rules[1].' + key
    for (const token of ['1e-400', '1.0000000000000000001', '8589934591.9999999']) {
      yield [source([{ ...count, [key]: JSON.rawJSON(token) }]), path]
      yield [source([{ ...rule, [key]: amount(token) }]), path + '.amount']
    }
    yield [source([{ ...rule, [key]: amount('8589934592') }]), path + '.amount']
    const counted = source([{ ...count, [key]: 25 }])
    yield [counted.replace('"' + key + '":', '"' + key + '": 0, "\\u006d' + key.slice(1) + '":'), path]
    const valid = source([{ ...rule, [key]: amount('0.005') }])
    yield [valid.replace('"amount":', '"amount": 0, "am\\u006funt":'), path + '.amount']
  }
}

// Sign the exact wire text, including repeated members. The inner revision
// authenticates the canonical document a lossy receiver would have accepted.
async function signed(context, raw) {
  const document = JSON.parse(raw)
  const { payload } = await policyEnvelope(context, document, { revision: 2, seq: 2 })
  const { kid, privateKey } = context.signer
  const encode = text => Buffer.from(text).toString('base64url')
  const header = JSON.stringify({ alg: 'ES256', typ: 'rer-agent-policy+jwt', kid })
  const claims = JSON.stringify(payload).replace(JSON.stringify(document), () => raw)
  const input = encode(header) + '.' + encode(claims)
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, Buffer.from(input))
  return input + '.' + encode(signature)
}

async function retained(app) {
  return {
    state: await app.db.prepare('SELECT * FROM agent_door_state WHERE id=1').first(),
    events: (await app.db.prepare("SELECT event FROM agent_door_events WHERE json_extract(event,'$.type')='policy.adopted' ORDER BY rowid").all()).results,
  }
}

test('owner saves and the built editor preserve original policy tokens through validation', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const body = raw => '{"document":' + raw + '}'
  const put = raw => app.request('owner', ownerPath, { method: 'PUT', body: body(raw) })
  assert.equal((await put(exact)).status, 200)
  const before = await retained(app)
  assert.deepEqual((await app.json('owner', ownerPath)).body.document, JSON.parse(exact))
  for (const [raw, path] of rejected()) {
    const response = await put(raw)
    const error = await response.json()
    assert.deepEqual([response.status, error.code, error.path], [400, 'policy_document_invalid', path])
    assert.deepEqual(await retained(app), before)
  }

  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH, args: ['--ignore-certificate-errors'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  await page.context().addCookies(app.browserCookies('owner'))
  await page.goto(app.origin + '/agents')
  await page.getByText('Edit policy document').click()
  const editor = page.getByRole('textbox', { name: 'Policy document' })
  async function edit(raw, status) {
    await editor.fill(raw)
    const pending = page.waitForResponse(app.origin + ownerPath)
    await editor.blur()
    const response = await pending
    assert.deepEqual(response.request().postDataBuffer(), Buffer.from(body(raw)))
    assert.equal(response.status(), status)
  }
  for (const [raw] of rejected()) {
    await edit(raw, 400)
    await expect(editor).toHaveAttribute('aria-invalid', 'true')
    await expect(editor).toHaveValue(raw)
  }
  assert.deepEqual(await retained(app), before)
  await edit(exact, 200)
  assert.deepEqual(await retained(app), before)
})

test('signed policy rejection keeps the installed head and receipt, exact delivery receipts the original JWS', async t => {
  const { app, context, adopt } = await paired(t)
  await adopt(autonomousPolicy())
  const head = async () => (await app.json('owner', ownerPath + '/head')).body.head
  const installed = await head()
  assert.match(installed.policy_sha256, /^[a-f0-9]{64}$/)
  const before = await retained(app)
  const post = policy => app.request('business', delivery, { method: 'POST', body: JSON.stringify({ policy }) })
  for (const [raw, path] of rejected()) {
    const response = await post(await signed(context, raw))
    const error = await response.json()
    assert.deepEqual([response.status, error.code, error.path], [400, 'policy_document_invalid', path])
    assert.equal(response.headers.get(receipt), null)
    assert.deepEqual(await head(), installed)
    assert.deepEqual(await retained(app), before)
  }
  const policy = await signed(context, exact)
  const response = await post(policy)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get(receipt), digest(policy))
  assert.equal((await head()).policy_sha256, digest(policy))
  const accepted = await retained(app)
  assert.deepEqual(JSON.parse(accepted.state.envelope).document, JSON.parse(exact))
  assert.equal(accepted.events.length, before.events.length + 1)

  // Keep the old Worker isolated. Inspect only the same disposable D1.
  if (process.env.STUMP_PRECISION_BASE) {
    await app.restart(process.env.STUMP_PRECISION_BASE)
    assert.deepEqual(await retained(app), accepted)
  }
  await app.restart(process.cwd())
  assert.deepEqual(await retained(app), accepted)
  assert.equal((await head()).policy_sha256, digest(policy))
})
