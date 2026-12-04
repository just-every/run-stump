import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

const relay = 'https://relay.example.test/api/managed-mail/send'
const team = 'stump.team.manage'
const args = (email, label) => ({ action: 'invite', email, display_name: label, role: 'viewer', connection: 'contractor' })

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
        await invite.click()
        const form = page.getByRole('form', { name: 'Invite someone' })
        await form.getByLabel('Name', { exact: true }).fill(label)
        await form.getByLabel('Email', { exact: true }).fill(email)
        await form.getByLabel('Role', { exact: true }).selectOption('viewer')
        await form.getByLabel('Connection to the company').selectOption('contractor')
        const [response] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === `/app/api/actions/${team}` && response.request().postDataJSON()?.action === 'invite'),
          form.getByRole('button', { name: 'Send invitation' }).click(),
        ])
        assert.equal(response.status(), 200)
        const { result, invitationDelivery } = await response.json()
        assert.equal(response.headers()['cache-control'], 'no-store')
        assert.equal(response.headers()['referrer-policy'], 'no-referrer')
        assert.equal(result.status, 'invited')
        const attempts = records.filter(record => record.to === email)
        assert.equal(attempts.length, 1)
        const mailedToken = attempts[0].text?.match(/\/auth\/confirm\?token=([A-Za-z0-9_-]+)/)?.[1]
        assert.ok(mailedToken, 'relay submission carried an invitation token')
        if (outcome !== 'refused') {
          assert.equal(invitationDelivery?.state, 'submitted')
          assert.ok(!invitationDelivery?.handoff, 'accepted or ambiguous submissions expose no handoff')
          await expect(page.getByText(`Invitation created for ${email}. Email delivery is unconfirmed.`, { exact: true })).toBeVisible()
          await expect(panel).toHaveCount(0)
        } else {
          assert.equal(invitationDelivery?.state, 'refused')
          const { url, expiresAt } = invitationDelivery.handoff
          assert.ok(expiresAt > Date.now(), 'native expiry is in the future')
          const parsed = new URL(url)
          assert.ok(parsed.origin === app.origin && parsed.pathname === '/auth/confirm' && parsed.searchParams.get('token') === mailedToken,
            'handoff is the original single-use grant')
          assert.ok(!JSON.stringify(result).includes(mailedToken), 'shared tool result contains no invitation credential')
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
          assert.ok(!JSON.stringify(listed.body).includes(mailedToken), 'the link is not available from Team list')
          const repeated = await app.action('owner', team, args(email, label))
          assert.equal(repeated.body.invitationDelivery?.state, 'existing')
          assert.ok(!JSON.stringify(repeated.body).includes(mailedToken), 'repeat returns no credential')
          assert.equal(records.filter(record => record.to === email).length, 1, 'repeat makes no second relay submission')
          await panel.getByRole('button', { name: 'Dismiss' }).click()
          await expect(panel).toHaveCount(0)
          await page.reload()
          await expect(invite).toBeVisible()
          await expect(panel).toHaveCount(0)
        }

        assert.equal((await app.json(invitee, '/app/api/me')).status, 401)
        if (outcome === 'refused') {
          const confirmation = await app.request(invitee, '/auth/confirm?token=' + mailedToken)
          assert.equal(confirmation.status, 200)
          await confirmation.text()
          assert.equal((await app.json(invitee, '/app/api/me')).status, 401, 'opening the link grants no session')
        }
        assert.equal((await app.json(invitee, '/auth/confirm', { token: mailedToken })).status, 303)
        const { person } = (await app.json(invitee, '/app/api/me')).body
        assert.equal(person.id, result.id)
        assert.equal(person.email, email)
        assert.equal(person.role, 'viewer')
        assert.equal(person.connection, 'contractor')
        assert.equal((await app.json('replay', '/auth/confirm', { token: mailedToken })).status, 400)
        assert.equal((await app.json('replay', '/app/api/me')).status, 401)
      }
      assert.equal(records.length, 3)
    } finally {
      await browser?.close()
      await app.stop()
    }
  })
}
