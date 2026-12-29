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
  const visit = () => page.goto(new URL('/app/settings/import', origin).href)
  if (report === 'posts') {
    const { pending } = await next('status', visit)
    if (pending) throw new Error('Finish or cancel the pending Hootsuite post import in Settings before running another review.')
  } else await visit()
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
  const wrote = Boolean(apply && (plan.summary.created || plan.summary.updated || plan.summary.shared) && !plan.applied)
  if (wrote) {
    await panel.getByRole('button', { name: 'Apply import' }).click()
    await panel.getByRole('status').filter({ hasText: 'Import complete' }).waitFor()
  } else if (report === 'posts' && plan.created) {
    // The runner can approve only this run's review. Close its own dry run.
    await next('undo', () => panel.getByRole('button', { name: /^(Cancel|Close)$/ }).click())
  }

  const { sourceRecords, created, updated, gone, fieldOmissions, omittedColumns, skippedFiles } = plan.summary
  const existing = [...new Map((plan.existing ?? []).map(row => [row.source_id, row])).values()]
  let reconciled = null
  if (apply && (wrote || plan.applied)) {
    const response = await page.request.post(new URL(`/api/operator/import/reconcile?source=${source}`, origin).href, {
      headers: { origin: new URL(origin).origin }, data: { planId: plan.planId }, maxRedirects: 0,
    })
    if (!response.ok()) throw new Error(`Hootsuite reconcile returned HTTP ${response.status()}.`)
    const receipt = await response.json()
    if (!receipt.ok || receipt.planId !== plan.planId || receipt.fingerprint !== plan.fingerprint) {
      throw new Error('Stump could not reconcile the reviewed import with its stored records.')
    }
    // A repeat of an earlier subset reconciles against the currently applied head.
    // Its prior/gone rows can be in this file and its newest rows can be outside it.
    const verified = new Map(receipt.sourceIds.map(row => [JSON.stringify([row.kind, row.sourceId]), row]))
    const skipped = new Set([
      ...plan.differences.conflicts,
      ...plan.rejected.map(row => JSON.stringify([row.kind, row.sourceId])),
      ...existing.filter(row => !row.shared).map(row => JSON.stringify(['ledger_entry', row.source_id])),
    ])
    const carried = [...plan.differences.additions, ...(plan.differences.shared ?? []), ...plan.differences.replacements, ...plan.differences.unchanged]
      .filter(key => !skipped.has(key))
    if (carried.length + skipped.size !== sourceRecords || carried.some(key => {
      const row = verified.get(key)
      return row?.status !== 'present' && !(row?.status === 'explained' && (row.shared || plan.applied))
    })) {
      throw new Error('Stump could not account for every row in the export.')
    }
    const shared = carried.filter(key => verified.get(key)?.shared).length
    reconciled = { present: carried.length - shared, ...(shared ? { shared } : {}), reportedNotCarried: skipped.size, priorSourceRowsAbsent: gone }
  }
  return {
    report, sourceRecords, created, updated, gone, shared: plan.summary.shared ?? 0, alreadyApplied: Boolean(plan.applied), applied: wrote,
    ...(plan.summary.previouslySkippedX ? { previouslySkippedX: plan.summary.previouslySkippedX } : {}),
    unchanged: plan.differences.unchanged.filter(key => JSON.parse(key)[0] !== 'rejected').length,
    rejected: plan.rejected, conflicts: plan.changes.filter(change => change.conflict).map(({ source_id, reason }) => ({ source_id, reason })),
    fieldOmissions, omittedColumns, skippedFiles,
    existing, reconciled,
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
