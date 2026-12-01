import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { stump } from './stump/instance.mjs'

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

// The name rer setup saves in src/branding.json, not the seed's, heads the signed-in shell: build a copy of this
// checkout under another company's name and read the setup page and the app shell it serves.
const name = 'Ashgrove Commercial Joinery and Fit-out', root = process.cwd(), branded = await mkdtemp(join(tmpdir(), 'stump-branding-'))
try {
  await cp(root, branded, { recursive: true, filter: source => {
    const top = relative(root, source).split(sep)[0]
    return !top.startsWith('.') && !['dist', 'node_modules', 'exports'].includes(top)
  } })
  await symlink(join(root, 'node_modules'), join(branded, 'node_modules'), 'dir')
  const file = join(branded, 'src/branding.json')
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), name }))
  execFileSync(process.execPath, [join(branded, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: branded, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  const app = await stump({ checkout: branded })
  try {
    await app.owner()
    const shell = []
    for (const path of ['/app/setup', '/app']) {
      const html = await (await app.request('owner', path)).text()
      shell.push([html.match(/<title>([^<]*)<\/title>/)?.[1], ...[...html.matchAll(/<span data-rer-name="true">([^<]*)<\/span>/g)].map(match => match[1])])
    }
    // Setup's title and wordmark, then the shell's title, sidebar wordmark and narrow top-bar wordmark.
    assert.deepEqual(shell, [[`Set up ${name}`, name], [name, name, name]])
  } finally {
    await app.stop()
  }
} finally {
  await rm(branded, { recursive: true, force: true })
}
console.log('A build under another company name shows that name, not the seed\'s, in the signed-in shell and its browser titles.')
