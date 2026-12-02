import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import { moveHootsuite } from '../../scripts/stump/move-hootsuite.mjs'
import { stump } from './instance.mjs'

test('the file runner reconciles both an apply and a repeat of an earlier, narrower export', async t => {
  const app = await stump()
  t.after(() => app.stop())
  await app.owner()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  await context.addCookies(app.browserCookies('owner'))
  const page = await context.newPage()
  const move = row => moveHootsuite(page, { origin: app.origin, report: 'contacts', apply: true,
    file: { name: 'contacts.csv', mimeType: 'text/csv', buffer: Buffer.from('Contact Profile ID,Medium,Primary Identifier,Number of Conversations\n' + row) } })
  const first = 'p1,X,First,1'
  assert.deepEqual((await move(first)).reconciled, { present: 1, reportedNotCarried: 0, priorSourceRowsAbsent: 0 })
  assert.deepEqual((await move('p2,X,Second,1')).reconciled, { present: 1, reportedNotCarried: 0, priorSourceRowsAbsent: 1 })
  const repeat = await move(first)
  assert.equal(repeat.created + repeat.updated, 0)
  assert.deepEqual(repeat.reconciled, { present: 1, reportedNotCarried: 0, priorSourceRowsAbsent: 1 })
  const withDuplicate = await move(first + '\n' + first)
  assert.equal(withDuplicate.rejected.length, 1)
  assert.deepEqual(withDuplicate.reconciled, { present: 1, reportedNotCarried: 1, priorSourceRowsAbsent: 1 })
})
