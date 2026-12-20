import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { shortContent } from '../handoffs/link-content.ts'
import { campaignResults } from '../ledger/campaign.ts'
import { tagValue } from '../lib/text/index.ts'
import { tagOwnLinks } from '../links/tag.ts'
import { readRules } from '../links/rules.ts'

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()

interface CampaignRow {
  id: string; product_id: string; product_name: string; name: string; goal: string
  starts_on: string; ends_on: string; utm_campaign: string; archived_at: number | null
}
const CAMPAIGNS = `SELECT c.id,c.product_id,p.name AS product_name,c.name,c.goal,c.starts_on,c.ends_on,c.utm_campaign,c.archived_at
  FROM stump_campaigns c JOIN stump_products p ON p.id=c.product_id`
const record = (row: CampaignRow) => ({ ...row, archived_at: iso(row.archived_at) })
export type Campaign = ReturnType<typeof record>

export async function list(db: D1Database) {
  const rows = await db.prepare(`${CAMPAIGNS} ORDER BY c.archived_at IS NOT NULL, c.starts_on DESC, c.name, c.id`).all<CampaignRow>()
  return { items: rows.results.map(record) }
}

export async function read(db: D1Database, id: string) {
  const row = await db.prepare(`${CAMPAIGNS} WHERE c.id=?`).bind(id).first<CampaignRow>()
  if (!row) refuse('not_found', { campaign_id: id })
  return record(row)
}

export function day(args: Args, field: string) {
  const value = String(args[field]), date = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    refuse('invalid_arguments', { field, reason: 'Enter a valid calendar date.' })
  }
  return value
}

export async function create(ctx: ActionContext, args: Args) {
  const name = String(args.name).trim(), goal = String(args.goal).trim(), tag = tagValue(String(args.utm_campaign))
  if (!name || !goal || !/[a-z0-9]/.test(tag)) refuse('invalid_arguments', { reason: 'Enter a name, a goal and a UTM campaign name with letters or digits.' })
  const start = day(args, 'starts_on'), end = day(args, 'ends_on')
  if (end < start) refuse('invalid_arguments', { field: 'ends_on', reason: 'End date must be on or after the start date.' })
  const product = await ctx.db.prepare('SELECT id FROM stump_products WHERE id=?').bind(args.product_id).first()
  if (!product) refuse('not_found', { product_id: args.product_id })
  const id = crypto.randomUUID()
  const saved = await ctx.db.prepare(`INSERT INTO stump_campaigns(id,product_id,name,goal,starts_on,ends_on,utm_campaign,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(utm_campaign) DO NOTHING`)
    .bind(id, args.product_id, name, goal, start, end, tag, ctx.person.id, ctx.now()).run()
  if (!saved.meta.changes) refuse('conflict', { reason: 'That UTM campaign name is already in use.' })
  ctx.emit('campaign.created', `stump://campaigns/${id}`)
  return read(ctx.db, id)
}

interface WorkRow {
  id: string; kind: 'item' | 'handoff'; format: 'post' | 'thread' | 'reply' | 'pitch' | 'handoff'
  utm_content: string | null; state: string; label: string; text: string | null; parts: string | null; source: string | null; planned_at: number | null
}
type WorkSummary = Pick<WorkRow, 'id' | 'kind' | 'format' | 'state' | 'label'>
const NEW_WORK = `(w.kind='item' AND w.state IN ('draft','ready','held','paused','failed','posted','cancelled') OR w.kind='handoff')
  AND NOT EXISTS (SELECT 1 FROM stump_campaign_members m WHERE m.kind=w.kind AND m.id=w.id)`

export async function candidates(db: D1Database, campaign: Campaign, query: string) {
  if (campaign.archived_at) return { items: [] }
  const rows = await db.prepare(`SELECT w.id,w.kind,w.format,w.state,substr(w.label,1,150) AS label FROM stump_campaign_work w
    WHERE w.product_id=? AND ${NEW_WORK} AND instr(lower(w.label),lower(?))>0
    ORDER BY w.updated_at DESC,w.id LIMIT 50`).bind(campaign.product_id, query.trim()).all<WorkSummary>()
  return { items: rows.results }
}

export async function workspace(db: D1Database, campaign: Campaign) {
  const [members, results, rules, launches] = await Promise.all([
    db.prepare(`SELECT m.*, i.utm_content FROM stump_campaign_members m LEFT JOIN stump_items i ON m.kind='item' AND i.id=m.id WHERE m.campaign_id=?
      ORDER BY m.planned_at IS NULL,m.planned_at,m.updated_at DESC,m.id`)
      .bind(campaign.id).all<WorkRow>(),
    campaignResults(db, campaign.id),
    readRules(db),
    db.prepare('SELECT id,name,planned_on,state FROM stump_campaign_launches WHERE campaign_id=? ORDER BY planned_on,id')
      .bind(campaign.id).all<Launch>(),
  ])
  const items = await Promise.all(members.results.map(async row => {
    const parts = row.parts ? JSON.parse(row.parts) as string[] : row.text ? [row.text] : []
    const sent = ['posting', 'posted', 'partly_posted', 'uncertain'].includes(row.state)
    const preview = sent ? [] : await Promise.all(parts.map(text => tagOwnLinks(db, {
      text, route: row.kind === 'handoff' ? 'handoff' : 'published', source: row.source ?? '',
      campaign: campaign.utm_campaign, replaceCampaign: true, content: row.kind === 'handoff' ? shortContent(row.id) : row.utm_content ?? row.id,
    }, rules)))
    return { id: row.id, kind: row.kind, format: row.format, state: row.state, label: row.label.slice(0, 150), planned_at: iso(row.planned_at), preview }
  }))
  return { campaign, items, launches: launches.results, results }
}

export async function add(ctx: ActionContext, campaign: Campaign, kind: WorkRow['kind'], id: string) {
  if (campaign.archived_at) refuse('conflict', { reason: 'This campaign is archived.' })
  const row = await ctx.db.prepare('SELECT product_id, campaign FROM stump_campaign_work WHERE kind=? AND id=?').bind(kind, id)
    .first<{ product_id: string | null; campaign: string | null }>()
  if (!row || row.product_id !== campaign.product_id) refuse('not_found', { member_id: id })
  if (row.campaign === campaign.utm_campaign) return { id, kind }
  const now = ctx.now()
  const table = kind === 'item' ? 'stump_items' : 'stump_handoffs'
  // The membership check and archive fence are part of the write. A new item
  // revision also invalidates any pending schedule approval of the untagged text.
  const update = ctx.db.prepare(`UPDATE ${table} SET campaign=?, updated_at=?,
    revision=revision+CASE WHEN state='posted' THEN 0 ELSE 1 END
    WHERE id=? AND EXISTS (SELECT 1 FROM stump_campaign_work w WHERE w.kind=? AND w.id=${table}.id AND w.product_id=? AND ${NEW_WORK})
    AND EXISTS (SELECT 1 FROM stump_campaigns WHERE id=? AND archived_at IS NULL)`)
    .bind(campaign.utm_campaign, now, id, kind, campaign.product_id, campaign.id)
  const following = kind === 'item'
    ? ctx.db.prepare(`INSERT INTO stump_item_revisions(item_id,revision,text,parts,saved_by,agent_id,at)
        SELECT id,revision,text,parts,?,?,? FROM stump_items WHERE changes()=1 AND id=? AND state<>'posted'`)
      .bind(ctx.person.id, ctx.agent?.id ?? null, now, id)
    : ctx.db.prepare(`INSERT INTO stump_handoff_history(id,handoff_id,action,from_state,to_state,person_id,agent_id,detail,at)
        SELECT ?,id,'added to campaign',state,state,?,?,?,? FROM stump_handoffs WHERE changes()=1 AND id=?`)
      .bind(crypto.randomUUID(), ctx.person.id, ctx.agent?.id ?? null, JSON.stringify({ campaign_id: campaign.id }), now, id)
  const [changed] = await ctx.db.batch([update, following])
  if (!changed!.meta.changes) refuse('conflict', { reason: 'This work is already grouped, is scheduled to go out, or the campaign was archived.' })
  ctx.emit('campaign.member_added', `stump://campaigns/${campaign.id}`, { kind, member_id: id })
  return { id, kind }
}

export async function archive(ctx: ActionContext, campaign: Campaign) {
  const [, result] = await ctx.db.batch([
    ctx.db.prepare(`INSERT OR IGNORE INTO stump_campaign_archive_members(campaign_id,kind,member_id)
      SELECT campaign_id,kind,id FROM stump_campaign_members WHERE campaign_id=?`).bind(campaign.id),
    ctx.db.prepare('UPDATE stump_campaigns SET archived_at=? WHERE id=? AND archived_at IS NULL').bind(ctx.now(), campaign.id),
  ])
  if (result!.meta.changes) ctx.emit('campaign.archived', `stump://campaigns/${campaign.id}`)
  return read(ctx.db, campaign.id)
}

export const LAUNCH_STATES = ['planned', 'launched', 'cancelled'] as const
type Launch = { id: string; name: string; planned_on: string; state: typeof LAUNCH_STATES[number] }

export async function createLaunch(ctx: ActionContext, campaign: Campaign, args: Args): Promise<Launch> {
  const name = String(args.name).trim()
  if (!name) refuse('invalid_arguments', { field: 'name' })
  const date = day(args, 'planned_on')
  if (date < campaign.starts_on || date > campaign.ends_on) {
    refuse('invalid_arguments', { field: 'planned_on', reason: 'Choose a date within the campaign.' })
  }
  const row = await ctx.db.prepare(`INSERT INTO stump_campaign_launches(id,campaign_id,name,planned_on)
    SELECT ?,id,?,? FROM stump_campaigns WHERE id=? AND archived_at IS NULL RETURNING id,name,planned_on,state`)
    .bind(crypto.randomUUID(), name, date, campaign.id).first<Launch>()
  if (!row) refuse('conflict', { reason: 'This campaign is archived.' })
  ctx.emit('campaign.launch_created', `stump://campaigns/${campaign.id}`, { launch_id: row.id })
  return row
}

export async function setLaunchState(ctx: ActionContext, campaign: Campaign, args: Args): Promise<Launch> {
  const row = await ctx.db.prepare(`UPDATE stump_campaign_launches SET state=? WHERE id=? AND campaign_id=?
    AND EXISTS (SELECT 1 FROM stump_campaigns WHERE id=? AND archived_at IS NULL) RETURNING id,name,planned_on,state`)
    .bind(args.launch_state, args.launch_id, campaign.id, campaign.id).first<Launch>()
  if (!row) {
    if ((await read(ctx.db, campaign.id)).archived_at) refuse('conflict', { reason: 'This campaign is archived.' })
    refuse('not_found', { launch_id: args.launch_id })
  }
  ctx.emit('campaign.launch_state_changed', `stump://campaigns/${campaign.id}`, { launch_id: row.id, state: row.state })
  return row
}
