import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

test('the owner reopens a venue import to reconcile and undo the selected format', async t => {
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
  await chooseCsv()
  await page.locator('input[type=file]').setInputFiles({
    name: 'bulletins.csv', mimeType: 'text/csv',
    buffer: Buffer.from('name,url,status,kind,category\nMarket Bulletin,https://market.example/bulletin,ready,newsletter,Central\n'),
  })
  await button('Review import').click()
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
})
