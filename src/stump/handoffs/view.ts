// Hand-offs as both doors answer them, read in a few queries for any number:
// the venue, the person's and product's names, the draft item's flags, the draft with the
// company's own links tagged for the hand-off route (STUMP-LINK-001), and the product's own
// link tagged the same way for the person to paste, so the post joins to its signups.
import { shortContent } from './link-content.ts'
import type { ActionContext } from '../actions/types.ts'
import { checkRow, SOURCE_CHANGED } from '../drafting/items.ts'
import type { Row } from '../drafting/records.ts'
import type { ImageSummary } from '../drafting/media.ts'
import { readPerson } from '../people/store.ts'
import { readRules, tagOwnLinks, type StoredRules } from '../links/index.ts'
import { campaignLinkTags } from '../links/tag.ts'
import { tagLinks } from '../lib/text/index.ts'
import { eligibility, type MemberRow } from '../venues/members.ts'
import { readVenue, rulesOf, type VenueRow } from '../venues/model.ts'
import { ruleHold } from './holds.ts'
import { SHOW_HN_RULES } from './show-hn.ts'
import { handoffRecord, historyOf, type HandoffRecord, type HandoffRow } from './model.ts'

export async function records(ctx: Pick<ActionContext, 'db'>, rows: HandoffRow[]): Promise<HandoffRecord[]> {
  if (!rows.length) return []
  const ids = rows.map(row => row.id), history = await historyOf(ctx.db, ids), venues = new Map<string, VenueRow>()
  for (const row of rows) if (!venues.has(row.venue_id)) venues.set(row.venue_id, (await readVenue(ctx.db, row.venue_id))!)
  const people = new Map((await ctx.db.prepare('SELECT id,display_name FROM stump_people WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(rows.flatMap(row => [row.person_id, row.created_by]))])).all<{ id: string; display_name: string }>()).results.map(row => [row.id, row.display_name]))
  const products = new Map((await ctx.db.prepare('SELECT id,name,urls FROM stump_products WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(rows.map(row => row.product_id).filter(Boolean))])).all<{ id: string; name: string; urls: string }>()).results.map(row => [row.id, row]))
  const rules = await readRules(ctx.db)
  const items = new Map((await ctx.db.prepare('SELECT id,flags,ai FROM stump_items WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(rows.map(row => row.item_id).filter(Boolean))).all<{ id: string; flags: string; ai: string | null }>()).results
    .map(row => [row.id, { flags: JSON.parse(row.flags) as unknown[], ai: row.ai === null ? null : JSON.parse(row.ai) as { fields_sent?: string[] } }]))
  const out: HandoffRecord[] = []
  for (const row of rows) {
    const venue = venues.get(row.venue_id)!
    const tags = await campaignLinkTags(ctx.db, 'handoff', row.id, row.campaign)
    const draft = row.draft_text === null ? null : await tagOwnLinks(ctx.db, { text: row.draft_text, route: 'handoff', source: venue.platform ?? venue.name, ...tags, content: shortContent(row.id) }, rules)
    const product = row.product_id ? products.get(row.product_id) : undefined
    const link = row.show_hn ? null : productLink(row, venue, product ? JSON.parse(product.urls) as string[] : [], rules, tags)
    const item = row.item_id ? items.get(row.item_id) : undefined
    // Who wrote the draft: a draft generated with the person's voice guide is in their voice; any other is the preparer's words.
    const drafted = row.draft_text === null ? null : { ai: !!item?.ai, in_voice: !!item?.ai?.fields_sent?.includes('voice'), by: { person_id: row.created_by, name: people.get(row.created_by) ?? null } }
    out.push(handoffRecord(row, venue, { person_name: people.get(row.person_id) ?? null, product_name: product?.name ?? null, history: history.get(row.id)!, flags: item?.flags ?? [], draft_text: draft, drafted, link }))
  }
  return out
}

/**
 * The product's own page, tagged for this hand-off (utm_content its short id), for the person to
 * paste: the product's first link on a company domain, else the company's own site. None where
 * the venue does not allow links, or with no company domain to tag.
 */
function productLink(row: HandoffRow, venue: VenueRow, urls: string[], rules: StoredRules | null, tags: { campaign: string; replaceCampaign: boolean }): string | null {
  if (String(rulesOf(venue).links?.value ?? '') === 'banned' || !rules?.own_domains.length) return null
  for (const url of [...urls, `https://${rules.own_domains[0]}/`]) {
    const tagged = tagLinks(url, rules, { source: venue.platform ?? venue.name, route: 'handoff', ...tags, content: shortContent(row.id) }).links[0]
    if (tagged?.own) return tagged.tagged
  }
  return null
}

export async function one(ctx: Pick<ActionContext, 'db' | 'now'>, id: string) {
  const row = (await ctx.db.prepare('SELECT * FROM stump_handoffs WHERE id=?').bind(id).first<HandoffRow>())!
  const [record] = await records(ctx, [row])
  const handoff = record!
  const [venue, member, person, item] = await Promise.all([
    readVenue(ctx.db, row.venue_id),
    ctx.db.prepare('SELECT * FROM stump_venue_members WHERE venue_id=? AND person_id=?').bind(row.venue_id, row.person_id).first<MemberRow>(),
    readPerson(ctx.db, row.person_id),
    row.item_id ? ctx.db.prepare(`SELECT i.*,${SOURCE_CHANGED} FROM stump_items i WHERE i.id=?`).bind(row.item_id).first<Row>() : null,
  ])
  const posting = handoff.rules.posting
  const requirement = handoff.show_hn
    ? { reason: 'The maker writes and submits their own post and links something readers can try.', source_url: SHOW_HN_RULES, read_at: null }
    : posting?.value === 'members_only'
      ? { reason: posting.detail ?? 'Only members can post here.', source_url: posting.sourced ? posting.source_url : null, read_at: posting.read_at }
      : null
  const target = handoff.show_hn ? 'https://news.ycombinator.com/submit' : handoff.thread_url ?? handoff.venue.url
  const now = ctx.now()
  const mayPost = row.state === 'open' && !!requirement?.source_url && !!target && person?.status === 'active' && person.role !== 'viewer'
    && (row.next_open_at === null || row.next_open_at <= now) && (row.due_at === null || now < row.due_at)
    && !!venue && eligibility(venue, row.person_id, member, now).eligible && !ruleHold(venue, row)
  let checkedRevision: number | null = null
  // A draft changed through another door must still match the hand-off and its target.
  if (mayPost && item && row.route === 'handoff_draft' && handoff.draft_text?.trim() && item.text === row.draft_text
    && item.person_id === row.person_id && item.venue_id === row.venue_id && item.product_id === row.product_id
    && item.format === 'post' && item.account_id === null && item.parts === null && item.state === 'draft' && !item.source_changed) {
    const check = await checkRow(ctx, { ...item, text: handoff.draft_text })
    if (check.passed) {
      const current = await ctx.db.prepare(`SELECT i.revision FROM stump_items i JOIN stump_handoffs h ON h.item_id=i.id
        WHERE i.id=? AND i.revision=? AND i.state='draft' AND h.id=? AND h.revision=? AND h.state='open'`)
        .bind(row.item_id, item.revision, row.id, row.revision).first<{ revision: number }>()
      checkedRevision = current?.revision ?? null
    }
  }
  const media = checkedRevision === null ? [] : (await ctx.db.prepare(`SELECT m.id,m.name,m.type,m.size,m.alt
    FROM stump_media m JOIN stump_items i ON i.id=m.item_id WHERE i.id=? AND i.revision=? ORDER BY m.created_at,m.rowid`)
    .bind(row.item_id, checkedRevision).all<ImageSummary>()).results
  return { ...handoff, media, step: { requirement, target, account_handle: member?.handle ?? null, may_post: mayPost }, checked_revision: checkedRevision }
}

export type HandoffDetail = Awaited<ReturnType<typeof one>>
