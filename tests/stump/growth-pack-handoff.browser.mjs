import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const venueUrl = 'https://www.reddit.com/r/synthetic_growth_pack/'
const thread = `${venueUrl}comments/example/weekly_thread/`
const source = `${venueUrl}wiki/rules/`
const proof = 'https://docs.synthetic-growth.example/changelog/3-2'
const claim = 'Recurring bookings in 3.2'
const postingReason = 'Only approved community members may post in this thread.'
const ok = async response => {
  const { status, body } = await response
  assert.equal(status, 200, JSON.stringify(body))
  return body.result
}

test('the named member returns from sign-in and copies only the current checked hand-off at desktop and phone widths', { timeout: 90_000 }, async t => {
  const app = await stump()
  let browser
  t.after(async () => { try { await browser?.close() } finally { await app.stop() } })
  const owner = await app.owner()
  const action = (tool, args, who = 'owner') => ok(app.action(who, tool, args))
  const email = app.email('growth-pack'), name = 'Synthetic Community Member'
  const member = await action('stump.team.manage', { action: 'invite', email, display_name: name, role: 'poster', connection: 'employee' })
  assert.equal(await app.signIn('member', email), 303)
  const product = await action('stump.brand.manage', { action: 'product_create', name: 'Synthetic Growth Studio' })
  await action('stump.brand.manage', {
    action: 'claim_create', product_id: product.id, owner_id: owner.id, text: claim,
    kind: 'allowed', proof: { url: proof }, review_on: '2099-01-01',
  })
  const venue = await action('stump.venues.manage', { action: 'create', status: 'ready', kind: 'subreddit', name: 'Synthetic Growth Community', url: venueUrl, platform: 'reddit' })
  const sourced = value => ({ value, source_url: source, read_at: new Date().toISOString().slice(0, 10) })
  await action('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: {
    posting: { ...sourced('members_only'), detail: postingReason },
    self_promotion: { ...sourced('thread'), thread_url: thread },
  } })
  await action('stump.venues.members', { action: 'add', venue_id: venue.id, person_id: member.id, handle: 'synthetic_growth', joined_on: '2024-01-15' })
  await action('stump.venues.fit', { action: 'set_limit', venue_id: venue.id, limit: { posts: 2, per: 'week' } })
  const due = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const prepare = fields => action('stump.handoffs.prepare', { action: 'prepare', venue_id: venue.id, person_id: member.id,
    product_id: product.id, thread_url: thread, due_at: due, lapse: 'expire', ...fields })
  const handoff = await prepare({ text: `I work at Synthetic Growth Studio.\n\n${claim}.` })
  assert.equal(handoff.state, 'open')
  assert.ok(handoff.next_open_at)
  assert.ok(handoff.checked_revision > 0, JSON.stringify(handoff.flags))
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+l9yQAAAAASUVORK5CYII='
  for (const [name, alt] of [['booking.png', 'Recurring booking form'], ['calendar.png', 'Weekly calendar view']]) {
    await action('stump.items.media', { action: 'attach', item_id: handoff.item_id, file: { name, type: 'image/png', base64: pixel }, alt })
  }
  // Those attachments are later saves. Even with their IDs and the latest
  // revision, the original text-only hand-off cannot supply either file.
  const saved = await action('stump.drafts.revise', { action: 'get', item_id: handoff.item_id })
  assert.deepEqual([saved.revision, saved.media.length], [3, 2])
  for (const file of saved.media) {
    const path = `/app/api/handoffs/${handoff.id}/assets/${file.id}?brief=${handoff.revision}&item=${saved.revision}`
    assert.equal((await app.request('member', path)).status, 409)
  }
  const stale = await action('stump.handoffs.manage', { action: 'get', handoff_id: handoff.id }, 'member')
  assert.deepEqual([stale.item_revision, stale.checked_revision, stale.step.may_post, stale.media], [null, null, false, []])
  assert.ok(stale.withdrawal)
  const closed = await action('stump.handoffs.manage', { action: 'skip', handoff_id: handoff.id, expected_revision: stale.revision,
    reason: 'I did not post. Prepare the draft with its pictures.' }, 'member')
  assert.equal(closed.state, 'skipped')
  const pack = await prepare({ item_id: saved.id, expected_revision: saved.revision })
  assert.deepEqual([pack.item_id, pack.item_revision, pack.checked_revision], [handoff.item_id, 3, 3])
  assert.ok(pack.next_open_at)
  const path = `/app/handoffs/${pack.id}`
  browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM || undefined, args: ['--ignore-certificate-errors'] })

  for (const width of [1440, 390]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] })
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort())
      const page = await context.newPage()
      await page.goto(app.origin + path)
      assert.equal(new URL(page.url()).pathname, '/signin')
      assert.equal(new URL(page.url()).searchParams.get('returnTo'), path)
      await page.getByLabel('Email', { exact: true }).fill(email)
      await page.getByRole('button', { name: /Email (me )?a sign-in link/ }).click()
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
      const mail = app.sentTo(email).at(-1)?.content.map(part => part.value).join('\n') ?? ''
      const confirm = mail.match(/\/auth\/confirm\?token=[A-Za-z0-9_-]+/)?.[0]
      assert.ok(confirm)
      await page.goto(app.origin + confirm)
      await page.getByRole('button', { name: /Confirm/ }).click()
      await expect(page).toHaveURL(app.origin + path)

      const step = page.getByRole('region', { name: 'Posting step', exact: true })
      await expect(step).toContainText('Reply in the assigned thread')
      await expect(step).toContainText(postingReason)
      await expect(step.getByRole('link', { name: 'Read the rule ↗' })).toHaveAttribute('href', source)
      await expect(step).toContainText(thread)
      await expect(step).toContainText(`${name} · synthetic_growth`)
      await expect(step.locator('dt').filter({ hasText: 'Window' }).locator('..').locator('time').first()).toHaveAttribute('datetime', pack.next_open_at)
      await expect(step.locator('time').last()).toHaveAttribute('datetime', due)
      const open = page.getByRole('link', { name: 'Open thread ↗' })
      await expect(open).toHaveAttribute('href', thread)
      if (width === 390) await page.getByRole('button', { name: 'Facts', exact: true }).click()
      await expect(page.getByRole('link', { name: 'changelog' })).toHaveAttribute('href', proof)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))

      const asset = page.getByRole('link', { name: 'booking.png' })
      await expect(asset).toBeVisible()
      assert.deepEqual(await page.locator('a[download]').allTextContents(), ['booking.png', 'calendar.png'])
      await expect(page.getByText('Alt text · Recurring booking form')).toBeVisible()
      const assetPath = await asset.getAttribute('href')
      assert.equal((await app.request('visitor', assetPath)).status, 401)
      assert.equal((await app.request('owner', assetPath)).status, 404)
      const attachment = await page.request.get(app.origin + assetPath)
      assert.equal(attachment.status(), 200)
      assert.match(attachment.headers()['content-disposition'], /attachment/)
      assert.equal((await attachment.body()).toString('base64'), pixel)

      const draft = page.getByRole('textbox', { name: 'Draft', exact: true })
      const select = page.getByRole('button', { name: 'Select checked text' })
      const copy = page.getByRole('button', { name: 'Copy checked text' })
      const initial = await draft.inputValue()
      await select.click()
      await expect.poll(() => draft.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(initial)
      await copy.click()
      await expect(page.getByText('Checked text copied.', { exact: true })).toBeVisible()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), initial)

      await draft.fill(`${initial}\n\nGuaranteed to save 99 hours every week.`)
      await expect(copy).toBeDisabled()
      await expect(select).toBeDisabled()
      await draft.blur()
      await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible()
      await expect(page.getByText(/Checked text unavailable/)).toBeVisible()
      await expect(asset).toHaveCount(0)
      assert.equal((await page.request.get(app.origin + assetPath)).status(), 409)
      await expect(copy).toBeDisabled()
      await expect(open).toHaveCount(0)

      const revised = `Hello, community!\n\n${initial}`
      await draft.fill(revised)
      await expect(copy).toBeDisabled()
      await draft.blur()
      await expect(copy).toBeEnabled()
      await copy.click()
      await expect(page.getByText('Checked text copied.', { exact: true })).toBeVisible()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), revised)
      await expect(open).toHaveAttribute('href', thread)

      if (width === 390) {
        await action('stump.venues.rules', { action: 'set', venue_id: venue.id, rules: { self_promotion: sourced('banned') } })
        await copy.click()
        await expect(page.getByText('The hand-off changed. Review the latest draft.')).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Posting step on hold' })).toBeVisible()
        await expect(open).toHaveCount(0)
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), revised)
      }
    } finally {
      await context.close()
    }
  }
})
