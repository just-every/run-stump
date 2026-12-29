import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import { stump } from './instance.mjs'

test('the owner reopens a venue import to reconcile and undo the selected format', async t => {
  // Vite dev loads every runtime import. The production build can drop an unused
  // server dependency before the browser sees it, so check the routes without tree shaking.
  await build({
    entryPoints: ['src/routes/app.venues.index.tsx', 'src/routes/app.venues.$venueId.tsx', 'src/routes/app.compose.tsx'],
    platform: 'browser', bundle: true, treeShaking: false, write: false, outdir: 'out',
  })

  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } })
  await page.context().addCookies(app.browserCookies('owner'))
  await page.goto(app.origin + '/app/venues')
  const button = name => page.getByRole('button', { name, exact: true })
  const chooseCsv = async () => {
    await button('Import a venue list').click()
    await page.getByLabel('Format').selectOption('venues-csv')
  }
  const reviewCsv = async (name, csv) => {
    await chooseCsv()
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await button('Review import').click()
  }
  await reviewCsv('bulletins.csv', 'name,url,status,kind,category\nMarket Bulletin,https://market.example/bulletin,ready,newsletter,Central\n')
  await button('Apply import').click()
  await button('Done').click()
  await expect(page.getByRole('link', { name: 'Market Bulletin' })).toBeVisible()
  await page.reload()
  const search = page.getByRole('searchbox', { name: 'Search venues' })
  await search.fill('off route')
  await expect(page.getByText('No venues match.')).toBeVisible()
  await search.fill('Central')
  await expect(page.getByRole('link', { name: 'Market Bulletin' })).toBeVisible()
  await chooseCsv()
  await button('Check against register').click()
  await expect(page.getByRole('status')).toContainText('1 record present')
  await page.getByLabel('Format').selectOption('outreach-md')
  await expect(button('Undo last import')).toHaveCount(0)
  await page.getByLabel('Format').selectOption('venues-csv')
  await button('Undo last import').click()
  await expect(page.getByText('Everything the import added is gone.')).toBeVisible()
  assert.equal((await app.action('owner', 'stump.venues.manage', { action: 'list' })).body.result.total, 0)

  // A returning owner sees the same held venue, including the full quoted CSV field.
  const name = 'Lantern Quay Makers'
  const why = [
    'Repair café visitors ask for a tideproof folding guide, especially during the autumn classes.',
    'Keep this on hold until the organisers confirm the "dry table" dates.',
    'Bring two sample maps for the Wednesday session — no links or pitches.',
  ].join('\n')
  const csv = `name,url,kind,status,seeds,why\n${name},https://lantern-quay.example/club,forum,hold,Paper Gull,"${why.replaceAll('"', '""')}"\n`
  await page.reload()
  await reviewCsv('makers.csv', csv)
  await button('Apply import').click()
  await button('Done').click()
  const venue = page.getByRole('link', { name, exact: true })
  const path = await venue.getAttribute('href')
  assert.match(path, /^\/app\/venues\/[^/?]+$/)
  await reviewCsv('makers.csv', csv)
  await expect(page.getByText(/Everything in this file is already/)).toBeVisible()
  await expect(button('Apply import')).toHaveCount(0)
  await button('Done').click()
  await page.reload()

  const reason = page.getByRole('region', { name: 'Why it fits' }).locator('p')
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(venue).toHaveCount(1)
    await expect(venue).toHaveAttribute('href', path)
    await venue.click()
    await expect(page).toHaveURL(app.origin + path)
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(page.getByText(/Forum · On hold/)).toBeVisible()
    await expect(page.getByRole('region', { name: 'Products' })).toContainText('Paper Gull')
    await expect(page.getByRole('region', { name: 'Routes' })).toContainText('No direct posts: no posting rule is recorded.')
    await expect(reason).toBeVisible()
    assert.equal(await reason.innerText(), why)
    await page.reload()
    await expect(reason).toBeVisible()
    assert.equal(await reason.innerText(), why)
    await button('More actions').click()
    await page.getByRole('menuitem', { name: 'Edit venue' }).click()
    await expect(page.getByLabel('Why it matters')).toHaveValue(why)
    await button('Cancel').click()
    await page.getByRole('link', { name: '← All venues' }).click()
  }
  await venue.click()
  await page.getByRole('link', { name: 'Plan draft turns' }).click()
  await expect(page.getByLabel('Show venue').locator('option:checked')).toHaveText(name)
})
