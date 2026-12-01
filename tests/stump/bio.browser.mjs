import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { stump } from './instance.mjs'

test('a Connections editor orders links and publishes a bio page with featured posts', async t => {
  const app = await stump()
  t.after(() => app.stop())
  const claimed = await app.claimOwner()
  assert.equal(claimed.status, 303)
  const confirmed = await app.request('owner', '/setup', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'confirm=yes' })
  assert.equal(confirmed.status, 303)
  await app.db.prepare(`INSERT INTO stump_accounts (id, network, handle, owner_kind, state, created_at, updated_at)
    VALUES ('studio', 'bluesky', 'studio.example.com', 'company', 'connected', 0, 0)`).run()
  assert.equal((await app.action('owner', 'stump.links.manage', {
    action: 'set_rules', own_domains: ['example.com'], mediums: { published: 'social', handoff: 'community' },
  })).status, 200)

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, timezoneId: 'America/New_York' })
    await context.addCookies([...claimed.headers.getSetCookie(), ...confirmed.headers.getSetCookie()].map(header => {
      const [pair] = header.split(';', 1)
      const separator = pair.indexOf('=')
      return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: app.origin }
    }))
    const editor = await context.newPage()
    await editor.goto(`${app.origin}/app/settings/connections`)
    const panel = editor.getByRole('region', { name: 'Link-in-bio pages' })
    await expect(panel.getByLabel('Company account')).toHaveValue('studio')
    await panel.getByLabel('Page header').fill('Studio updates')
    const links = panel.getByRole('group', { name: 'Links', exact: true })
    for (const [index, label, url] of [[0, 'Get started', 'https://example.com/start'], [1, 'Pricing', 'https://example.com/pricing']]) {
      await links.getByRole('button', { name: 'Add link' }).click()
      await links.getByLabel('Label', { exact: true }).nth(index).fill(label)
      await links.getByLabel('Destination URL').nth(index).fill(url)
    }
    await links.getByRole('group', { name: 'Reorder or remove link 2' }).getByRole('button', { name: 'Move up' }).click()
    const posts = panel.getByRole('group', { name: 'Featured posts', exact: true })
    await posts.getByRole('button', { name: 'Add featured post' }).click()
    await posts.getByLabel('Label', { exact: true }).fill('Our launch')
    await posts.getByLabel('Destination URL').fill('https://bsky.app/profile/studio.example.com/post/launch')
    await panel.getByRole('button', { name: 'Publish page' }).click()
    const open = panel.getByRole('link', { name: 'Open public page' })
    await expect(open).toBeVisible()

    const visitor = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await visitor.newPage()
    const requests = []
    page.on('request', request => requests.push(new URL(request.url()).origin))
    await page.goto(await open.getAttribute('href'))
    await expect(page.getByRole('heading', { name: 'Studio updates' })).toBeVisible()
    await expect(page.getByRole('link')).toHaveText(['Pricing', 'Get started', 'Our launch'])
    assert.deepEqual(await visitor.cookies(), [])
    assert.ok(requests.length > 0 && requests.every(origin => origin === app.origin))

    const pricePath = await page.getByRole('link', { name: 'Pricing' }).getAttribute('href')
    assert.equal((await app.request('visitor', pricePath)).status, 302)
    assert.equal((await app.request('visitor', pricePath, { headers: { 'user-agent': 'Slackbot' } })).status, 302)
    await panel.getByRole('button', { name: 'Refresh page status and totals' }).click()
    await expect(panel.getByRole('list', { name: 'Link totals' })).toContainText('Pricing · 1 click · 1 preview bot hit')

    const details = () => app.action('owner', 'stump.links.bio', { action: 'get', account_id: 'studio' })
    await panel.getByLabel('Publication').selectOption('schedule')
    const time = panel.getByLabel('Publish at (America/New_York)')
    await time.fill('2037-03-08T02:30')
    await panel.getByRole('button', { name: 'Schedule page' }).click()
    await expect(panel.getByRole('status')).toHaveText('Choose a time that exists in your time zone.')
    assert.equal((await details()).body.result.scheduled, null)

    const { revision, live } = (await details()).body.result
    const release = '2037-11-01T01:30:27-05:00'
    const scheduled = await app.action('owner', 'stump.links.bio', {
      action: 'publish', account_id: 'studio', page_revision: revision, header: 'Scheduled update', publish_at: release,
      entries: live.entries.map(({ kind, label, url, code }) => ({ kind, label, url, short_code: code })),
    })
    assert.equal(scheduled.status, 200)
    await panel.getByRole('button', { name: 'Refresh page status and totals' }).click()
    await expect(time).toHaveValue('2037-11-01T01:30')
    await panel.getByLabel('Page header').fill('Updated before release')
    await panel.getByRole('button', { name: 'Schedule page' }).click()
    await expect.poll(async () => {
      const { scheduled } = (await details()).body.result
      return [scheduled.header, scheduled.publish_at]
    }).toEqual(['Updated before release', '2037-11-01T06:30:27.000Z'])
  } finally {
    await browser.close()
  }
})
