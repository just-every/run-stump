import { refuse } from '../actions/refusals.ts'
import type { StumpAction, StumpTool } from '../actions/types.ts'
import { CONTRIBUTORS, EDITORS, READERS } from '../people/roles.ts'
import { markFinding } from '../watches/feedback.ts'
import { WATCH_ID } from '../imports/brand24-targets.ts'
import { rankedFindings } from '../watches/findings.ts'
import { findingsBehindWeek, weeklyMentions } from '../watches/mentions.ts'
import { schemas, SOURCE_KINDS } from '../watches/model.ts'
import { readWatch } from '../watches/store.ts'
import type { MentionFilters } from '../watches/ui-types.ts'

interface FindingRow { id: string; watch_id: string; title: string | null; url: string; state: string }
const findingOf = (db: D1Database, id: string) => db.prepare('SELECT id,watch_id,title,url,state FROM stump_findings WHERE id=?').bind(id).first<FindingRow>()
const filterFields = {
  source: { enum: [...SOURCE_KINDS, 'brand24'] },
  venue_id: { type: 'string', minLength: 1, maxLength: 64 },
  product_id: { type: 'string', minLength: 1, maxLength: 64 },
}
const findingTarget = (args: Record<string, unknown>) => ({ kind: 'finding', id: String(args.finding_id) })
const findingSummary: NonNullable<StumpAction['summary']> = async (args, ctx) => {
  const { id } = findingTarget(args)
  const row = await findingOf(ctx.db, id)
  return { target: { id, name: row?.title || row?.url || id } }
}

export const findingsTools: StumpTool[] = [{
  name: 'stump.findings.work', title: 'Work the findings',
  description: 'Get watch_id from stump.watches.manage list. List eligible findings in groups of 500 by stored rank, best current score first within each group. Pass next_offset as offset until null. Restart at zero after changes. An eligible finding_id outside the page appends one item without advancing the offset. Each finding comes with its reasons, the routes its venue\'s rules allow, and the products and competitors it names. Match a Bluesky network_id in stump.inbox.read list before replying. Mark findings useful or not useful to improve the company\'s ranking, or dismiss a finding. A finding\'s own text never changes its rank, a rule or a route.',
  scope: 'stump:findings', classes: ['standard'], clauses: ['STUMP-WATCH-001', 'STUMP-WATCH-005'],
  actions: {
    list: {
      roles: READERS, read: true,
      properties: {
        watch_id: schemas.watch_id, finding_id: schemas.finding_id,
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Skip this many eligible ranked findings. Start at zero. Restart if rankings or eligibility change. Separate from Brand24 history_offset.' },
        history_offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Page through the Brand24 history watch, most recent first.' },
        use_feedback: { type: 'boolean', description: 'Apply the company\'s feedback to the ranking. Defaults to true.' },
      }, required: ['watch_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      target: args => ({ kind: 'watch', id: String(args.watch_id) }),
      async run(args, ctx) {
        const watch = await readWatch(ctx.db, String(args.watch_id))
        if (!watch) refuse('not_found', { watch_id: String(args.watch_id) })
        const historyOffset = args.history_offset as number | undefined
        if (historyOffset !== undefined && watch.id !== WATCH_ID) refuse('invalid_arguments', { field: 'history_offset', reason: 'History paging is available on the Brand24 watch.' })
        if (historyOffset !== undefined && args.offset !== undefined) refuse('invalid_arguments', { field: 'offset', reason: 'Choose ranked findings or Brand24 history.' })
        const offset = (args.offset as number | undefined) ?? 0, limit = (args.limit as number | undefined) ?? 100
        const { items, total } = await rankedFindings(ctx.db, watch, ctx.now(), limit, ctx.person.id, {
          offset, historyOffset, useFeedback: args.use_feedback !== false, focus: args.finding_id as string | undefined,
        })
        return { watch: { id: watch.id, name: watch.name }, items, total,
          ...(historyOffset === undefined ? { next_offset: offset + limit < total ? offset + limit : null } : {}) }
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
}, {
  name: 'stump.mentions.report', title: 'Report mentions and share of voice',
  description: 'Read weekly company and competitor mentions and share of voice, optionally filtered by source, venue and product. List the findings behind any week in the report.',
  scope: 'stump:mentions', classes: ['standard'], clauses: ['STUMP-WATCH-008'],
  actions: {
    report: {
      roles: READERS, read: true, properties: filterFields,
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      run: (args, ctx) => weeklyMentions(ctx.db, ctx.now(), args as MentionFilters),
    },
    findings: {
      roles: READERS, read: true,
      properties: { ...filterFields, week_start: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, offset: { type: 'integer', minimum: 0, maximum: 1000000 } },
      required: ['week_start'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      run: (args, ctx) => findingsBehindWeek(ctx.db, ctx.now(), args as MentionFilters, String(args.week_start), (args.offset as number | undefined) ?? 0),
    },
  },
}]
