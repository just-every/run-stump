import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

test('the owner sets an account path and a contributor submits a draft for sign-off from Compose', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const owner = await app.owner()
  const browser = await chromium.launch({ executablePath: process.env.STUMP_CHROMIUM_PATH })
  t.after(() => browser.close())

  async function pageFor(email, viewport) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport })
    const asked = await app.json('signed-out', '/auth/magic-link', { email })
    assert.equal(asked.status, 202)
    const mail = app.sentTo(email).at(-1)
    const match = mail?.content.map(part => part.value).join('\n').match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)
    assert.ok(match, 'a sign-in message arrives')
    const signedIn = await page.request.post(`${app.origin}/auth/confirm`, {
      data: { token: match[1] }, headers: { origin: app.origin }, maxRedirects: 0,
    })
    assert.equal(signedIn.status(), 303)
    return page
  }

  // Before any account is connected, a post is still written and saved as a draft for its network, to post once one is.
  const early = await pageFor(owner.email, { width: 1440, height: 900 })
  await early.goto(`${app.origin}/app/compose`)
  await early.locator('#master-text').fill('Recurring bookings shipped this week.')
  await early.getByRole('button', { name: 'Bluesky · no account yet' }).click()
  await early.getByRole('button', { name: 'Save draft' }).click()
  await expect(early.getByRole('textbox', { name: 'Bluesky text' })).toHaveValue('Recurring bookings shipped this week.')
  await expect(early.getByText('Connect an account to post it.')).toBeVisible()

  // A claim is edited in place and retired from Settings › Brand.
  const claim = await app.action('owner', 'stump.brand.manage', { action: 'claim_create', owner_id: owner.id, text: 'Books in two taps', kind: 'allowed', proof: 'https://brightwell.example/taps', review_on: '2099-01-01' })
  assert.equal(claim.status, 200)
  await early.goto(`${app.origin}/app/settings/brand`)
  await early.getByRole('button', { name: 'Edit claim: Books in two taps' }).click()
  await early.getByLabel('Claim', { exact: true }).fill('Books a visit in two taps')
  await early.getByRole('button', { name: 'Save claim' }).click()
  await early.getByRole('button', { name: 'Retire claim: Books a visit in two taps' }).click()
  await expect(early.locator('.st-claims-retired')).toContainText('Books a visit in two taps')
  await expect(early.getByRole('button', { name: 'Retire claim: Books a visit in two taps' })).toHaveCount(0)
  await early.close()

  // A connected company account, in the same state the network consent flow stores.
  const account = 'signoff-browser-account', now = Date.now()
  await app.db.prepare(`INSERT INTO stump_accounts(id,network,handle,display_name,owner_kind,connected_by,connected_at,state,created_at,updated_at)
    VALUES(?,'x','signoff_studio','Sign-off Studio','company',?,?,'connected',?,?)`).bind(account, owner.id, now, now, now).run()
  const editor = app.email('review-editor'), writer = app.email('review-writer')
  for (const [email, display_name, role] of [[editor, 'Review Editor', 'editor'], [writer, 'Review Writer', 'contributor']]) {
    const invited = await app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name, role, connection: 'employee' })
    assert.equal(invited.status, 200, invited.body?.code)
  }

  const desktop = { width: 1440, height: 900 }, mobile = { width: 390, height: 844 }
  const settings = await pageFor(owner.email, desktop)
  await settings.goto(`${app.origin}/app/settings/accounts`)
  await settings.getByRole('button', { name: /signoff_studio/ }).click()
  const path = settings.getByRole('form', { name: 'Post sign-off' })
  await expect(path.getByText('Posts can be scheduled without sign-off on this account.')).toBeVisible()
  await path.getByRole('button', { name: 'Add step' }).click()
  await path.getByRole('group', { name: 'Step 1' }).getByLabel('Reviewer type').selectOption('role')
  await path.getByRole('group', { name: 'Step 1' }).getByLabel('Role', { exact: true }).selectOption('owner')
  await path.getByRole('button', { name: 'Add step' }).click()
  await path.getByRole('group', { name: 'Step 2' }).getByLabel('Reviewer type').selectOption('role')
  await path.getByRole('group', { name: 'Step 2' }).getByLabel('Role', { exact: true }).selectOption('editor')
  await path.getByRole('group', { name: 'Step 2' }).getByRole('button', { name: 'Move up' }).click()
  await path.getByRole('button', { name: 'Save sign-off path' }).click()
  await expect(path.getByRole('status')).toHaveText('Sign-off path saved.')

  const compose = await pageFor(writer, mobile), reviewer = await pageFor(editor, mobile)
  const text = 'The print workshop meets in the courtyard.'
  await compose.goto(`${app.origin}/app/compose`)
  await compose.getByRole('button', { name: /signoff_studio/ }).click()
  await compose.locator('#master-text').fill(text)
  await compose.getByRole('button', { name: 'Open variants' }).click()
  await compose.getByRole('button', { name: 'Submit for review' }).click()
  await expect(compose.getByText(/Revision 1.*Step 1 of 2.*Review Editor/)).toBeVisible()
  await expect(compose.getByRole('button', { name: 'Schedule all' })).toHaveCount(0)

  await reviewer.goto(`${app.origin}/app/compose`)
  const queued = reviewer.getByRole('link', { name: /print workshop.*In review/ })
  await queued.click()
  await reviewer.getByRole('button', { name: 'Review revision 1' }).click()
  await expect(reviewer.getByRole('textbox', { name: 'X text' })).toHaveValue(text)
  await reviewer.getByRole('button', { name: 'Sign off revision 1' }).click()
  await expect(reviewer.getByText(/Revision 1.*Step 2 of 2/)).toBeVisible()

  await settings.goto(compose.url())
  await settings.getByRole('button', { name: 'Review revision 1' }).click()
  await settings.getByRole('button', { name: 'Sign off revision 1' }).click()
  await expect(settings.getByText('Revision 1 signed off.')).toBeVisible()
  await settings.getByRole('button', { name: 'Schedule all' }).click()
  await expect(settings.getByText('Scheduled.', { exact: true })).toBeVisible()
})
