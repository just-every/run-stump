import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { isSiteDate, sameWindow, vaneVisitReader, type VaneWindow } from '../stack/vane-stats.ts'
import { reportWindow } from './reports.ts'
import { linkEvidence } from './traffic.ts'

// At most two Vane reads per group. Page by tag so a shared result cannot
// reappear on the next page. Stump generates UUID and base64url item IDs.
export const CAMPAIGN_PAGE = 12
const content = "NULLIF(lower(trim(l.item_id, '-')), '')"
const published = "l.route='published' AND l.posted_at IS NOT NULL AND l.state IN ('posted','deleted','removed')"

function vaneRange({ vane_from: from, vane_to: to }: Args) {
  if (from === undefined && to === undefined) return null
  if (!isSiteDate(from)) refuse('invalid_arguments', { field: 'vane_from', reason: 'Supply the first site date as YYYY-MM-DD.' })
  if (!isSiteDate(to) || to <= from) refuse('invalid_arguments', { field: 'vane_to', reason: 'Supply an exclusive site date after vane_from as YYYY-MM-DD.' })
  return { from, to }
}

function selection(args: Args, ctx: ActionContext) {
  if (args.date && !args.period) refuse('invalid_arguments', { field: 'period', reason: 'Choose a week or month for this date.' })
  const window = args.period ? reportWindow(args, ctx.now()) : null
  const filters = [published, 'COALESCE(l.campaign, p.campaign)=?']
  const bindings = [args.campaign]
  if (ctx.person.role === 'poster') {
    filters.push('l.person_id=? AND (p.id IS NULL OR p.person_id=?)')
    bindings.push(ctx.person.id, ctx.person.id)
  }
  if (args.account_id) {
    filters.push('l.account_id=?')
    bindings.push(args.account_id)
  }
  if (window) {
    filters.push('l.posted_at>=? AND l.posted_at<?')
    bindings.push(window.start.getTime(), window.end.getTime())
  }
  // Inbox answers do not normally carry a campaign. Only infer one from
  // a unique, original company post on the same account and network.
  const sql = `WITH parents AS (
    SELECT b.reply_item_id, b.account_id, b.network, MIN(l.id) AS id
    FROM stump_inbox_items b JOIN stump_ledger l ON l.account_id=b.account_id
      AND l.network=b.network AND (l.network_id=b.parent_network_id OR (l.network='bluesky' AND EXISTS(
        SELECT 1 FROM stump_item_parts p JOIN stump_item_parts root ON root.item_id=p.item_id AND root.account_id=p.account_id AND root.part=0
        WHERE p.item_id=l.item_id AND p.account_id=l.account_id AND p.network_id=b.parent_network_id AND root.network_id=l.network_id)))
    WHERE b.reply_item_id IS NOT NULL AND b.parent_own=1 AND ${published} AND l.confirmation='network'
      AND NOT EXISTS (SELECT 1 FROM stump_ledger_versions v WHERE v.entry_id=l.id
        AND v.kind='correction' AND json_extract(v.fields,'$.network_id') IS NOT NULL)
    GROUP BY b.reply_item_id, b.account_id, b.network HAVING COUNT(DISTINCT l.id)=1
  ), selected AS (
    SELECT l.id, i.format, p.id AS parent_entry_id, ${content} AS content,
      COALESCE(${content}, ':' || l.id) AS bucket
    FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id
    LEFT JOIN parents b ON l.campaign IS NULL AND i.format='reply' AND b.reply_item_id=l.item_id
      AND b.account_id=l.account_id AND b.network=l.network
    LEFT JOIN stump_ledger p ON p.id=b.id
    WHERE ${filters.join(' AND ')}
  )`
  return { sql, bindings, window, range: vaneRange(args) }
}

export async function countCampaignEntries(args: Args, ctx: ActionContext) {
  const { sql, bindings } = selection(args, ctx)
  return await ctx.db.prepare(`${sql} SELECT COUNT(*) AS n FROM selected`).bind(...bindings).first<number>('n') ?? 0
}

interface Source {
  id: string; content: string | null; bucket: string; text: string | null; outside: number | null
  total_entries: number; total_groups: number
  format: string | null; account_id: string | null; network: string | null; network_id: string | null
  url: string | null; posted_at: number; state: string; parent_entry_id: string | null
}

export async function campaignResults(args: Args, ctx: ActionContext) {
  const { sql, bindings, window, range } = selection(args, ctx)
  const limit = Number(args.limit ?? CAMPAIGN_PAGE), offset = Number(args.offset ?? 0)
  // A tag's figures cannot be assigned to a subset of its owners.
  // Do not return any identifiers or counts from outside the reader's selection.
  const { results } = await ctx.db.prepare(`${sql}, page AS (
    SELECT bucket, SUM(COUNT(*)) OVER () AS total_entries, COUNT(*) OVER () AS total_groups
    FROM selected GROUP BY bucket ORDER BY bucket LIMIT ? OFFSET ?
  ), other_tags(content) AS (
    SELECT ${content} FROM stump_ledger l WHERE ${published} AND l.confirmation='network'
      AND l.item_id IS NOT NULL AND l.id NOT IN (SELECT id FROM selected)
  )
  SELECT s.*, page.total_entries, page.total_groups, s.content IN (SELECT content FROM other_tags) AS outside,
    l.account_id, l.network, l.network_id, l.url, l.posted_at, l.state,
    CASE WHEN l.confirmation='network' THEN CASE WHEN v.entry_id IS NULL THEN l.text ELSE v.text END END AS text
  FROM page JOIN selected s USING(bucket) JOIN stump_ledger l ON l.id=s.id
  LEFT JOIN stump_ledger_versions v ON v.rowid=(
    SELECT rowid FROM stump_ledger_versions WHERE entry_id=l.id AND json_extract(fields,'$.state')='posted'
    ORDER BY at, rowid LIMIT 1)
  ORDER BY s.bucket, l.posted_at, l.id`).bind(...bindings, limit, offset).all<Source>()
  const groups = new Map<string, Source[]>()
  for (const row of results) {
    const group = groups.get(row.bucket) ?? []
    group.push(row)
    groups.set(row.bucket, group)
  }
  const page = [...groups.values()]
  const links = await linkEvidence(ctx, results)
  const vaneVisits = await vaneVisitReader(ctx.env, range)
  const windows: VaneWindow[] = []
  const items = await Promise.all(page.map(async group => {
    const { content, outside } = group[0]!
    const sources = group.map(row => ({
      entry_id: row.id, parent_entry_id: row.parent_entry_id, account_id: row.account_id, network: row.network,
      network_id: row.network_id, url: row.url, format: row.format, state: row.state,
      posted_at: new Date(row.posted_at).toISOString(), tagged: links.verified.has(row.id),
    }))
    const shared = sources.filter(source => source.tagged).length > 1
    const missing = { sources, shared, visits: null, signup_goal_visits: null, clicks: null, preview_hits: null, partial_clicks: false }
    if (!content || !sources.some(source => source.tagged)) {
      return { ...missing, utm_content: null, status: 'untagged', message: 'No verified link with the recorded item tag.' }
    }
    if (outside) {
      return { ...missing, utm_content: content, shared: true, status: 'ambiguous', message: 'Cannot isolate this tag for the selected entries.' }
    }
    const { visits, signups, status, message, window: measured } = await vaneVisits(content)
    if (measured) windows.push(measured)
    return { sources, shared, utm_content: content, ...links.counts(content), visits, signup_goal_visits: signups, status, message }
  }))

  // A page has no common measurement if Vane changed zones or retention
  // boundaries between reads. Never choose a winner by response order.
  const [first, ...rest] = windows
  const inconsistent = rest.some(other => !sameWindow(first, other))
  if (inconsistent) {
    for (const item of items) {
      if (item.visits === null) continue
      item.visits = item.signup_goal_visits = null
      item.status = 'unavailable'
      item.message = 'Vane reported different site dates or time zones across tags. Read this page again.'
    }
  }
  const measured = inconsistent ? null : first
  const complete = items.every(item => item.status === 'available')
  const status = measured ? (complete ? 'available' : 'partial') : (inconsistent ? 'inconsistent' : 'unavailable')

  function sum(field: 'visits' | 'signup_goal_visits' | 'clicks' | 'preview_hits') {
    const values = items.flatMap(item => item[field] ?? [])
    return values.length ? values.reduce((n, value) => n + value, 0) : null
  }
  return {
    campaign: args.campaign, account_id: args.account_id ?? null,
    from: window?.start.toISOString().slice(0, 10) ?? null, through: window?.through ?? null,
    read_at: new Date(ctx.now()).toISOString(), offset, next_offset: offset + limit < (results[0]?.total_groups ?? 0) ? offset + limit : null,
    measurement: {
      period: range ? 'range' : 'all', requested: range,
      from: measured?.from ?? null, to: measured?.to ?? null, to_exclusive: true, time_zone: measured?.time_zone ?? null,
      status, totals: 'Available values on this page, counted once per tag.',
      visits: 'Vane Stats visits starting with the tag, excluding imports.',
      signup_goal_visits: 'Vane visits reaching the configured signup goal. One person can make multiple visits.',
      clicks_and_previews: 'All-time Stump short-link revisions matching the tag, independent of the Vane dates.',
    },
    coverage: {
      total_entries: results[0]?.total_entries ?? (offset ? await countCampaignEntries(args, ctx) : 0),
      entries: results.length, tagged_entries: links.verified.size, tags: items.filter(item => item.utm_content).length,
      shared_tags: items.filter(item => item.shared).length, measured_tags: items.filter(item => item.visits !== null).length,
      signup_goal_tags: items.filter(item => item.signup_goal_visits !== null).length,
      short_link_tags: items.filter(item => item.clicks !== null).length,
    },
    totals: { visits: sum('visits'), signup_goal_visits: sum('signup_goal_visits'), clicks: sum('clicks'),
      preview_hits: sum('preview_hits'), partial_clicks: items.some(item => item.partial_clicks) },
    items,
  }
}
