import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { readConnection, type ConnectionRow } from '../stack/connections.ts'
import { isSiteDate, sameWindow, vaneVisitReader, type VaneWindow } from '../stack/vane-stats.ts'
import { reportWindow } from './reports.ts'
import { handedOff, published } from './entry.ts'
import { counts, evidence, linkBindings, provenTraffic, type TrafficRow } from './traffic.ts'

// At most two Vane reads per group. Page by tag so a shared result cannot
// reappear on the next page.
export const CAMPAIGN_PAGE = 12

function vaneRange({ vane_from: from, vane_to: to }: Args) {
  if (from === undefined && to === undefined) return null
  if (!isSiteDate(from)) refuse('invalid_arguments', { field: 'vane_from', reason: 'Supply the first site date as YYYY-MM-DD.' })
  if (!isSiteDate(to) || to <= from) refuse('invalid_arguments', { field: 'vane_to', reason: 'Supply an exclusive site date after vane_from as YYYY-MM-DD.' })
  return { from, to }
}

function selection(args: Args, ctx: ActionContext) {
  if (args.date && !args.period) refuse('invalid_arguments', { field: 'period', reason: 'Choose a week or month for this date.' })
  const window = args.period ? reportWindow(args, ctx.now()) : null
  const filters = [`(${published} OR ${handedOff})`, 'COALESCE(l.campaign, p.campaign)=?']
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
    SELECT l.id, i.format, p.id AS parent_entry_id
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

interface Source extends TrafficRow {
  id: string; bucket: string; outside: number | null
  total_entries: number; total_groups: number; position: number; memberships: number; revisions: number | null
  format: string | null; account_id: string | null; network: string | null; network_id: string | null
  route: string; venue_id: string | null; venue_name: string | null
  url: string | null; posted_at: number | null; state: string; parent_entry_id: string | null
}

// Count a multi-tag source once per group. Above this bound keep the
// original page readable, but never attest to a prefix of the selection.
const MAX_MEMBERSHIPS = 1024

async function continuity(ctx: ActionContext, args: Args, window: ReturnType<typeof reportWindow> | null,
  connection: ConnectionRow | null, rows: Source[], limit: number, offset: number, next: number | null) {
  const bounded = rows.length === 0 ? offset === 0 : rows[0]!.memberships <= MAX_MEMBERSHIPS
  const restart = () => refuse('invalid_arguments', { field: 'continuation',
    reason: 'Cannot verify this campaign page. Discard the comparison and restart at offset zero without continuation.' })
  if (!bounded) {
    if (args.continuation !== undefined) restart()
    return { selection_id: null, next_continuation: null }
  }
  // Keep the reader, site configuration and off-page evidence private.
  // Sign the next offset separately so callers cannot skip a page.
  // Live authority and measurements are checked afresh on every call.
  const utf8 = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', utf8.encode(ctx.env.INSTALLATION_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  async function sign(fields: unknown[]) {
    const bytes = await crypto.subtle.sign('HMAC', key, utf8.encode(JSON.stringify(fields)))
    return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const selection_id = await sign(['stump/campaign/v1', ctx.env.AUTH_ORIGIN, ctx.door, ctx.person.id, ctx.person.role,
    ctx.agent?.id, ctx.consent, args.campaign, args.account_id, args.period, args.date, window?.start, window?.end,
    args.vane_from, args.vane_to, limit, connection?.state, connection?.origin, connection?.external_id,
    connection?.signup_goal, !!connection?.stats_key_sealed, rows])
  const continuation = (at: number) => sign(['stump/campaign/page/v1', selection_id, at])
  if (args.continuation !== undefined && (!offset || offset >= (rows[0]?.total_groups ?? 0)
    || args.continuation !== await continuation(offset))) restart()
  return { selection_id, next_continuation: next === null ? null : await continuation(next) }
}

export async function campaignResults(args: Args, ctx: ActionContext) {
  const { sql, bindings, window, range } = selection(args, ctx)
  const limit = Number(args.limit ?? CAMPAIGN_PAGE), offset = Number(args.offset ?? 0)
  // A tag's figures cannot be assigned to a subset of its owners.
  // Do not return any identifiers or counts from outside the reader's selection.
  // Derive the page and its evidence together in one statement. A new
  // destination or posted text revision matters even when the label stays put.
  // Reuse the entry-to-tag matches for paging instead of joining the ledger again for every bucket.
  const { results: rows } = await ctx.db.prepare(`${sql}, ${evidence}, grouped AS MATERIALIZED (
    SELECT s.*, o.content, o.uses, h.text_version, COALESCE(o.content, ':' || s.id) AS bucket
    FROM selected s LEFT JOIN owners o ON o.id=s.id LEFT JOIN handoffs h ON h.id=s.id
  ), buckets AS (
    SELECT bucket, MAX(uses)>COUNT(*) AS outside, COUNT(*) OVER () AS total_groups,
      SUM(COUNT(*)) OVER () AS memberships, ROW_NUMBER() OVER (ORDER BY bucket) AS position
    FROM grouped GROUP BY bucket
  ), code_history AS (
    SELECT code, COUNT(*) AS revisions FROM revisions GROUP BY code
  ), link_history AS (
    SELECT r.id, SUM(v.revisions) AS revisions FROM refs r JOIN selected s ON s.id=r.id
    JOIN code_history v ON v.code=substr(r.ref,4) WHERE r.ref LIKE '/s/%' GROUP BY r.id
  )
  SELECT g.id, g.format, g.parent_entry_id, g.content, g.text_version, g.bucket, b.outside, b.total_groups,
    b.memberships, b.position, h.revisions, (SELECT COUNT(*) FROM selected) AS total_entries,
    l.account_id, l.network, l.network_id, l.url, l.posted_at, l.state, l.route, l.venue_id, venue.name AS venue_name, d.clicks, d.preview_hits, d.partial_clicks
  FROM buckets b JOIN grouped g USING(bucket) JOIN stump_ledger l ON l.id=g.id
  LEFT JOIN link_history h ON h.id=g.id
  LEFT JOIN stump_venues venue ON venue.id=l.venue_id
  LEFT JOIN redirects d ON d.content=g.content AND NOT b.outside
  WHERE b.memberships<=? OR b.position BETWEEN ? AND ?
  ORDER BY g.bucket, l.posted_at, l.id`).bind(...bindings, ...await linkBindings(ctx), MAX_MEMBERSHIPS, offset + 1, offset + limit).all<Source>()
  const next_offset = offset + limit < (rows[0]?.total_groups ?? 0) ? offset + limit : null
  const connection = await readConnection(ctx.db, 'vane')
  const checked = await continuity(ctx, args, window, connection, rows, limit, offset, next_offset)
  const results = rows.filter(row => row.position > offset && row.position <= offset + limit)
  const groups = new Map<string, Source[]>()
  for (const row of results) {
    const group = groups.get(row.bucket) ?? []
    group.push(row)
    groups.set(row.bucket, group)
  }
  const page = [...groups.values()]
  const vaneVisits = await vaneVisitReader(ctx.env, range, connection)
  const windows: VaneWindow[] = []
  const items = await Promise.all(page.map(async group => {
    const { content, outside } = group[0]!
    const sources = group.map(row => ({
      entry_id: row.id, parent_entry_id: row.parent_entry_id, account_id: row.account_id, network: row.network,
      network_id: row.network_id, route: row.route, venue_id: row.venue_id, venue_name: row.venue_name, url: row.url, format: row.format, state: row.state,
      posted_at: row.posted_at === null ? null : new Date(row.posted_at).toISOString(), tagged: !!row.content,
    }))
    const shared = sources.length > 1
    const missing = { sources, shared, visits: null, signup_goal_visits: null, clicks: null, preview_hits: null, partial_clicks: false }
    if (!content) {
      return { ...missing, utm_content: null, status: 'untagged', message: 'No verified link with a known creative label.' }
    }
    if (outside) {
      return { ...missing, utm_content: content, shared: true, status: 'ambiguous', message: 'Cannot isolate this tag for the selected entries.' }
    }
    const answer = await vaneVisits(content)
    const preparedOnly = group.every(row => row.route === 'handed_off' && row.text_version === null)
    const { visits, signups, status, message, window: measured } = preparedOnly ? provenTraffic(answer) : answer
    if (measured) windows.push(measured)
    return { sources, shared, utm_content: content, ...counts(group[0]!), visits, signup_goal_visits: signups, status, message }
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
    read_at: new Date(ctx.now()).toISOString(), offset, next_offset, ...checked,
    measurement: {
      period: range ? 'range' : 'all', requested: range,
      from: measured?.from ?? null, to: measured?.to ?? null, to_exclusive: true, time_zone: measured?.time_zone ?? null,
      status, totals: 'Available values on this page, counted once per tag.',
      visits: 'Vane Stats visits starting with the tag, excluding imports.',
      signup_goal_visits: 'Vane visits reaching the configured signup goal. One person can make multiple visits.',
      clicks_and_previews: 'All-time Stump short-link revisions matching the tag, independent of the Vane dates.',
    },
    coverage: {
      total_entries: rows[0]?.total_entries ?? (offset ? await countCampaignEntries(args, ctx) : 0),
      entries: new Set(results.map(row => row.id)).size, tagged_entries: new Set(results.filter(row => row.content).map(row => row.id)).size,
      tags: items.filter(item => item.utm_content).length,
      shared_tags: items.filter(item => item.shared).length, measured_tags: items.filter(item => item.visits !== null).length,
      signup_goal_tags: items.filter(item => item.signup_goal_visits !== null).length,
      short_link_tags: items.filter(item => item.clicks !== null).length,
    },
    totals: { visits: sum('visits'), signup_goal_visits: sum('signup_goal_visits'), clicks: sum('clicks'),
      preview_hits: sum('preview_hits'), partial_clicks: items.some(item => item.partial_clicks) },
    items,
  }
}
