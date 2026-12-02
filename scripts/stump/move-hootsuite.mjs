import { chromium } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const sources = {
  posts: 'hootsuite',
  contacts: 'hootsuite-inbox-contacts',
  conversations: 'hootsuite-inbox-conversations',
  messages: 'hootsuite-inbox-messages',
  users: 'hootsuite-inbox-users',
}

/** Run the same file picker, dry run and approval the owner uses. The page must already be signed in. */
export async function moveHootsuite(page, { origin, report, file, apply }) {
  if (!Object.hasOwn(sources, report)) throw new Error('Report must be posts, contacts, conversations, messages or users.')
  const source = sources[report], started = performance.now()
  await page.goto(new URL('/app/settings/import', origin).href)
  const panel = page.getByRole('region', { name: 'Switch from Hootsuite' })
  await panel.getByLabel('Hootsuite report').selectOption(source)
  await panel.locator('input[type=file]').setInputFiles(file)

  async function next(verb, click) {
    const [response] = await Promise.all([
      page.waitForResponse(candidate => {
        const url = new URL(candidate.url())
        return url.origin === new URL(origin).origin && url.pathname === `/api/operator/import/${verb}` &&
          url.searchParams.get('source') === source && candidate.request().method() === 'POST'
      }),
      click(),
    ])
    if (!response.ok()) throw new Error(`Hootsuite ${verb} returned HTTP ${response.status()}.`)
    return response.json()
  }

  const plan = await next('plan', () => panel.getByRole('button', { name: 'Review import' }).click())
  const reviewedMs = Math.round(performance.now() - started)
  let reconciled = null
  if (apply && (plan.summary.created || plan.summary.updated) && !plan.applied) {
    await panel.getByRole('button', { name: 'Apply import' }).click()
    await panel.getByRole('status').filter({ hasText: 'Import complete' }).waitFor()
    reconciled = await next('reconcile', () => panel.getByRole('button', { name: /^Check against/u }).click())
    if (!reconciled.ok) throw new Error('Stump could not reconcile the import with its stored records.')
  }

  const { sourceRecords, created, updated, gone, fieldOmissions, omittedColumns, skippedFiles } = plan.summary
  const counts = reconciled?.counts
  if (counts && counts.sourceRecords !== sourceRecords + gone) {
    throw new Error('Stump could not account for every row in the export.')
  }
  return {
    report, sourceRecords, created, updated, gone, alreadyApplied: Boolean(plan.applied), applied: Boolean(reconciled),
    unchanged: plan.differences.unchanged.filter(key => JSON.parse(key)[0] !== 'rejected').length,
    rejected: plan.rejected, conflicts: plan.changes.filter(change => change.conflict).map(({ source_id, reason }) => ({ source_id, reason })),
    fieldOmissions, omittedColumns, skippedFiles,
    reconciled: counts ? { present: counts.present, reportedNotCarried: counts.explained - gone, priorRowsRetained: gone } : null,
    reviewedMs, elapsedMs: Math.round(performance.now() - started),
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    origin: { type: 'string' }, 'owner-state': { type: 'string' }, report: { type: 'string' },
    file: { type: 'string' }, apply: { type: 'boolean', default: false },
  } })
  if (!values.origin || !values['owner-state'] || !values.report || !values.file) {
    throw new Error('Usage: node scripts/stump/move-hootsuite.mjs --origin URL --owner-state FILE --report TYPE --file CSV [--apply]')
  }
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ storageState: values['owner-state'] })
    page.setDefaultTimeout(120_000)
    const receipt = await moveHootsuite(page, { origin: values.origin, report: values.report, file: values.file, apply: values.apply })
    console.log(JSON.stringify(receipt, null, 2))
  } finally {
    await browser.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Browser errors may contain URLs from a private session. Keep the output to our own errors.
    console.error(error instanceof Error && error.name === 'Error' && /^(?:Hootsuite|Report must|Usage|Stump could)/u.test(error.message)
      ? error.message : 'Hootsuite move failed. Check that the owner session is valid and the import page is reachable.')
    process.exitCode = 1
  })
}
