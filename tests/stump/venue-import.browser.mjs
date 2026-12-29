import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import { stump } from './instance.mjs'
import { parseCsv } from '../../src/stump/lib/imports/csv.ts'

test('the owner reopens a venue import to reconcile and undo the selected format', async t => {
  // Vite dev loads every runtime import. The production build can drop an unused
  // server dependency before the browser sees it, so check the routes without tree shaking.
  await build({
    entryPoints: ['src/routes/app.venues.index.tsx', 'src/routes/app.venues.$venueId.tsx', 'src/routes/app.compose.tsx'],
    platform: 'browser', bundle: true, treeShaking: false, write: false, outdir: 'out',
  })

  const app = await stump({ restartable: true })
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

  await reopenListings(app, page)
})

// A colleague starts from the downloaded directory, without relying on row order.
async function reopenListings(app, page) {
  const act = async (tool, args) => {
    const response = await app.action('owner', tool, args)
    assert.equal(response.status, 200, tool + ' ' + args.action + ' ' + response.body.code)
    return response.body.result
  }
  const weekly = (venue, thread_url) => act('stump.venues.rules', { action: 'set', venue_id: venue.id,
    rules: { self_promotion: { value: 'thread', detail: 'the weekly thread', thread_url, source_url: venue.url + '/rules', read_at: new Date().toISOString().slice(0, 10) } } })
  const product = await act('stump.brand.manage', { action: 'product_create', name: 'Paper Keel' })
  const listing = async (name, hall, text) => {
    const url = 'https://wharf.example/hall/' + hall
    const venue = await act('stump.venues.manage', { action: 'create', kind: 'directory', name, url, status: 'ready',
      products: [{ product_id: product.id }], notes: 'Private seating plan' })
    await weekly(venue, url + '/weekly')
    const draft = await act('stump.drafts.write', { action: 'create', format: 'post', venue_id: venue.id, product_id: product.id, text, hold_for_tone: true })
    assert.deepEqual([draft.state, draft.tone_status], ['held', 'pending'])
    return { venue, draft }
  }
  const { venue, draft } = await listing('Elm Wharf Market', 7, 'A folding map for a long walk.')
  const other = await listing('Elm Wharf Markets', 17, 'A new timetable for the winter ferry.')
  const read = item => act('stump.drafts.revise', { action: 'get', item_id: item.id })
  const untouched = await read(other.draft)
  const why = 'Use hall 7 for the repair workshop.\nVisitors ask for the "folding" map.'
  const override = 'Choose hall 7 because the exhibitors invite map makers.'
  const button = name => page.getByRole('button', { name, exact: true })
  const download = async () => {
    await page.goto(app.origin + '/app/venues')
    await page.getByRole('searchbox', { name: 'Search venues' }).fill('Elm Wharf')
    await expect(page.locator('tbody tr')).toHaveCount(2)
    const ready = page.waitForEvent('download')
    await button('Export shown venues as CSV').click()
    const file = await readFile(await (await ready).path(), 'utf8')
    for (const privateText of ['Private seating plan', 'repair workshop', 'exhibitors', draft.text, other.draft.text]) assert.ok(!file.includes(privateText))
    const { header, rows } = parseCsv(file, 2)
    return rows.map(row => Object.fromEntries(header.map((key, i) => [key, row.cells[i]])))
  }
  const before = await download()
  const row = page.locator('tbody tr').filter({ hasText: venue.url })
  await row.getByRole('link', { name: venue.name, exact: true }).click()
  await button('Override fit').click()
  await page.getByLabel('Override score').fill('96')
  await page.getByLabel('Reason', { exact: true }).fill(override)
  await button('Save override').click()
  await expect(page.getByText(override)).toBeVisible()
  await button('More actions').click()
  await page.getByRole('menuitem', { name: 'Edit venue' }).click()
  await page.getByLabel('Why it matters').fill(why)
  await button('Save venue').click()
  const reason = page.getByRole('region', { name: 'Why it fits' }).locator('p')
  await expect(reason).toBeVisible()
  const picked = (await download()).find(record => record.id === venue.id)
  const initial = before.find(record => record.id === venue.id)
  assert.deepEqual([initial.why_on_file, initial.fit_override_count], ['no', '0'])
  assert.deepEqual([picked.url, picked.why_on_file, picked.fit_override_count, picked.reason, picked.self_promotion_at_export], [venue.url, 'yes', '1', '', 'thread'])
  await page.goto(app.origin + picked.venue_path)
  await button('Self-promotion').click()
  await page.getByRole('group', { name: 'Edit Self-promotion' }).getByLabel('Rule', { exact: true }).selectOption('banned')
  const card = page.locator('.st-venue-items li').filter({ hasText: draft.id })
  const guidance = card.locator('.st-meta').first()
  await expect(guidance).toContainText('bans self-promotion')
  await expect(guidance).not.toContainText('thread')
  const after = await download()
  const chosen = after.find(record => record.id === venue.id)
  assert.deepEqual(chosen, { ...picked, venue_revision: String(Number(picked.venue_revision) + 1), self_promotion_at_export: 'banned' })
  assert.deepEqual(after.find(record => record.id === other.venue.id), before.find(record => record.id === other.venue.id))

  await app.restart()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(app.origin + chosen.venue_path)
  await expect(reason).toBeVisible()
  assert.equal(await reason.innerText(), why)
  await expect(page.getByText(override)).toBeVisible()
  await expect(guidance).toContainText('bans self-promotion')
  await expect(guidance).toContainText('Awaiting tone review')
  await card.getByText('Recent rule changes').click()
  await expect(card.locator('details')).toContainText('weekly -> banned')
  await card.getByRole('link').click()
  await expect(page.locator('textarea#variant-' + draft.id)).toHaveValue(draft.text)
  await expect(button('Target this thread')).toHaveCount(0)
  const held = await read(draft)
  assert.deepEqual(held.tone_reviews, draft.tone_reviews)
  assert.equal(held.hold.detail, held.flags.find(flag => flag.code === 'venue_rule' && flag.blocking).reason)
  const thread = venue.url + '/weekly'
  await weekly(venue, thread)
  await page.reload()
  await button('Target this thread').click()
  const savedTarget = page.getByText(/Saved target/).getByRole('link')
  await expect(savedTarget).toHaveAttribute('href', thread)
  await page.reload()
  await expect(savedTarget).toHaveAttribute('href', thread)
  await expect(page.getByRole('region', { name: 'Tone review' })).toContainText('New review needed')
  const reopened = await read(draft)
  assert.deepEqual([reopened.id, reopened.text, reopened.state, reopened.revision, reopened.approved_by, reopened.scheduled_at, reopened.handoff],
    [draft.id, draft.text, 'draft', 2, null, null, undefined])
  assert.deepEqual(reopened.tone_reviews, draft.tone_reviews)
  assert.deepEqual(reopened.history.slice(0, held.history.length), held.history)
  assert.deepEqual(await read(other.draft), untouched)
}
