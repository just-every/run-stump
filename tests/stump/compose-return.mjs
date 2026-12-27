// From the built candidate, run node tests/stump/compose-return.mjs /path/to/built-0.1.68
// The two builds share one disposable installation. No accounts, sign-in links or network services.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const desktop = { width: 1440, height: 900 }, narrow = { width: 390, height: 844 }
assert.ok(process.argv[2], 'Pass the directory of a built stock 0.1.68 checkout for the return check.')
const candidate = process.cwd(), stock = resolve(process.argv[2])
assert.equal(JSON.parse(await readFile(resolve(stock, 'package.json'), 'utf8')).version, '0.1.68')

async function desk(t, checkout = candidate) {
  const app = await stump({ checkout, restartable: true })
  t.after(() => app.stop())
  await app.owner()
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())

  async function action(tool, args) {
    const reply = await app.action('owner', tool, args)
    assert.equal(reply.status, 200, reply.body?.code)
    return reply.body.result
  }
  const create = async (network, text) => (await action('stump.drafts.write', { action: 'create', format: 'post', network, text })).id
  async function open(viewport, id) {
    const page = await browser.newPage({ viewport, ignoreHTTPSErrors: true })
    await page.context().addCookies(app.browserCookies('owner'))
    await page.goto(`${app.origin}/app/compose${id ? '?item=' + id : ''}`)
    const field = page.locator('textarea[id^=variant-]')
    if (id) await field.waitFor()
    const saves = []
    page.on('response', response => {
      if (!response.url().endsWith('/stump.drafts.revise')) return
      const { action, text, expected_revision } = response.request().postDataJSON()
      if (action === 'save' && text) saves.push([text, expected_revision, response.status()])
    })
    return { page, field, saves, header: page.locator('.st-variant-head'), saved: page.getByText('Saved', { exact: true }) }
  }
  // Read each saved version through the same comparison as Revision history, including spaces and line breaks.
  async function versions(item_id, words) {
    const get = await action('stump.drafts.revise', { action: 'get', item_id })
    assert.equal(get.state, 'draft')
    assert.equal(get.text, words.at(-1))
    assert.deepEqual(get.revisions.map(entry => entry.revision), words.map((_, i) => i + 1))
    for (const [i, text] of words.entries()) {
      const diff = await action('stump.drafts.revise', { action: 'diff', item_id, from: i + 1, to: words.length })
      assert.equal(diff.changes.filter(change => change.op !== 'insert').map(change => change.text).join(''), text)
    }
  }
  return { app, action, create, open, versions }
}

// Hold a real Worker request at the browser boundary. Nothing supplies a substitute response.
async function hold(page, action) {
  const gate = Promise.withResolvers()
  await page.route('**/stump.drafts.revise', async route => {
    if (route.request().postDataJSON().action === action) await gate.promise
    await route.continue()
  })
  return gate.resolve
}

async function append(page, field, letter) {
  await field.focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(letter)
}

test('Compose keeps typing through a pending write and refresh, restart and return to .68', async t => {
  const { app, action, create, open, versions } = await desk(t, stock)
  const start = 'a'.repeat(278), second = start + 'b', third = second + 'c'
  for (const timing of ['saved', 'get', 'save']) {
    const id = await create('x', start)
    await action('stump.drafts.revise', { action: 'save', item_id: id, expected_revision: 1, editorial: { revision: 1, comment: 'Keep the last two letters.' } })
    if (timing === 'saved') await app.restart(candidate)
    const { page, field, header, saved, saves } = await open(timing === 'saved' ? desktop : narrow, id)
    const release = timing === 'saved' ? null : await hold(page, timing)
    try {
      await append(page, field, 'b')
      await page.keyboard.press('Tab')
      if (timing === 'saved') await saved.waitFor()
      if (timing === 'get') {
        await expect(header).toContainText('Checking save')
        await field.press('Tab') // A second blur with identical text must not create a revision.
      }
      await append(page, field, 'c')
      await expect(header).toContainText('280 / 280')
      await expect(header).toContainText('Unsaved')
      await expect(saved).toHaveCount(0)
      if (timing === 'save') await page.keyboard.press('Tab')
    } finally { await release?.() }
    if (timing !== 'save') {
      await expect(page.getByText('Revision history · 2')).toBeVisible()
      await expect(field).toBeFocused()
      await expect(field).toHaveValue(third)
      await expect(header).toContainText('Unsaved')
      await versions(id, [start, second])
      await page.keyboard.press('Tab')
    }
    await expect(page.getByText('Revision history · 3')).toBeVisible()
    await expect(saved).toBeVisible()
    await expect(saved).toBeInViewport()
    await expect(field).toHaveValue(third)
    await page.getByText('Revision history · 3').click()
    await page.getByLabel('Earlier revision').selectOption('1')
    await expect(page.getByRole('group', { name: 'Revision 3', exact: true })).toHaveText(third)
    await expect(page.getByRole('group', { name: 'Inline comment on revision 1' })).toContainText('Keep the last two letters.')
    await versions(id, [start, second, third])
    assert.deepEqual(saves, [[second, 1, 200], [third, 2, 200]])
    await page.close()
    if (timing === 'save') for (const checkout of [candidate, stock]) {
      await app.restart(checkout)
      const reopened = await open(desktop, id)
      await expect(reopened.field).toHaveValue(third)
      await expect(reopened.header).toContainText('280 / 280')
      await reopened.page.getByText('Revision history · 3').click()
      await reopened.page.getByLabel('Earlier revision').selectOption('1')
      await expect(reopened.page.getByRole('group', { name: 'Inline comment on revision 1' })).toContainText('Keep the last two letters.')
      await versions(id, [start, second, third])
      await reopened.page.close()
    }
  }
})

test('a competing edit stops the queue, keeps the unsaved words and never retries on blur', async t => {
  const { create, open, versions } = await desk(t)
  const id = await create('x', 'Meet at the pier.')
  const author = await open(narrow, id), other = await open(desktop, id)
  const release = await hold(author.page, 'save')
  try {
    await author.field.fill('Meet at the pier at noon.')
    await author.field.press('Tab')
    await author.field.fill('Meet at the pier at noon. Bring a map.')
    await author.field.press('Tab')
    await other.field.fill('Meet at the boathouse.')
    await other.field.press('Tab')
    await expect(other.saved).toBeVisible()
  } finally { await release() }
  await expect(author.page.getByRole('alert')).toContainText('saved draft changed')
  await expect(author.page.getByText('Saved revision 2', { exact: true })).toBeVisible()
  await expect(author.page.getByText('Meet at the boathouse.', { exact: true })).toBeVisible()
  await expect(author.field).toHaveValue('Meet at the pier at noon. Bring a map.')
  await expect(author.header).toContainText('Unsaved')
  author.page.once('dialog', dialog => dialog.dismiss())
  await author.page.getByRole('button', { name: 'Use saved text' }).click()
  await expect(author.field).toHaveValue('Meet at the pier at noon. Bring a map.')
  await author.field.press('Tab')
  await author.page.getByRole('button', { name: 'Check latest revision' }).click()
  await versions(id, ['Meet at the pier.', 'Meet at the boathouse.'])
  assert.deepEqual(author.saves, [['Meet at the pier at noon.', 1, 409]])
  // Even a deliberate save after comparison must not overwrite a newer edit unseen by the author.
  const firstTry = 'Meet at the boathouse at noon. Bring a map.'
  await author.field.fill(firstTry)
  await other.field.fill('Meet at the lookout.')
  await other.field.press('Tab')
  await expect(other.page.getByText('Revision history · 3')).toBeVisible()
  await author.page.getByRole('button', { name: 'Save as revision 3' }).click()
  await expect(author.page.getByText('Saved revision 3', { exact: true })).toBeVisible()
  await expect(author.field).toHaveValue(firstTry)
  const combined = 'Meet at the lookout at noon. Bring a map.'
  await author.field.fill(combined)
  await author.page.getByRole('button', { name: 'Save as revision 4' }).click()
  await expect(author.saved).toBeVisible()
  await versions(id, ['Meet at the pier.', 'Meet at the boathouse.', 'Meet at the lookout.', combined])
  assert.deepEqual(author.saves, [['Meet at the pier at noon.', 1, 409], [firstTry, 2, 409], [combined, 3, 200]])
})

test('losing a real save reply stops the queue even when the first edit reached storage', { timeout: 60_000 }, async t => {
  const { create, open, versions } = await desk(t)
  const start = 'Orchard gate.', first = 'Orchard gate at noon.', next = 'Orchard gate at noon. Bring a basket.'
  const id = await create('x', start)
  const { page, field, saved } = await open(narrow, id)
  const posted = [], committed = Promise.withResolvers(), release = Promise.withResolvers()
  await page.route('**/stump.drafts.revise', async route => {
    const { action, text, expected_revision } = route.request().postDataJSON()
    if (action !== 'save') return route.continue()
    posted.push([text, expected_revision])
    if (posted.length > 1) return route.continue()
    // Forward the request once. Fail the connection only after the Worker answered and the second edit is waiting.
    const response = await route.fetch({ maxRetries: 0 })
    committed.resolve(response.status())
    await release.promise
    await response.dispose()
    await route.abort('connectionreset')
  })
  try {
    await field.fill(first)
    await field.press('Tab')
    assert.equal(await committed.promise, 200)
    await field.fill(next)
    await field.press('Tab')
    await versions(id, [start, first])
  } finally { release.resolve() }
  await expect(page.getByRole('alert')).toContainText('Save could not be confirmed')
  await expect(page.getByText('Saved revision 2', { exact: true })).toBeVisible()
  await expect(field).toHaveValue(next)
  await field.press('Tab')
  await versions(id, [start, first])
  assert.deepEqual(posted, [[first, 1]])
  await page.getByRole('button', { name: 'Save as revision 3' }).click()
  await expect(saved).toBeVisible()
  await versions(id, [start, first, next])
  assert.deepEqual(posted, [[first, 1], [next, 2]])
})

test('Compose distinguishes network counts, hidden link tags and the draft save limit before blur', async t => {
  const { action, create, open, versions } = await desk(t)
  await action('stump.links.manage', { action: 'set_rules', own_domains: ['orchard.example'], mediums: { published: 'social', handoff: 'community' } })
  const { page } = await open(narrow)
  const post = page.getByRole('textbox', { name: 'Post text' })
  await post.fill('a'.repeat(400))
  for (const name of ['X', 'Bluesky', 'Mastodon', 'LinkedIn', 'Facebook', 'Instagram']) {
    await page.getByRole('button', { name: name + ' · no account yet', exact: true }).click()
  }
  const counts = page.locator('#draft-counts')
  await expect(post).toHaveAccessibleDescription(/X 400 \/ 280/)
  await expect(counts.locator('.over')).toHaveCount(2)
  for (const label of ['X 400 / 280', 'Bluesky 400 / 300', 'Mastodon 400 / 500', 'LinkedIn 400 / 3,000', 'Facebook 400 / 63,206', 'Instagram 400 / 2,200']) {
    await expect(counts).toContainText(label)
  }
  await post.fill('👨‍👩‍👧‍👦'.repeat(121))
  await expect(counts).toContainText('Bluesky 121 / 300 · Over byte limit')
  await expect(counts).toContainText('X 242 / 280')
  await post.fill('|'.repeat(1501))
  await expect(counts).toContainText('Over after formatting')
  await post.fill('a'.repeat(25_001))
  await expect(post).toHaveValue('a'.repeat(25_001))
  await expect(page.getByRole('button', { name: 'Save drafts' })).toBeDisabled()
  await expect(page.getByText(/Cannot save/)).toContainText('Shorten by 1')
  const question = page.waitForEvent('dialog')
  const leaving = page.getByRole('link', { name: 'Draft plan', exact: true }).click()
  const dialog = await question
  assert.equal(dialog.type(), 'confirm')
  await dialog.dismiss()
  await leaving
  await expect(post).toHaveValue('a'.repeat(25_001))
  for (const name of ['Bluesky', 'Mastodon', 'LinkedIn', 'Facebook', 'Instagram']) {
    await page.getByRole('button', { name: name + ' · no account yet', exact: true }).click()
  }
  const opening = 'This Saturday in the orchard.'
  await post.fill(opening)
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'X text' })).toHaveValue(opening)
  await versions(new URL(page.url()).searchParams.get('item'), [opening])
  await page.close()

  const link = ' https://orchard.example/info'
  const raw = 'm'.repeat(235 - link.length) + link
  const skyId = await create('bluesky', raw)
  const sky = await open(narrow, skyId)
  await expect(sky.field).toHaveValue(raw)
  await expect(sky.header).toContainText('301 / 300 · 1 over · after link tags')
  await sky.field.fill(raw + '!')
  await expect(sky.header).toContainText('302 / 300 · 2 over · after link tags')
  await sky.field.fill(raw + '/elsewhere')
  await expect(sky.header).toContainText('before link tags')
  await expect(sky.header).toContainText('Last saved · 301 / 300')
  const shorter = raw.slice(1)
  await sky.field.fill(shorter)
  await expect(sky.field).toHaveAccessibleDescription(/300 \/ 300 · after link tags.*Unsaved/)
  await expect(sky.header.locator('.over')).toHaveCount(0)
  await expect(sky.field).toBeFocused()
  assert.deepEqual(sky.saves, [])
  await sky.field.press('Tab')
  await expect(sky.saved).toBeVisible()
  await versions(skyId, [raw, shorter])
  assert.equal((await action('stump.drafts.check', { action: 'run', item_id: skyId })).counts[0].count, 300)

  for (const [network, fits] of [
    ['mastodon', 'n'.repeat(495) + ' @kit@peartree.example'],
    ['x', 'a'.repeat(256) + ' https://very-long-domain.example/very-long-path'],
    ['linkedin', '|'.repeat(1500)],
    ['bluesky', '👨‍👩‍👧‍👦'.repeat(120)],
  ]) {
    const { field, header, page, saves } = await open(desktop, await create(network, fits + '!'))
    const marked = page.locator('.st-variant-marks mark')
    await expect(marked).toHaveText('!')
    if (network === 'mastodon') {
      await field.fill('n' + fits + '!')
      await expect(marked).toHaveText(['t', '!'])
    }
    await field.fill(fits)
    await expect(header).toContainText('Unsaved')
    await expect(header.locator('.over')).toHaveCount(0)
    await expect(marked).toHaveCount(0)
    await expect(field).toBeFocused()
    assert.deepEqual(saves, [])
    await page.close()
  }

  const fbId = await create('facebook', 'Fictional fruit stand')
  const fb = await open(narrow, fbId)
  const limit = 'a'.repeat(24_999) + '🍐'
  await fb.field.fill(limit + '!')
  await expect(fb.field).toHaveAccessibleDescription(/25,002 \/ 63,206.*25,001 \/ 25,000/)
  await fb.field.press('Tab')
  await expect(fb.page.getByText(/Cannot save/)).toBeInViewport()
  await expect(fb.field).toHaveValue(limit + '!')
  await expect(fb.header).toContainText('Unsaved')
  await versions(fbId, ['Fictional fruit stand'])
  assert.deepEqual(fb.saves, [])
  await fb.field.fill(limit)
  await expect(fb.page.getByText(/Cannot save/)).toHaveCount(0)
  await fb.field.press('Tab')
  await expect(fb.saved).toBeVisible()
  await versions(fbId, ['Fictional fruit stand', limit])
})
