import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { stump } from './instance.mjs'

const bundle = await build({
  entryPoints: ['src/stump/first-run.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
})
const { applyFirstRun } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const company = {
  name: 'Daybreak Cycle Workshop',
  website: 'https://www.daybreak-cycle.example/workshop',
  email: 'hello@daybreak-cycle.example',
  about: 'Commuter bike repairs <on weekdays>.',
  offers: [
    { name: 'Commuter Tune-up', description: 'Brake and gear adjustments.', price: 85 },
    { name: 'Flat Repair', description: 'Tube replacement.' },
  ],
  people: [{ name: 'Private Team Member' }],
}

function runHook(db, content = company, demo = false) {
  const worker = withFirstRun({ fetch: () => new Response(null, { status: 204 }) }, { content, apply: applyFirstRun })
  return worker.fetch(new Request('https://example.com/'), { DB: db, ...(demo ? { RER_DEMO: '1' } : {}) })
}

test('company setup opens a public home and gives the claimed owner a populated Brand', async t => {
  const app = await stump()
  t.after(() => app.stop())

  assert.equal((await runHook(app.db, company, true)).status, 204)
  assert.equal(await app.db.prepare('SELECT 1 FROM stump_company_home').first(), null)
  assert.equal((await runHook(app.db)).status, 204)

  const home = await app.request('visitor', '/')
  const html = await home.text()
  assert.equal(home.status, 200)
  for (const text of [
    'Daybreak Cycle Workshop', 'Commuter bike repairs &lt;on weekdays&gt;.',
    'Commuter Tune-up', 'Flat Repair', 'href="https://www.daybreak-cycle.example/workshop"',
    'href="mailto:hello@daybreak-cycle.example"', 'Staff sign in',
  ]) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /Private Team Member|synthetic-stump-owner@example.com/)
  assert.equal(await (await app.request('visitor', '/', { method: 'HEAD' })).text(), '')
  assert.equal((await app.request('visitor', '/app/settings/brand')).headers.get('location'), '/signin?returnTo=%2Fapp%2Fsettings%2Fbrand')
  assert.equal((await app.request('visitor', '/setup')).headers.get('location'), '/signin?returnTo=%2Fsetup')
  assert.equal(await app.db.prepare('SELECT 1 FROM oa_first_run').first(), null)

  assert.equal((await app.claimOwner()).status, 303)
  const today = await app.request('owner', '/app')
  const setupHead = await app.request('owner', '/setup', { method: 'HEAD' })
  const setup = await app.request('owner', '/setup')
  const confirmedByGet = await app.db.prepare('SELECT 1 FROM oa_first_run').first() !== null
  const confirmed = await app.request('owner', '/setup', {
    method: 'POST', type: 'application/x-www-form-urlencoded', body: 'confirm=yes',
  })
  assert.deepEqual({
    today: today.status,
    head: [setupHead.status, setupHead.headers.get('location')],
    get: [setup.status, setup.headers.get('location')],
    confirmedByGet,
    post: [confirmed.status, confirmed.headers.get('location')],
  }, { today: 200, head: [303, '/app'], get: [303, '/app'], confirmedByGet: false, post: [303, '/app'] })
  assert.match(await today.text(), /<h1[^>]*>Today<\/h1>/)
  const list = () => app.action('owner', 'stump.brand.manage', { action: 'product_list' })
  const { items, company_names } = (await list()).body.result
  assert.deepEqual(company_names, [company.name])
  assert.deepEqual(items.map(({ name, description }) => ({ name, description })),
    company.offers.map(({ name, description }) => ({ name, description })))
  assert.equal((await app.action('visitor', 'stump.brand.manage', { action: 'product_list' })).status, 401)
  const editorEmail = app.email('editor')
  assert.equal((await app.action('owner', 'stump.team.manage', {
    action: 'invite', email: editorEmail, display_name: 'Synthetic Editor', role: 'editor', connection: 'employee',
    idempotency_key: 'first-run-editor',
  })).status, 200)
  assert.equal(await app.signIn('editor', editorEmail), 303)
  assert.equal((await app.request('editor', '/app')).status, 200)
  assert.deepEqual((await app.action('editor', 'stump.brand.manage', { action: 'product_list' })).body.result.items, items)
  assert.deepEqual((await app.action('owner', 'stump.links.manage', { action: 'rules' })).body.result.own_domains, ['daybreak-cycle.example'])
  assert.deepEqual((await app.db.prepare('SELECT created_by FROM stump_company_home').first()), { created_by: 'installer' })
  assert.equal(await app.db.prepare("SELECT count(*) AS count FROM stump_products WHERE created_by='installer'").first('count'), 2)

  const edited = await app.action('owner', 'stump.brand.manage', {
    action: 'product_update', product_id: items[0].id, description: 'Internal notes from the owner.', idempotency_key: 'product-edit',
  })
  assert.equal(edited.status, 200)
  assert.equal((await runHook(app.db)).status, 204)
  assert.equal((await runHook(app.db, { ...company, name: 'A different setup' })).status, 204)
  assert.equal((await list()).body.result.items[0].description, 'Internal notes from the owner.')
  assert.equal(await (await app.request('visitor', '/')).text(), html)
  assert.equal(await app.db.prepare('SELECT count(*) AS count FROM stump_company_home').first('count'), 1)
})

test('company setup leaves existing Brand and link decisions in place', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()

  const change = (tool, args) => app.action('owner', tool, { idempotency_key: args.action, ...args })
  assert.equal((await change('stump.brand.manage', { action: 'company_update', company_names: [] })).status, 200)
  assert.equal((await change('stump.brand.manage', { action: 'product_create', name: 'Owner product' })).status, 200)
  assert.equal((await change('stump.links.manage', {
    action: 'set_rules', own_domains: ['owner.example'], mediums: { published: 'social', handoff: 'press' },
  })).status, 200)
  await Promise.all([applyFirstRun({ DB: app.db }, company), applyFirstRun({ DB: app.db }, company)])

  const { items, company_names } = (await app.action('owner', 'stump.brand.manage', { action: 'product_list' })).body.result
  assert.deepEqual(company_names, [])
  assert.deepEqual(items.map(item => item.name), ['Owner product'])
  const { own_domains, mediums } = (await app.action('owner', 'stump.links.manage', { action: 'rules' })).body.result
  assert.deepEqual(own_domains, ['owner.example'])
  assert.equal(mediums.handoff, 'press')
  assert.equal(await app.db.prepare('SELECT count(*) AS count FROM stump_company_home').first('count'), 1)
})


test('company setup preserves every offered entry and its text on the public home and in Brand', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const offers = [
    { name: 'Tune-up', description: 'For touring bikes.' },
    { name: 'Tune-up', description: 'For commuter bikes.' },
    { name: 'Restoration for ' + 'tandems and cargo bikes '.repeat(5) + 'on request',
      description: 'We will inspect the condition and agree on the work before starting. '.repeat(16).trim() + 'Contact the workshop.' },
  ]
  await runHook(app.db, { ...company, offers, email: '"front@desk"@daybreak-cycle.example' })

  const home = await app.request('visitor', '/')
  assert.equal(home.status, 200)
  const html = await home.text()
  assert.ok(html.includes('href="mailto:%22front%40desk%22@daybreak-cycle.example"'), 'only the @ before the domain stays unescaped in the mail link')
  await app.owner()
  const brand = await app.action('owner', 'stump.brand.manage', { action: 'product_list' })
  assert.equal(brand.status, 200)
  const { items, total } = brand.body.result
  const outcome = offers.map(({ name, description }) => ({
    onHome: html.includes(`<strong>${name}</strong><p>${description}</p>`),
    inBrand: items.some(item => item.name === name && item.description === description),
  }))
  assert.deepEqual({ total, outcome }, { total: offers.length, outcome: offers.map(() => ({ onHome: true, inBrand: true })) })
})
