import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

test('Connections creates, edits and shows totals for branded short links', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const claimed = await app.claimOwner()
  assert.equal(claimed.status, 303)
  const confirmed = await app.request('owner', '/setup', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'confirm=yes' })
  assert.equal(confirmed.status, 303)
  const rules = await app.action('owner', 'stump.links.manage', { action: 'set_rules', own_domains: ['example.com'], mediums: { published: 'social', handoff: 'community' } })
  assert.equal(rules.status, 200)

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    const cookies = [...claimed.headers.getSetCookie(), ...confirmed.headers.getSetCookie()].map(header => {
      const [pair] = header.split(';', 1)
      const separator = pair.indexOf('=')
      return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: app.origin }
    })
    await context.addCookies(cookies)
    const page = await context.newPage()
    await page.goto(`${app.origin}/app/settings/connections`)
    const panel = page.getByRole('region', { name: 'Branded short links' })
    await expect(panel.getByText('No short links yet.')).toBeVisible()

    const tags = '?utm_source=bluesky&utm_medium=social&utm_content=launch'
    const first = `https://example.com/pricing${tags}`
    const second = `https://example.com/plans${tags}`
    await panel.getByLabel('Tagged destination URL', { exact: true }).fill(first)
    await panel.getByRole('button', { name: 'Shorten URL' }).click()
    const link = panel.getByRole('link', { name: `${app.origin}/s/`, exact: false })
    await expect(link).toBeVisible()
    const path = new URL(await link.getAttribute('href')).pathname
    assert.equal((await app.request('visitor', path)).headers.get('location'), first)
    assert.equal((await app.request('visitor', path, { headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' } })).headers.get('location'), first)
    await panel.getByRole('button', { name: 'Refresh totals' }).click()
    await expect(panel.getByText('1 click · 1 preview bot hit')).toBeVisible()

    await panel.getByRole('button', { name: 'Edit destination and view history' }).click()
    await panel.getByLabel('New tagged destination URL').fill(second)
    await panel.getByRole('button', { name: 'Save destination' }).click()
    const history = panel.getByRole('list', { name: 'Destination history' })
    await expect(history.getByRole('listitem').first()).toContainText(second)
    await expect(history.getByRole('listitem').last()).toContainText(first)
    const response = await app.request('visitor', path)
    assert.equal(response.headers.get('location'), second)
  } finally {
    await browser.close()
  }
})
