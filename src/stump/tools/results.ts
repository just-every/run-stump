import type { StumpTool } from '../actions/types.ts'
import { reportCsv } from '../ledger/csv.ts'
import { REPORT_PERIODS, countReportEntries, summarizeLedger } from '../ledger/reports.ts'
import { EVERYONE } from '../people/roles.ts'

export const resultsTools: StumpTool[] = [{
  name: 'stump.results.read', title: 'Read ledger reports',
  description: 'Read a weekly or monthly ledger report by network, venue, person, product and campaign, with a CSV of the same figures.',
  scope: 'stump:results', classes: ['standard'], clauses: ['STUMP-LEDGER-004'],
  actions: {
    report: {
      roles: EVERYONE, read: true,
      properties: {
        period: { enum: [...REPORT_PERIODS], description: 'Calendar month or Monday-starting week, in UTC.' },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Any date in the period (YYYY-MM-DD). Defaults to today in UTC.' },
      },
      required: ['period'],
      async classify(args, ctx) { return [{ class: 'standard', facts: { measure: await countReportEntries(args, ctx) } }] },
      async run(args, ctx) {
        const report = await summarizeLedger(args, ctx)
        return { ...report, csv: reportCsv(report) }
      },
    },
  },
}]
