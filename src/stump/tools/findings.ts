import { refuse } from '../actions/refusals.ts'
import type { StumpAction, StumpTool } from '../actions/types.ts'
import { CONTRIBUTORS, EDITORS, READERS } from '../people/roles.ts'
import { markFinding } from '../watches/feedback.ts'
import { rankedFindings } from '../watches/findings.ts'
import { schemas } from '../watches/model.ts'
import { readWatch } from '../watches/store.ts'

interface FindingRow { id: string; watch_id: string; title: string | null; url: string; state: string }
const findingOf = (db: D1Database, id: string) => db.prepare('SELECT id,watch_id,title,url,state FROM stump_findings WHERE id=?').bind(id).first<FindingRow>()
const findingTarget = (args: Record<string, unknown>) => ({ kind: 'finding', id: String(args.finding_id) })
const findingSummary: NonNullable<StumpAction['summary']> = async (args, ctx) => {
  const { id } = findingTarget(args)
  const row = await findingOf(ctx.db, id)
  return { target: { id, name: row?.title || row?.url || id } }
}

export const findingsTools: StumpTool[] = [{
  name: 'stump.findings.work', title: 'Work the findings',
  description: 'List a watch\'s findings, best first, each with its reasons, the routes its venue\'s rules allow, and the products and competitors it names. Mark findings useful or not useful to improve the company\'s ranking, or dismiss a finding. A finding\'s own text never changes its rank, a rule or a route.',
  scope: 'stump:findings', classes: ['standard'], clauses: ['STUMP-WATCH-001', 'STUMP-WATCH-005'],
  actions: {
    list: {
      roles: READERS, read: true,
      properties: { watch_id: schemas.watch_id, limit: { type: 'integer', minimum: 1, maximum: 200 }, use_feedback: { type: 'boolean', description: 'Apply the company\'s feedback to the ranking. Defaults to true.' } }, required: ['watch_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      target: args => ({ kind: 'watch', id: String(args.watch_id) }),
      async run(args, ctx) {
        const watch = await readWatch(ctx.db, String(args.watch_id))
        if (!watch) refuse('not_found', { watch_id: String(args.watch_id) })
        const { items, total } = await rankedFindings(ctx.db, watch, ctx.now(), (args.limit as number | undefined) ?? 100, ctx.person.id, args.use_feedback !== false)
        return { watch: { id: watch.id, name: watch.name }, items, total }
      },
    },
    mark: {
      roles: CONTRIBUTORS,
      properties: { finding_id: schemas.finding_id, useful: { type: 'boolean' } }, required: ['finding_id', 'useful'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: findingTarget,
      summary: findingSummary,
      async run(args, ctx) {
        const id = String(args.finding_id), useful = args.useful === true
        if (!await markFinding(ctx.db, id, ctx.person.id, useful)) refuse('not_found', { finding_id: id })
        return { id, useful }
      },
    },
    // A dismissed finding leaves the list and keeps its row, so the same thread never returns as new (STUMP-WATCH-001.3).
    dismiss: {
      roles: EDITORS,
      properties: { finding_id: schemas.finding_id }, required: ['finding_id'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: findingTarget,
      summary: findingSummary,
      async run(args, ctx) {
        const row = await findingOf(ctx.db, String(args.finding_id))
        if (!row) refuse('not_found', { finding_id: String(args.finding_id) })
        if (row.state !== 'dismissed') {
          await ctx.db.prepare("UPDATE stump_findings SET state='dismissed',dismissed_at=?,dismissed_by=? WHERE id=?").bind(ctx.now(), ctx.person.id, row.id).run()
          ctx.emit('finding.dismissed', `stump://watches/${row.watch_id}/findings/${row.id}`)
        }
        return { id: row.id, watch_id: row.watch_id, state: 'dismissed' }
      },
    },
  },
}]
