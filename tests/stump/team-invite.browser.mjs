import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const relay = 'https://relay.example.test/api/managed-mail/send'
const team = 'stump.team.manage'
const args = (email, label) => ({ action: 'invite', email, display_name: label, role: 'viewer', connection: 'contractor' })

async function submitInvite(page, email, label) {
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  const form = page.getByRole('form', { name: 'Invite someone' })
  await form.getByLabel('Name', { exact: true }).fill(label)
  await form.getByLabel('Email', { exact: true }).fill(email)
  await form.getByLabel('Role', { exact: true }).selectOption('viewer')
  await form.getByLabel('Connection to the company').selectOption('contractor')
  const [response] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === `/app/api/actions/${team}` && response.request().postDataJSON()?.action === 'invite'),
    form.getByRole('button', { name: 'Send invitation' }).click(),
  ])
  return response
}

for (const width of [1440, 390]) {
  test(`Team invitation mail outcomes in the built Worker at ${width}px`, async () => {
    const addresses = Object.fromEntries(['accepted', 'uncertain', 'refused'].map(outcome => [outcome, `stump-${outcome}@example.test`]))
    const records = []
    const app = await stump({
      signedOwner: true,
      bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay },
      async edge(request) {
        assert.ok(request.url === relay && request.method === 'POST', 'only the synthetic managed relay is addressed')
        const message = await request.json()
        records.push(message)
        if (message.to === addresses.uncertain) return new Response(null, { status: 503 })
        if (message.to === addresses.refused) return new Response(null, { status: 422 })
        return Response.json({ accepted: true, queued: true, messageId: '<stump-invite@recorder.invalid>' }, { status: 202 })
      },
    })
    let browser
    try {
      // Anybody can open the claim page before the owner does. It waits for the owner's claim and names nobody.
      const claim = await app.request('stranger', '/auth/owner-claim')
      assert.equal(claim.status, 200)
      const waiting = await claim.text()
      assert.match(waiting, /<button disabled>Claim your workspace/); assert.doesNotMatch(waiting, /synthetic-stump-owner@/)
      await app.owner()
      browser = await chromium.launch()
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
      await context.route('**/*', route => new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort())
      await context.addCookies(app.browserCookies('owner'))
      const page = await context.newPage()
      assert.equal((await page.goto(app.origin + '/app/settings/team')).status(), 200)
      const panel = page.getByRole('region', { name: 'Invitation handoff' })
      const invite = page.getByRole('button', { name: 'Invite', exact: true })

      for (const [outcome, email] of Object.entries(addresses)) {
        const label = `Meadowline ${outcome}`
        const invitee = `invitee-${outcome}`
        const response = await submitInvite(page, email, label)
        assert.equal(response.status(), 200)
        const { result, invitationDelivery } = await response.json()
        assert.equal(response.headers()['cache-control'], 'no-store')
        assert.equal(response.headers()['referrer-policy'], 'no-referrer')
        assert.equal(result.status, 'invited')
        const attempts = records.filter(record => record.to === email)
        assert.equal(attempts.length, 1)
        const mailedToken = attempts[0].text?.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
        assert.ok(mailedToken, 'relay submission carried an invitation token')
        let grant = mailedToken
        if (outcome !== 'refused') {
          assert.equal(invitationDelivery?.state, 'submitted')
          assert.ok(!invitationDelivery?.handoff, 'accepted or ambiguous submissions expose no handoff')
          await expect(page.getByText(`Stump handed the invitation for ${email} to your mail service. If it does not arrive, look in the spam folder. To send another, cancel this one and invite them again.`, { exact: true })).toBeVisible()
          await expect(panel).toHaveCount(0)
        } else {
          assert.equal(invitationDelivery?.state, 'refused')
          const { url, expiresAt } = invitationDelivery.handoff
          assert.ok(expiresAt > Date.now(), 'native expiry is in the future')
          const parsed = new URL(url)
          grant = parsed.searchParams.get('token')
          assert.ok(parsed.origin === app.origin && parsed.pathname === '/auth/confirm' && grant && grant !== mailedToken,
            'the owner is handed a link of their own, which takes the place of the one in the refused mail')
          assert.equal((await app.json('replay', '/auth/confirm', { token: mailedToken })).status, 400, 'the replaced link opens nothing')
          assert.ok([mailedToken, grant].every(token => !JSON.stringify(result).includes(token)), 'shared tool result contains no invitation credential')
          await expect(panel.getByText(`Email could not be sent to ${email}.`)).toBeVisible()
          await expect(panel.getByText(/Share this one-time link privately/)).toBeVisible()
          const field = panel.getByLabel('One-time invitation link')
          const box = await field.boundingBox()
          assert.ok(box && box.x >= 0 && box.x + box.width <= width, 'handoff fits the viewport')
          assert.ok(await field.inputValue() === url, 'handoff field contains the exact native link')
          await panel.getByRole('button', { name: 'Copy invitation link' }).click()
          await expect(panel.getByText('Invitation link copied.')).toBeVisible()
          assert.ok(await page.evaluate(() => navigator.clipboard.readText()) === url, 'copy returns the exact native link')

          const listed = await app.action('owner', team, { action: 'list' })
          assert.ok([mailedToken, grant].every(token => !JSON.stringify(listed.body).includes(token)), 'the link is not available from Team list')
          await panel.getByRole('button', { name: 'Dismiss' }).click()
          await expect(panel).toHaveCount(0)
          const repeated = await submitInvite(page, email, label)
          assert.equal(repeated.status(), 200)
          const readback = await repeated.json()
          assert.equal(readback.invitationDelivery?.state, 'existing')
          assert.ok([mailedToken, grant].every(token => !JSON.stringify(readback).includes(token)), 'repeat returns no credential')
          assert.equal(records.filter(record => record.to === email).length, 1, 'repeat makes no second relay submission')
          await expect(page.getByText(`No new invitation email was sent to ${email}.`, { exact: true })).toBeVisible()
          await page.reload()
          await expect(invite).toBeVisible()
          await expect(panel).toHaveCount(0)
        }

        assert.equal((await app.json(invitee, '/app/api/me')).status, 401)
        if (outcome === 'refused') {
          const confirmation = await app.request(invitee, '/auth/confirm?token=' + grant)
          assert.equal(confirmation.status, 200)
          await confirmation.text()
          assert.equal((await app.json(invitee, '/app/api/me')).status, 401, 'opening the link grants no session')
          assert.equal((await app.json('replay', '/auth/confirm', { token: mailedToken })).status, 400, 'the link in the refused mail no longer works')
        }
        assert.equal((await app.json(invitee, '/auth/confirm', { token: grant })).status, 303)
        const { person } = (await app.json(invitee, '/app/api/me')).body
        assert.equal(person.id, result.id)
        assert.equal(person.email, email)
        assert.equal(person.role, 'viewer')
        assert.equal(person.connection, 'contractor')
        assert.equal((await app.json('replay', '/auth/confirm', { token: grant })).status, 400)
        assert.equal((await app.json('replay', '/app/api/me')).status, 401)
      }
      assert.equal(records.length, 3)
    } finally {
      await browser?.close()
      await app.stop()
    }
  })

  if (width === 1440) test('Team tells an admin about refused mail on the first attempt and repeat', async () => {
    const admin = 'stump-admin@example.test', invitee = 'stump-admin-invitee@example.test'
    const records = []
    const app = await stump({
      signedOwner: true,
      bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay },
      async edge(request) {
        assert.ok(request.url === relay && request.method === 'POST', 'only the synthetic managed relay is addressed')
        const message = await request.json()
        records.push(message)
        if (message.to === invitee) return new Response(null, { status: 422 })
        return Response.json({ accepted: true, queued: true, messageId: '<stump-admin@recorder.invalid>' }, { status: 202 })
      },
    })
    const recipientAttempts = () => records.filter(record => record.to === invitee)
    let browser
    try {
      await app.owner()
      const provisioned = await app.action('owner', team, { ...args(admin, 'Meadowline Admin'), role: 'admin' })
      assert.equal(provisioned.status, 200)
      const adminToken = records.find(record => record.to === admin)?.text?.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
      assert.ok(adminToken, 'admin received a native invitation from the owner')
      assert.equal((await app.json('admin', '/auth/confirm', { token: adminToken })).status, 303)
      assert.equal((await app.json('admin', '/app/api/me')).body.person.role, 'admin')

      browser = await chromium.launch()
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 900 } })
      await context.route('**/*', route => new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort())
      await context.addCookies(app.browserCookies('admin'))
      const page = await context.newPage()
      assert.equal((await page.goto(app.origin + '/app/settings/team')).status(), 200)

      const first = await submitInvite(page, invitee, 'Meadowline Viewer')
      const firstBody = await first.text()
      const form = page.getByRole('form', { name: 'Invite someone' })
      const message = form.getByRole('status')
      await expect(message).not.toHaveText('')
      const firstText = await message.textContent()
      assert.equal(recipientAttempts().length, 1)
      const refusedToken = recipientAttempts()[0].text?.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
      assert.ok(refusedToken && !firstBody.includes(refusedToken), 'first response contains no invitation credential')
      await expect(page.getByRole('region', { name: 'Invitation handoff' })).toHaveCount(0)

      // A fresh page must report the stored outcome without relying on the first response.
      await page.reload()
      const repeat = await submitInvite(page, invitee, 'Meadowline Viewer')
      const repeatBody = await repeat.text()
      const repeatMessage = 'The previous invitation email could not be sent. No automatic resend was attempted.'
      const repeatNotice = page.getByText(/previous invitation email|can sign in with their existing account/)
      await expect(repeatNotice).toBeVisible()
      const repeatText = await repeatNotice.textContent()
      assert.ok(!repeatBody.includes(refusedToken), 'repeat contains no invitation credential')
      await expect(page.getByRole('region', { name: 'Invitation handoff' })).toHaveCount(0)
      assert.equal(recipientAttempts().length, 1, 'repeat makes no additional relay attempt')
      const ordinary = await app.json('invitee', '/auth/magic-link', { email: invitee })
      assert.equal(ordinary.status, 202)
      assert.equal(recipientAttempts().length, 1, 'ordinary sign-in sends no mail to a refused invitee')
      assert.equal((await app.json('invitee', '/auth/confirm', { token: refusedToken })).status, 400, 'Base revoked the refused grant')
      assert.equal((await app.json('invitee', '/app/api/me')).status, 401)

      assert.deepEqual(
        [first.status(), firstText, repeat.status(), repeatText],
        [503, 'Invitation email could not be sent.', 409, repeatMessage],
      )
      assert.deepEqual(JSON.parse(firstBody), { code: 'mail_unavailable' })
      assert.deepEqual(JSON.parse(repeatBody), { code: 'previous_invitation_refused' })
      const listed = await app.action('admin', team, { action: 'list' })
      assert.equal(listed.status, 200)
      assert.ok(listed.body.result.items.every(person => person.email !== invitee), 'Team lists no newly pending member after refusal and repeat')
    } finally {
      await browser?.close()
      await app.stop()
    }
  })
}
