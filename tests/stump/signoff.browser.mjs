import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { checkChannelHistory } from './draft-returns.mjs'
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
  const otherDraft = new URL(early.url()).searchParams.get('item')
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
  await returnedInvitation(app, settings, reviewer, otherDraft)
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
  await checkChannelHistory(t, browser)
})

// A standalone invitation stays a draft through two returns and a third submission.
async function returnedInvitation(app, author, reviewer, otherDraft) {
  const words = [
    'Leaf Studio open day. No clueless beginners.',
    'Leaf Studio open day. Keep silly questions to yourself.',
    'Leaf Studio open day. Beginners and questions welcome.',
  ]
  const reasons = ['“Clueless beginners” insults new visitors.', 'Calling questions “silly” is dismissive.']
  const note = '“Silly questions” also sounds sarcastic in a heading.'
  const draft = await app.action('owner', 'stump.drafts.write', { action: 'create', format: 'post', network: 'x', text: words[0] })
  const item_id = draft.body.result.id
  const revise = async args => {
    const response = await app.action('owner', 'stump.drafts.revise', { item_id, ...args })
    assert.equal(response.status, 200, response.body.code)
    return response.body.result
  }
  async function press(page, name, action) {
    const done = page.waitForResponse(r => r.url().endsWith('/stump.drafts.revise') && r.request().postDataJSON().action === action)
    await page.getByRole('button', { name, exact: true }).click()
    return (await (await done).json()).result
  }
  const url = `${app.origin}/app/compose?item=${item_id}`
  for (const [index, text] of words.entries()) {
    await author.goto(url)
    await author.getByLabel('Post from').selectOption({ index: 1 })
    const submitted = await press(author, 'Submit for review', 'submit')
    if (index === reasons.length) break
    await reviewer.goto(url)
    await expect(reviewer.locator('textarea[id^="variant-"]')).toHaveValue(text)
    if (index === 1) await revise({ action: 'save', editorial: { revision: submitted.revision, comment: note } })
    await reviewer.getByRole('button', { name: 'Request changes' }).click()
    await reviewer.getByLabel('Changes requested').fill(reasons[index])
    const returned = await press(reviewer, 'Return to author', 'request_changes')
    await revise({ action: 'save', expected_revision: returned.revision, text: words[index + 1] })
  }
  await reviewer.goto(`${app.origin}/app/compose`)
  await reviewer.getByRole('link', { name: /Leaf Studio/ }).click()
  await expect(reviewer.locator('textarea[id^="variant-"]')).toHaveValue(words[2])
  const history = reviewer.locator('details').filter({ hasText: reasons[0] })
  await history.locator('summary').click()
  for (const [i, reason] of reasons.entries()) await expect(history.getByRole('listitem').nth(i)).toContainText(reason)
  await history.getByRole('button').first().click()
  await reviewer.getByLabel('Later revision').selectOption('2')
  const comparison = reviewer.locator('.st-revision-texts')
  for (const [i, reason] of reasons.entries()) {
    await expect(comparison.locator(':scope > [role=group]').nth(i)).toHaveText(words[i])
    await expect(comparison.getByText(reason)).toBeVisible()
  }
  await expect(comparison.getByText(note)).toBeVisible()
  const reopened = await revise({ action: 'get' })
  assert.equal(reopened.state, 'draft')
  assert.equal(reopened.revision, words.length)
  assert.equal((await revise({ action: 'review' })).state, 'pending')
  const pair = await revise({ action: 'diff', from: 1, to: 2 })
  assert.equal(reopened.draft_summary.change_requests, reasons.length)
  assert.equal(reopened.draft_summary.comments, reopened.editorial.comments.length)
  assert.deepEqual(reopened.editorial.change_requests.map(r => [r.revision, r.reason]), [[1, reasons[0]], [2, reasons[1]]])
  assert.deepEqual(reopened.editorial.current.change_requests, [])
  assert.deepEqual([pair.before, pair.after].map(side => side.change_requests[0].reason), reasons)
  assert.deepEqual(pair.before.comments, [])
  assert.deepEqual(pair.after.comments.map(c => c.text), [note])
  assert.deepEqual((await revise({ action: 'get', item_id: otherDraft })).editorial.change_requests, [])
}
