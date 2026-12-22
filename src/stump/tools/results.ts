import type { StumpTool } from '../actions/types.ts'
import { campaignResults, countCampaignEntries, CAMPAIGN_PAGE } from '../ledger/campaign-results.ts'
import { reportCsv } from '../ledger/csv.ts'
import { REPORT_PERIODS, reportWindow, countReportEntries, summarizeLedger } from '../ledger/reports.ts'
import { EVERYONE } from '../people/roles.ts'

const calendar = {
  period: { enum: [...REPORT_PERIODS], description: 'Calendar month or Monday-starting week, in UTC.' },
  date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Any date in the period (YYYY-MM-DD). Defaults to today in UTC.' },
}

export const resultsTools: StumpTool[] = [{
  name: 'stump.results.read', title: 'Read ledger reports',
  description: 'Read a weekly or monthly ledger report with CSV, or use campaign to trace Vane visits and signup goal visits by tag to published posts, replies and hand-offs, each with its venue. Supply both vane_from and vane_to for site dates or omit both for all time.',
  scope: 'stump:results', classes: ['standard'], clauses: ['STUMP-LEDGER-004', 'STUMP-LINK-003'],
  actions: {
    campaign: {
      roles: EVERYONE, read: true,
      properties: {
        ...calendar,
        vane_from: { type: 'string', pattern: calendar.date.pattern, description: 'First Vane site date included (YYYY-MM-DD). Requires vane_to. Independent of posting dates.' },
        vane_to: { type: 'string', pattern: calendar.date.pattern, description: 'Exclusive end date in the Vane site time zone (YYYY-MM-DD). Must follow vane_from.' },
        campaign: { type: 'string', minLength: 1, maxLength: 200, description: 'Exact ledger campaign. Optional period selects posting dates only, so a hand-off with no known posting time appears only without it.' },
        account_id: { type: 'string', minLength: 1, maxLength: 64, description: 'One connected account. Leaves out hand-offs, which members post themselves.' },
        limit: { type: 'integer', minimum: 1, maximum: CAMPAIGN_PAGE, description: 'Maximum groups per page. Shared tags stay together.' },
        offset: { type: 'integer', minimum: 0, maximum: 1000000, description: 'Use next_offset with next_continuation for checked pagination.' },
        continuation: { type: 'string', pattern: '^[0-9a-f]{64}$', maxLength: 64, description: 'Copy next_continuation from the preceding page with next_offset and identical filters and limit. On refusal discard all pages and restart.' },
      },
      required: ['campaign'],
      summary: args => ({ target: { name: `Campaign results for ${args.campaign}` } }),
      async classify(args, ctx) { return [{ class: 'standard', facts: { measure: await countCampaignEntries(args, ctx) } }] },
      run: campaignResults,
    },
    report: {
      roles: EVERYONE, read: true,
      properties: calendar,
      required: ['period'],
      summary: (args, ctx) => ({ target: { name: `UTC ${args.period} ending ${reportWindow(args, ctx.now()).through}` } }),
      async classify(args, ctx) { return [{ class: 'standard', facts: { measure: await countReportEntries(args, ctx) } }] },
      async run(args, ctx) {
        const report = await summarizeLedger(args, ctx)
        return { ...report, csv: reportCsv(report) }
      },
    },
  },
}]
