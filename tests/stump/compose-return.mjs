// From the built candidate, run node tests/stump/compose-return.mjs /path/to/built-0.1.69
// The two builds share one disposable installation. No accounts, sign-in links or network services.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const desktop = { width: 1440, height: 900 }, narrow = { width: 390, height: 844 }
assert.ok(process.argv[2], 'Pass the directory of a built stock 0.1.69 checkout for the return check.')
const candidate = process.cwd(), stock = resolve(process.argv[2])
assert.notEqual(stock, candidate)
assert.equal(JSON.parse(await readFile(resolve(stock, 'package.json'), 'utf8')).version, '0.1.69')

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
    const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true })
    await context.addCookies(app.browserCookies('owner'))
    const page = await context.newPage()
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
    return get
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

test('Compose keeps typing through a pending write and refresh, restart and return to .69', async t => {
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

const picture = { name: 'gate.png', type: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }
const button = (page, name) => page.getByRole('button', { name, exact: true })

// Use the page's actual tab order, including the narrow layout. No scripted focus or form submission.
async function tabTo(page, control) {
  await expect(control).toBeVisible()
  for (let i = 0; i < 50 && !await control.evaluate(element => document.activeElement === element); i++) await page.keyboard.press('Tab')
  await expect(control).toBeFocused()
  await expect(control).toBeInViewport()
}
async function activate(page, control) {
  await tabTo(page, control)
  await page.keyboard.press('Enter')
}
async function noteLocks(page, field) {
  await expect(field).not.toBeEditable()
  await expect(page.getByLabel('Product', { exact: true })).toBeDisabled()
  await expect(page.getByLabel('Alt text for gate.png')).toBeDisabled()
  await expect(button(page, 'Save alt text')).toBeDisabled()
  await expect(button(page, 'Remove gate.png')).toBeDisabled()
  await expect(button(page, 'Discard draft')).toBeDisabled()
}

test('Product and pictures wait for the note, then the next editor can trace the correction on .69 and back', async t => {
  const { app, action, create, open, versions } = await desk(t, stock)
  const original = 'Meet at the west gate.', corrected = 'Meet at the east gate.'
  const why = 'The west gate is closed.\nUse the east gate.', update = 'The new map now shows the east gate.'
  const product = await action('stump.brand.manage', { action: 'product_create', name: 'Orchard walk' })
  // Both checkouts identify as .69. Establish the original failure on the retained build.
  const words = 'Baskets are by the bridge.', baseline = await create('x', words)
  const stockPage = await open(desktop, baseline)
  await button(stockPage.page, 'Add comment').click()
  const lost = stockPage.page.getByLabel('Comment on revision 1')
  await lost.fill('The shed is closed.')
  await stockPage.page.getByLabel('Product', { exact: true }).selectOption(product.id)
  await expect(stockPage.page.getByText('Revision history · 2')).toBeVisible()
  await expect(lost).toHaveCount(0)
  await expect(button(stockPage.page, 'Cancel')).toHaveCount(0)
  await expect(stockPage.field).not.toBeEditable()
  assert.deepEqual((await versions(baseline, [words, words])).editorial.comments, [])
  await stockPage.page.close()

  const id = await create('x', original)
  await action('stump.items.media', { action: 'attach', item_id: id, file: picture })
  await app.restart(candidate)
  const wide = await open(desktop, id)
  await activate(wide.page, button(wide.page, 'Add comment'))
  const comment = wide.page.getByLabel('Comment on revision 2')
  await expect(comment).toBeFocused()
  await expect(comment).toBeInViewport()
  await wide.page.keyboard.type(why)
  await noteLocks(wide.page, wide.field)
  await expect(comment).toHaveValue(why)
  await wide.page.keyboard.press('Tab')
  await expect(button(wide.page, 'Save comment')).toBeFocused()
  await wide.page.keyboard.press('Enter')
  await expect(wide.field).toBeFocused()
  await expect(wide.field).toBeEditable()
  const initial = await versions(id, [original, original])
  assert.equal(initial.product_id, null)
  assert.equal(initial.media[0].alt, null)
  assert.deepEqual(initial.editorial.comments.map(c => [c.revision, c.text]), [[2, why]])
  await wide.page.keyboard.press('Control+a')
  await wide.page.keyboard.type(corrected)
  await wide.page.keyboard.press('Tab')
  await expect(wide.saved).toBeVisible()
  await wide.page.close()

  const { page, field } = await open(narrow, id)
  await activate(page, page.getByText(/Comment history ·/))
  await expect(page.getByText(why, { exact: true })).toBeVisible()
  await activate(page, button(page, 'Replace comment 1'))
  const replacement = page.getByLabel('Replace comment 1 with feedback on revision 3')
  await expect(replacement).toBeFocused()
  await expect(replacement).toBeInViewport()
  await page.keyboard.type(update)
  await noteLocks(page, field)
  await page.keyboard.press('Tab')
  await expect(button(page, 'Save comment')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()
  await expect(field).toBeEditable()
  await expect(field).toBeInViewport()
  const current = await versions(id, [original, original, corrected])
  const [first, second] = current.editorial.comments
  assert.equal(first.id, initial.editorial.comments[0].id)
  assert.equal(first.superseded_by, second.id)
  assert.equal(second.supersedes, first.id)
  assert.deepEqual(current.editorial.comments.map(c => [c.revision, c.text]), [[2, why], [3, update]])

  // After closing the note all three formerly destructive interactions work normally.
  await tabTo(page, page.getByLabel('Product', { exact: true }))
  await page.keyboard.press('ArrowDown')
  await expect(page.getByText('Revision history · 4')).toBeVisible()
  await tabTo(page, page.getByLabel('Alt text for gate.png'))
  await page.keyboard.type('The east gate')
  await activate(page, button(page, 'Save alt text'))
  await expect(page.getByText('Revision history · 5')).toBeVisible()
  const aimed = await versions(id, [original, original, corrected, corrected, corrected])
  assert.equal(aimed.product_id, product.id)
  assert.equal(aimed.media[0].alt, 'The east gate')
  await activate(page, button(page, 'Remove gate.png'))
  await expect(page.getByText('Revision history · 6')).toBeVisible()
  await page.close()
  for (const checkout of [stock, candidate]) {
    await app.restart(checkout)
    const reopened = await open(desktop, id)
    await expect(reopened.field).toHaveValue(corrected)
    await expect(reopened.field).toBeEditable()
    await reopened.page.getByText('Revision history · 6').click()
    await reopened.page.getByLabel('Earlier revision').selectOption('2')
    await reopened.page.getByLabel('Later revision').selectOption('3')
    await expect(reopened.page.getByRole('group', { name: 'Inline comment on revision 2' })).toContainText(why)
    await expect(reopened.page.getByRole('group', { name: 'Inline comment on revision 3' })).toContainText(update)
    const stored = await versions(id, [original, original, corrected, corrected, corrected, corrected])
    assert.equal(stored.media.length, 0)
    assert.equal(stored.product_id, product.id)
    assert.deepEqual(stored.editorial.comments.map(c => [c.id, c.revision, c.text, c.supersedes, c.superseded_by]),
      [[first.id, 2, why, undefined, second.id], [second.id, 3, update, first.id, null]])
    const diff = await action('stump.drafts.revise', { action: 'diff', item_id: id, from: 2, to: 3 })
    assert.deepEqual(diff.before.comments, [stored.editorial.comments[0]])
    assert.deepEqual(diff.after.comments, [stored.editorial.comments[1]])
    await reopened.page.close()
  }
})

const revise = (request, name) => request.url().endsWith('/stump.drafts.revise') && request.postDataJSON().action === name

test('interrupted talking points and an alternate keep their inputs until cancel or save, even across a fresh read', async t => {
  const { action, create, open, versions } = await desk(t)
  const text = 'Pick up baskets at the orchard.', id = await create('x', text)
  const product = await action('stump.brand.manage', { action: 'product_create', name: 'Apple picking' })
  await action('stump.brand.manage', { action: 'product_create', name: 'Pear picking' })
  await action('stump.items.media', { action: 'attach', item_id: id, file: picture })
  const { page, field, header } = await open(narrow, id)
  // The reverse order matters too. Don't start writing a note between a change and its new revision arriving.
  async function duringRefresh(change, pointsButton) {
    const release = await hold(page, 'get')
    try {
      const reading = page.waitForRequest(request => revise(request, 'get'))
      await change()
      await reading
      await expect(button(page, 'Add comment')).toBeDisabled()
      await expect(button(page, pointsButton)).toBeDisabled()
    } finally { release() }
  }
  await duringRefresh(() => page.getByLabel('Product', { exact: true }).selectOption(product.id), 'Add talking points')
  await expect(page.getByText('Revision history · 3')).toBeVisible()
  await activate(page, button(page, 'Add talking points'))
  const points = page.getByLabel('Talking points for editors only')
  const unfinished = 'Bring a basket.\n  Leave room for pears.'
  await expect(points).toBeFocused()
  await page.keyboard.type(unfinished)
  await noteLocks(page, field)
  await page.getByText('Revision history · 3').click()
  await expect(button(page, 'Restore revision 2 as 4')).toBeDisabled()
  const question = page.waitForEvent('dialog')
  const leaving = page.getByRole('link', { name: 'Plan this draft' }).click()
  const dialog = await question
  assert.equal(dialog.type(), 'confirm')
  await dialog.dismiss()
  await leaving
  await expect(points).toHaveValue(unfinished)
  const fresh = 'Collection starts on Saturday.'
  await action('stump.drafts.revise', { action: 'save', item_id: id, expected_revision: 3, editorial: { revision: 3, talking_points: fresh } })
  await button(page, 'Check latest revision').click()
  await expect(page.getByRole('alert')).toContainText('revision 4')
  await expect(points).toHaveValue(unfinished)
  await expect(button(page, 'Save as revision 4')).toBeDisabled()
  await expect(button(page, 'Continue on revision 4')).toBeEnabled()
  await header.click() // The narrow card may be closed while the note is open.
  await expect(field).not.toBeVisible()
  await activate(page, button(page, 'Cancel'))
  await expect(field).toBeFocused()
  await expect(field).toBeEditable()
  await expect(points).toHaveCount(0)
  const current = await versions(id, [text, text, text, text])
  assert.equal(current.editorial.current.talking_points, fresh)
  await duringRefresh(() => button(page, 'Remove gate.png').click(), 'Edit talking points')
  await expect(page.getByText('Revision history · 5')).toBeVisible()
  await activate(page, page.getByText('Alternates · 0'))
  await activate(page, button(page, 'Add alternate'))
  const label = page.getByLabel('Option label'), alternate = page.getByLabel('Alternate text')
  await expect(label).toBeFocused()
  await page.keyboard.type('Weekend')
  await page.keyboard.press('Tab')
  await expect(alternate).toBeFocused()
  const idea = 'Saturday at the orchard.\nBring a basket.'
  await page.keyboard.type(idea)
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0)
  const closing = page.waitForEvent('dialog')
  const close = page.close({ runBeforeUnload: true })
  const warning = await closing
  assert.equal(warning.type(), 'beforeunload')
  await warning.dismiss()
  await close
  await button(page, 'Check latest revision').click()
  await expect(button(page, 'Save as revision 6')).toBeEnabled()
  await expect(label).toHaveValue('Weekend')
  await expect(alternate).toHaveValue(idea)
  await activate(page, button(page, 'Save as revision 6'))
  await expect(field).toBeFocused()
  await expect(field).toBeEditable()
  const saved = await versions(id, [text, text, text, text, text, text])
  assert.deepEqual(saved.editorial.alternates.map(a => [a.added_in, a.label, a.text]), [[6, 'Weekend', idea]])
  assert.equal(saved.editorial.current.talking_points, fresh)
  assert.deepEqual(saved.editorial.comments, [])
  await activate(page, button(page, 'Edit talking points'))
  await expect(points).toBeFocused()
  await expect(points).toHaveValue(fresh)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Bring baskets.')
  await activate(page, button(page, 'Save as revision 7'))
  await expect(field).toBeFocused()
  const changes = await action('stump.drafts.revise', { action: 'diff', item_id: id, from: 6, to: 7 })
  assert.equal(changes.before.talking_points, fresh)
  assert.equal(changes.after.talking_points, fresh + ' Bring baskets.')
  assert.deepEqual(changes.changes, [{ op: 'equal', text }])
})

test('a competing correction or replacement never moves a reason to unseen words or another comment', async t => {
  const { action, create, open, versions } = await desk(t)
  const before = 'Find the blue tent.', after = 'Find the white tent.', reason = 'The tent changed colour.\n  Check the sign.'
  const id = await create('x', before)
  const { page, field } = await open(narrow, id), other = await open(desktop, id)
  const requests = []
  page.on('response', response => {
    const request = response.request()
    if (!revise(request, 'save')) return
    const { item_id, expected_revision, editorial } = request.postDataJSON()
    requests.push([item_id, expected_revision, editorial, response.status()])
  })
  await button(page, 'Add comment').click()
  const comment = revision => page.getByLabel('Comment on revision ' + revision)
  await comment(1).fill(reason)
  const release = await hold(page, 'save')
  try {
    const sending = page.waitForRequest(request => revise(request, 'save'))
    await button(page, 'Save comment').click()
    await sending
    await expect(comment(1)).not.toBeEditable()
    await expect(button(page, 'Save comment')).toBeDisabled()
    await expect(button(page, 'Cancel')).toBeDisabled()
    await other.field.fill(after)
    await other.field.press('Tab')
    await expect(other.saved).toBeVisible()
  } finally { release() }
  await expect(page.getByRole('alert')).toContainText('revision 2')
  await expect(comment(1)).toHaveValue(reason)
  await expect(comment(1)).toBeFocused()
  await expect(field).toHaveValue(after)
  await expect(page.locator('form .st-saved-copy')).toHaveText([before, after])
  await expect(button(page, 'Save comment')).toBeDisabled()
  await activate(page, button(page, 'Continue on revision 2'))
  await expect(comment(2)).toBeFocused()
  await expect(comment(2)).toHaveValue(reason)
  assert.deepEqual((await versions(id, [before, after])).editorial.comments, [])
  // The words can stay identical and still be a new revision after comparison.
  await action('stump.drafts.revise', { action: 'save', item_id: id, expected_revision: 2, editorial: { revision: 2, talking_points: 'New sign at the door.' } })
  await button(page, 'Save comment').click()
  await expect(page.getByRole('alert')).toContainText('revision 3')
  await expect(comment(2)).toHaveValue(reason)
  await expect(button(page, 'Save comment')).toBeDisabled()
  await button(page, 'Continue on revision 3').click()
  await expect(comment(3)).toHaveValue(reason)
  await button(page, 'Save comment').click()
  await expect(field).toBeEditable()
  assert.deepEqual(requests, [1, 2, 3].map(revision => [id, revision, { revision, comment: reason }, revision === 3 ? 200 : 409]))
  const saved = await versions(id, [before, after, after])
  assert.deepEqual(saved.editorial.comments.map(c => [c.revision, c.text]), [[3, reason]])
  const target = saved.editorial.comments[0].id
  await button(page, 'Replace comment 1').click()
  const local = 'The sign is beside the door.', rival = 'The sign is white too.'
  const replacing = page.getByLabel('Replace comment 1 with feedback on revision 3')
  await replacing.fill(local)
  await action('stump.drafts.revise', { action: 'save', item_id: id, expected_revision: 3, editorial: { revision: 3, comment: rival, supersedes: target } })
  await button(page, 'Save comment').click()
  await expect(page.getByRole('alert')).toContainText('already been replaced')
  await expect(replacing).toHaveValue(local)
  await expect(button(page, 'Save comment')).toBeDisabled()
  await expect(page.getByText(rival, { exact: true })).toBeVisible()
  await button(page, 'Use as a new comment on revision 3').click()
  await expect(comment(3)).toHaveValue(local)
  await button(page, 'Save comment').click()
  await expect(field).toBeFocused()
  const final = await versions(id, [before, after, after])
  assert.deepEqual(final.editorial.comments.map(c => [c.revision, c.text, c.supersedes]),
    [[3, reason, undefined], [3, rival, target], [3, local, undefined]])
  assert.equal(final.editorial.comments[0].superseded_by, final.editorial.comments[1].id)
})

test('lost comment reply and interrupted read keep the note without replay or leaking it to the next draft', async t => {
  const { action, create, open, versions } = await desk(t)
  const text = 'Meet at the jetty.', elsewhere = 'Collect lanterns at dusk.'
  const id = await create('x', text), second = await create('x', elsewhere)
  const { page, field } = await open(desktop)
  const link = words => page.locator('a.st-compose-draft').filter({ hasText: words })
  await link(text).click()
  const why = 'The pier is closed for repairs.'
  const sent = []
  let interruptRead = false
  await page.route('**/stump.drafts.revise', async route => {
    const request = route.request()
    if (interruptRead && revise(request, 'get')) {
      interruptRead = false
      return route.abort('connectionreset')
    }
    if (!revise(request, 'save')) return route.continue()
    const { item_id, expected_revision, editorial } = request.postDataJSON()
    const response = await route.fetch({ maxRetries: 0 })
    sent.push([item_id, expected_revision, editorial, response.status()])
    await response.dispose()
    interruptRead = true
    await route.abort('connectionreset')
  })
  await button(page, 'Add comment').click()
  const comment = page.getByLabel('Comment on revision 1')
  await comment.fill(why)
  await button(page, 'Save comment').click()
  await expect(page.getByRole('alert')).toContainText('Could not refresh')
  await expect(comment).toHaveValue(why)
  await expect(button(page, 'Save comment')).toBeDisabled()
  await button(page, 'Check latest revision').click()
  await expect(page.getByRole('alert')).toContainText('Save could not be confirmed')
  await expect(comment).toHaveValue(why)
  await expect(page.getByText('Comments on revision 1 · 1')).toBeVisible()
  await expect(button(page, 'Save comment')).toBeDisabled()
  await comment.press('Tab')
  await expect(button(page, 'Cancel')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()
  await expect(field).toBeEditable()
  assert.deepEqual((await versions(id, [text])).editorial.comments.map(c => c.text), [why])
  assert.deepEqual(sent, [[id, 1, { revision: 1, comment: why }, 200]])
  await page.unroute('**/stump.drafts.revise')

  await button(page, 'Add comment').click()
  await comment.fill('Leave this unsaved note behind.')
  const question = page.waitForEvent('dialog')
  const leave = page.getByRole('link', { name: 'Compose', exact: true }).click()
  const dialog = await question
  assert.equal(dialog.type(), 'confirm')
  await dialog.accept()
  await leave
  await link(elsewhere).click()
  await expect(field).toHaveValue(elsewhere)
  await expect(field).toBeEditable()
  await expect(comment).toHaveCount(0)
  await button(page, 'Add comment').click()
  await expect(comment).toHaveValue('')
  await button(page, 'Cancel').click()
  assert.deepEqual((await versions(second, [elsewhere])).editorial.comments, [])
  const newNote = 'Check the updated route.'
  await action('stump.drafts.revise', { action: 'save', item_id: id, expected_revision: 1, editorial: { revision: 1, comment: newNote } })
  await page.getByRole('link', { name: 'Compose', exact: true }).click()
  await expect(link(text)).toContainText('2 comments')
  await link(text).click()
  await expect(field).toHaveValue(text)
  await expect(page.getByText(newNote, { exact: true })).toBeVisible()
  await expect(page.getByText(why, { exact: true })).toBeVisible()
  await expect(comment).toHaveCount(0)
  assert.deepEqual((await versions(id, [text])).editorial.comments.map(c => c.text), [why, newNote])

  // Playwright normally keeps every page focused. Let Chromium switch focus between real tabs.
  async function nativeFocus(tab) {
    const session = await tab.context().newCDPSession(tab)
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  }
  await nativeFocus(page)
  await button(page, 'Add comment').click()
  await comment.fill('Still writing about the jetty.')
  const other = await page.context().newPage()
  await nativeFocus(other)
  await other.bringToFront()
  await other.goto(page.url())
  assert.equal(await page.evaluate(() => document.hasFocus()), false)
  await button(other, 'Add comment').click()
  const arrived = 'The new route follows the water.'
  await other.getByLabel('Comment on revision 1').fill(arrived)
  await button(other, 'Save comment').click()
  await expect(other.getByText(arrived, { exact: true })).toBeVisible()
  await page.bringToFront()
  await expect(page.getByText(arrived, { exact: true })).toBeVisible()
  await expect(comment).toHaveValue('Still writing about the jetty.')
  await button(page, 'Cancel').click()
  await expect(field).toBeFocused()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Bring a map.')
  await page.keyboard.press('Tab')
  await expect(page.getByText('Revision history · 2')).toBeVisible()
  const latest = await versions(id, [text, text + ' Bring a map.'])
  assert.deepEqual(latest.editorial.comments.map(c => [c.revision, c.text]), [[1, why], [1, newNote], [1, arrived]])
  await other.close()
})
