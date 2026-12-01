import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { stump } from './stump/instance.mjs'
import { watchEdge } from './stump/watch-edge.mjs'

// The installed homepage reads the claim state from D1: run the emitted Worker
// on its own migrated store, never the checkout's local data.
const persist = await mkdtemp(join(tmpdir(), 'foundation-runtime-'))
execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'foundation', '--local', '--persist-to', persist, '--config', 'dist/server/wrangler.json'], { stdio: 'pipe', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
const worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--inspector-port', '0', '--local', '--persist-to', persist, '--ip', '127.0.0.1', '--config', 'dist/server/wrangler.json', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] })
let output = ''
worker.stdout.on('data', chunk => { output += chunk })
worker.stderr.on('data', chunk => { output += chunk })
// Wrangler owns the ephemeral socket; consume its actual advertised address.
let origin
try {
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    origin ??= stripVTControlCharacters(output).match(/Ready on (http:\/\/127\.0\.0\.1:[1-9]\d*)/)?.[1]
    try { ready = origin && (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.deepEqual(Object.keys(health.deployment ?? {}).sort(), ['fingerprint', 'sourceSha', 'versionId'])
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  const branding = JSON.parse(await readFile(new URL('../src/branding.json', import.meta.url)))
  assert.ok((await document.text()).includes(branding.name))
  for (const path of ['/missing', '/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  console.log('HTTP-001 passed against emitted local Worker: health, the installed homepage, HTTP and document 404s')
} finally {
  worker.kill('SIGTERM')
  await new Promise(resolve => worker.exitCode !== null ? resolve() : worker.once('exit', resolve))
  await rm(persist, { recursive: true, force: true })
}

// Exercise the hosted demo's signed claim and readiness check against the same
// emitted Worker in each mode, with independent migrated databases.
for (const demo of [true, false]) {
  const app = await stump({ signedOwner: true, bindings: demo ? { RER_DEMO: '1' } : {} })
  try {
    const claimed = await app.claimOwner()
    assert.equal(claimed.status, 303)
    assert.equal((await app.request('owner', '/health')).status, 200)
    const landing = await app.request('owner', claimed.headers.get('location'))
    if (demo) {
      assert.equal(claimed.headers.get('location'), '/app')
      assert.equal(landing.status, 200)
      const brand = await app.action('owner', 'stump.brand.manage', { action: 'product_list' })
      const handoffs = await app.action('owner', 'stump.handoffs.manage', { action: 'queue' })
      assert.ok(brand.body.result.items.length > 0)
      assert.ok(handoffs.body.result.items.some(handoff => handoff.state === 'open' && brand.body.result.items.some(product => product.id === handoff.product_id)))
    } else {
      assert.equal(landing.headers.get('location'), '/setup')
      const confirmed = await app.request('owner', '/setup', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'confirm=yes' })
      assert.equal(confirmed.headers.get('location'), '/app/setup')
      const brand = await app.action('owner', 'stump.brand.manage', { action: 'product_list' })
      assert.deepEqual(brand.body.result.items, [])
      assert.deepEqual(brand.body.result.company_names, [])
    }
  } finally {
    await app.stop()
  }
}
console.log('Signed demo entry opens the seeded workspace; an ordinary install opens setup with an empty workspace.')

// Use the built Listening screen with real sessions and D1, with only Hacker News faked.
const fake = watchEdge({})
fake.addHn({ id: 301, title: 'Ask HN: Which crewplanner supports rotating shifts?', author: 'rota-ops', at: fake.minutes(5) })
fake.addHn({ id: 302, title: 'Ask HN: Which crewplanner works for small teams?', author: 'small-team', at: fake.minutes(60) })
const listening = await stump({ edge: fake.edge })
try {
  await listening.owner()
  const created = await listening.action('owner', 'stump.watches.manage', { action: 'create', name: 'Crew planning', terms: { any: ['crewplanner'] }, sources: [{ kind: 'hn' }] })
  assert.equal(created.status, 200)
  const browser = await chromium.launch({ args: ['--allow-insecure-localhost'] })
  try {
    const context = await browser.newContext()
    await context.addCookies(listening.browserCookies('owner'))
    const page = await context.newPage()
    await page.goto(`${listening.origin}/app/listening?watch=${created.body.result.id}`)
    const useful = page.getByRole('button', { name: 'Useful', exact: true })
    const notUseful = page.getByRole('button', { name: 'Not useful', exact: true })
    await expect(page.getByRole('heading', { name: /rotating shifts/ })).toBeVisible()
    await expect(notUseful).toHaveAttribute('aria-pressed', 'false')
    await notUseful.click()
    await expect(notUseful).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('lowered by team feedback', { exact: true })).toBeVisible()
    await page.reload()
    await expect(notUseful).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText(/Lowered by team feedback.*Not useful/)).toBeVisible()
    await expect(page.getByText('lowered by team feedback', { exact: true })).toHaveAttribute('title', /Ask HN stories/)
    await useful.click()
    await expect(useful).toHaveAttribute('aria-pressed', 'true')
    await expect(notUseful).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByText('raised by team feedback', { exact: true })).toBeVisible()
    await page.getByText('Ranking details', { exact: true }).click()
    await expect(page.getByText('author standing unknown', { exact: true })).toBeVisible()

    const listed = await listening.action('owner', 'stump.findings.work', { action: 'list', watch_id: created.body.result.id })
    const focused = listed.body.result.items.find(item => item.useful === true)
    assert.equal((await listening.action('owner', 'stump.findings.work', { action: 'dismiss', finding_id: focused.id })).status, 200)
    await page.reload()
    await expect(page.getByRole('heading', { name: /small teams/ })).toBeVisible()
    await expect(useful).toHaveAttribute('aria-pressed', 'false')
  } finally {
    await browser.close()
  }
} finally {
  await listening.stop()
}
console.log('Listening saves and reloads a finding mark and shows the effect of team feedback on similar findings.')
