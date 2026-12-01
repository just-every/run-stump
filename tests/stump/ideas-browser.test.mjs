import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const notes = 'Start with a question about the customer’s first week.'
const reference = 'https://docs.example.test/first-week'
let app, browser, source, product
const ok = async response => {
  const { status, body } = await response
  assert.equal(status, 200, JSON.stringify(body))
  return body.result
}
before(async () => {
  app = await stump({ edge: watchEdge({}).edge })
  await app.owner()
  product = await ok(app.action('owner', 'stump.brand.manage', { action: 'product_create', name: 'First week' }))
  const watch = await ok(app.action('owner', 'stump.watches.manage', { action: 'create', name: 'Orbit CRM browser journey', terms: { all: ['orbit', 'crm'] }, sources: [{ kind: 'hn' }] }))
  source = (await ok(app.action('owner', 'stump.findings.work', { action: 'list', watch_id: watch.id }))).items.find(item => item.author === 'devfounder')
  assert.ok(source)
  browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM || undefined, args: ['--ignore-certificate-errors'] })
})
after(async () => { await browser?.close(); await app?.stop() })

for (const width of [1440, 390]) test(`Listening → Ideas → Compose at ${width}px`, { timeout: 45_000 }, async () => {
  const email = app.email(`ideas-${width}`), name = `Synthetic Ideas ${width}`
  const member = await ok(app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: name, role: 'editor', connection: 'employee' }))
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 900 } })
  try {
    const invite = app.sentTo(email).at(-1)?.content?.map(part => part.value).join('\n') ?? ''
    const token = invite.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
    assert.ok(token)
    const auth = await context.request.post(`${app.origin}/auth/confirm`, { data: { token }, headers: { origin: app.origin }, maxRedirects: 0 })
    assert.equal(auth.status(), 303)
    const page = await context.newPage()
    const findingParams = new URLSearchParams({ watch: source.watch_id, finding: source.id })
    await page.goto(`${app.origin}/app/listening?${findingParams}`)
    await page.getByRole('button', { name: 'Save as idea' }).click()
    await expect(page).toHaveURL(/\/app\/ideas\?idea=/)
    const editor = page.getByRole('region', { name: 'Edit idea' })
    await expect(editor.getByRole('link', { name: 'Listening finding' })).toHaveAttribute('href', `/app/listening?${findingParams}`)
    await expect(editor.getByRole('link', { name: 'Source' })).toHaveAttribute('href', source.url)
    const title = `Onboarding finding ${width}`
    const tag = `first-week-${width}`, campaign = `Launch ${width}`
    await editor.getByLabel('Title').fill(title)
    await editor.getByLabel('Notes').fill(notes)
    await editor.getByLabel('Links (one per line)').fill(reference)
    await editor.getByLabel('Tags (comma separated)').fill(tag)
    await editor.getByLabel('Product').selectOption(product.id)
    await editor.getByLabel('Campaign').fill(campaign)
    await expect(editor.getByRole('button', { name: 'Create draft' })).toBeDisabled()
    await editor.getByRole('button', { name: 'Save idea' }).click()
    await expect(editor.getByRole('status')).toHaveText('Idea saved.')
    await expect(editor.getByRole('button', { name: 'Create draft' })).toBeEnabled()
    await editor.getByLabel('Image', { exact: true }).setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: image })
    await editor.getByRole('button', { name: 'Attach image' }).click()
    await expect(editor.getByRole('list', { name: 'Images' })).toContainText('screen.png')
    await editor.getByRole('button', { name: 'Close' }).click()

    await page.getByRole('button', { name: 'New idea' }).click()
    const scratch = page.getByRole('region', { name: 'New idea' })
    await scratch.getByLabel('Title').fill(`Scratch idea ${width}`)
    await scratch.getByRole('button', { name: 'Save idea' }).click()
    await expect(page.getByRole('region', { name: 'Edit idea' }).getByLabel('Title')).toHaveValue(`Scratch idea ${width}`)
    await page.getByRole('region', { name: 'Edit idea' }).getByRole('button', { name: 'Close' }).click()
    const scratchCard = page.getByRole('article', { name: `Scratch idea ${width}` })
    await scratchCard.getByLabel('Move idea').selectOption('dropped')
    await scratchCard.getByLabel('Drop reason').fill('The campaign ended.')
    await scratchCard.getByRole('button', { name: 'Drop idea' }).click()
    await expect(scratchCard).toHaveCount(0)
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await page.getByLabel('State', { exact: true }).selectOption('dropped')
    await expect(scratchCard).toContainText('The campaign ended.')
    await page.getByRole('button', { name: 'Board', exact: true }).click()

    const filters = page.locator('.st-ideas-filters')
    await filters.getByLabel('Tag').selectOption(tag)
    await filters.getByLabel('Product').selectOption(product.id)
    await filters.getByLabel('Campaign').selectOption(campaign)
    await filters.getByLabel('Owner').selectOption(member.id)
    const card = page.getByRole('article', { name: title })
    await expect(page.getByRole('article')).toHaveCount(1)
    await card.getByLabel('Move idea').selectOption('shaping')
    await expect(page.getByRole('region', { name: 'Shaping' }).getByRole('article', { name: title })).toBeVisible()
    await card.getByLabel('Move idea').selectOption('ready')
    await expect(page.getByRole('region', { name: 'Ready to draft' }).getByRole('article', { name: title })).toBeVisible()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))

    await card.getByRole('button', { name: 'Create draft' }).click()
    await expect(page).toHaveURL(/\/app\/compose\?item=/)
    const draft = page.url()
    await expect(page.getByLabel('Post text')).toHaveValue(notes)
    await expect(page.getByRole('link', { name: source.url })).toHaveAttribute('href', source.url)
    await expect(page.getByRole('link', { name: reference })).toHaveAttribute('href', reference)
    await page.getByLabel('Alt text for screen.png').fill('The onboarding screen')
    await page.getByRole('button', { name: 'Save alt text' }).click()
    await expect(page.getByRole('list', { name: 'Images' })).toContainText('screen.png · The onboarding screen')
    await page.goto(`${app.origin}/app/ideas`)
    const linked = page.getByRole('region', { name: 'Drafted' }).getByRole('article', { name: title })
    await linked.getByRole('link', { name: 'Open draft' }).click()
    await expect(page).toHaveURL(draft)
  } finally {
    await context.close()
  }
})
