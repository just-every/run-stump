import type { StumpTool } from '../actions/types.ts'
import { campaignResults, countCampaignEntries, CAMPAIGN_PAGE } from '../ledger/campaign-results.ts'
import { reportCsv } from '../ledger/csv.ts'
import { REPORT_PERIODS, countReportEntries, summarizeLedger } from '../ledger/reports.ts'
import { EVERYONE } from '../people/roles.ts'

const calendar = {
  period: { enum: [...REPORT_PERIODS], description: 'Calendar month or Monday-starting week, in UTC.' },
  date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Any date in the period (YYYY-MM-DD). Defaults to today in UTC.' },
}

export const resultsTools: StumpTool[] = [{
  name: 'stump.results.read', title: 'Read ledger reports',
  description: 'Read a weekly or monthly ledger report with CSV, or use campaign to trace all-time visits and signup goal visits by tag to published posts and replies across accounts. Compare campaigns with separate calls.',
  scope: 'stump:results', classes: ['standard'], clauses: ['STUMP-LEDGER-004', 'STUMP-LINK-003'],
  actions: {
    campaign: {
      roles: EVERYONE, read: true,
      properties: {
        ...calendar,
        campaign: { type: 'string', minLength: 1, maxLength: 200, description: 'Exact ledger campaign. Optional period selects posting dates only.' },
        account_id: { type: 'string', minLength: 1, maxLength: 64 },
        limit: { type: 'integer', minimum: 1, maximum: CAMPAIGN_PAGE, description: 'Maximum groups per page. Shared tags stay together.' },
        offset: { type: 'integer', minimum: 0, maximum: 1000000, description: 'Use next_offset for subsequent pages.' },
      },
      required: ['campaign'],
      async classify(args, ctx) { return [{ class: 'standard', facts: { measure: await countCampaignEntries(args, ctx) } }] },
      run: campaignResults,
    },
    report: {
      roles: EVERYONE, read: true,
      properties: calendar,
      required: ['period'],
      async classify(args, ctx) { return [{ class: 'standard', facts: { measure: await countReportEntries(args, ctx) } }] },
      async run(args, ctx) {
        const report = await summarizeLedger(args, ctx)
        return { ...report, csv: reportCsv(report) }
      },
    },
  },
}]
