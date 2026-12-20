import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { networkName } from './words.ts'

export const REPORT_PERIODS = ['week', 'month'] as const
export const REPORT_GROUPS = ['network', 'venue', 'person', 'product', 'campaign'] as const
export type ReportPeriod = typeof REPORT_PERIODS[number]
export type ReportGroup = typeof REPORT_GROUPS[number]
export interface ReportCounts { posts: number; replies: number; hand_offs: number }
export interface ReportRow extends ReportCounts { id: string | null; name: string }
export interface LedgerReport {
  period: ReportPeriod
  from: string
  through: string
  totals: ReportCounts
  groups: Record<ReportGroup, ReportRow[]>
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const dateOnly = (at: Date) => at.toISOString().split('T')[0]!

/** Calendar months and Monday-starting weeks, at UTC midnight like ledger date filters. */
export function reportWindow(args: Args, now: number) {
  const period = args.period as ReportPeriod
  const date = args.date === undefined ? dateOnly(new Date(now)) : String(args.date)
  const start = new Date(`${date}T00:00:00Z`)
  if (!DATE.test(date) || !Number.isFinite(start.getTime()) || dateOnly(start) !== date) {
    refuse('invalid_arguments', { field: 'date', reason: 'Choose a calendar date such as 2026-12-01.' })
  }
  if (period === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
  else start.setUTCDate(1)
  const end = new Date(start)
  if (period === 'week') end.setUTCDate(end.getUTCDate() + 7)
  else end.setUTCMonth(end.getUTCMonth() + 1)
  return { period, start, end, through: dateOnly(new Date(end.getTime() - 1)) }
}

type GroupedRow = ReportCounts & { dimension: ReportGroup | 'total'; id: string | null; name: string | null }
const UNASSIGNED: Record<ReportGroup, string> = {
  network: 'No network', venue: 'No venue', person: 'No person', product: 'No product', campaign: 'No campaign',
}

function reportSelection(args: Args, ctx: ActionContext) {
  const window = reportWindow(args, ctx.now())
  const own = ctx.person.role === 'poster'
  const where = `WHERE l.posted_at >= ? AND l.posted_at < ? AND l.route IN ('published', 'handed_off')
    AND l.state IN ('posted', 'deleted', 'removed')${own ? ' AND l.person_id = ?' : ''}`
  const bindings = [window.start.getTime(), window.end.getTime(), ...(own ? [ctx.person.id] : [])]
  return { ...window, own, where, bindings }
}

export async function countReportEntries(args: Args, ctx: ActionContext): Promise<number> {
  const { where, bindings } = reportSelection(args, ctx)
  return (await ctx.db.prepare(`SELECT COUNT(*) AS n FROM stump_ledger l ${where}`).bind(...bindings).first<{ n: number }>())?.n ?? 0
}

/** One read of confirmed outgoing activity. A removal with a posting time still went out. */
export async function summarizeLedger(args: Args, ctx: ActionContext): Promise<LedgerReport> {
  const { period, start, through, own, where, bindings } = reportSelection(args, ctx)
  const { results } = await ctx.db.prepare(`WITH activity AS (
    SELECT l.network, l.venue_id, l.person_id, l.product_id, l.campaign,
      CASE WHEN l.route = 'handed_off' THEN 'hand_off'
        WHEN i.format = 'reply' THEN 'reply' ELSE 'post' END AS metric
    FROM stump_ledger l LEFT JOIN stump_items i ON i.id = l.item_id
    ${where}
  ), dimensions(dimension) AS (VALUES ('total'), ('network'), ('venue'), ('person'), ('product'), ('campaign')),
  breakdown AS (
    SELECT dimension, CASE dimension WHEN 'network' THEN network WHEN 'venue' THEN venue_id
      WHEN 'person' THEN person_id WHEN 'product' THEN product_id WHEN 'campaign' THEN campaign END AS bucket_id,
      SUM(metric = 'post') AS posts, SUM(metric = 'reply') AS replies, SUM(metric = 'hand_off') AS hand_offs
    FROM activity CROSS JOIN dimensions GROUP BY dimension, bucket_id
  ), report AS (
    SELECT * FROM breakdown
    UNION ALL
    SELECT 'venue', v.id, 0, 0, 0 FROM stump_venues v
    WHERE ? AND v.archived = 0 AND v.status <> 'excluded'
      AND NOT EXISTS (SELECT 1 FROM breakdown b WHERE b.dimension = 'venue' AND b.bucket_id = v.id)
  )
  SELECT r.dimension, r.bucket_id AS id, r.posts, r.replies, r.hand_offs,
    COALESCE(v.name, p.display_name, product.name) AS name
  FROM report r
  LEFT JOIN stump_venues v ON r.dimension = 'venue' AND v.id = r.bucket_id
  LEFT JOIN stump_people p ON r.dimension = 'person' AND p.id = r.bucket_id
  LEFT JOIN stump_products product ON r.dimension = 'product' AND product.id = r.bucket_id`)
    .bind(...bindings, own ? 0 : 1).all<GroupedRow>()

  const groups: LedgerReport['groups'] = { network: [], venue: [], person: [], product: [], campaign: [] }
  let totals: ReportCounts = { posts: 0, replies: 0, hand_offs: 0 }
  for (const { dimension, id, name, posts, replies, hand_offs } of results) {
    const counts = { posts, replies, hand_offs }
    if (dimension === 'total') totals = counts
    else {
      const label = id === null ? UNASSIGNED[dimension] : name ?? (dimension === 'network' ? networkName(id) || id : id)
      groups[dimension].push({ id, name: label, ...counts })
    }
  }
  for (const rows of Object.values(groups)) rows.sort((a, b) => a.name.localeCompare(b.name) || (a.id ?? '').localeCompare(b.id ?? ''))
  return { period, from: dateOnly(start), through, totals, groups }
}
