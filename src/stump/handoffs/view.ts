// Hand-offs as both doors answer them, read in a few queries for any number:
// the venue, the person's and product's names, the draft item's flags, the draft with the
// company's own links tagged for the hand-off route (STUMP-LINK-001), and the product's own
// link tagged the same way for the person to paste, so the post joins to its signups.
import { shortContent } from './link-content.ts'
import type { ActionContext } from '../actions/types.ts'
import { checkRow, SOURCE_CHANGED } from '../drafting/items.ts'
import { HN_GUIDELINES, isHackerNews, threadOf } from '../venues/rules.ts'
import type { ReservedStep } from '../venues/delivery.ts'
import { sameLink } from './link.ts'
import type { Row } from '../drafting/records.ts'
import type { ImageSummary } from '../drafting/media.ts'
import { readPerson } from '../people/store.ts'
import { readRules, tagOwnLinks, type StoredRules } from '../links/index.ts'
import { campaignLinkTags } from '../links/tag.ts'
import { tagLinks } from '../lib/text/index.ts'
import { eligibility, type MemberRow } from '../venues/members.ts'
import { readVenue, rulesOf, type VenueRow } from '../venues/model.ts'
import { currentRuleHold } from './holds.ts'
import { HN_SUBMIT, SHOW_HN_RULES } from './show-hn.ts'
import { handoffOrRefuse, handoffRecord, historyOf, revisionFrom, type DraftRevision, type HandoffRecord, type HandoffRow } from './model.ts'

export async function records(ctx: Pick<ActionContext, 'db'>, rows: HandoffRow[]): Promise<HandoffRecord[]> {
  if (!rows.length) return []
  const ids = rows.map(row => row.id), history = await historyOf(ctx.db, ids), venues = new Map<string, VenueRow>()
  for (const row of rows) if (!venues.has(row.venue_id)) venues.set(row.venue_id, (await readVenue(ctx.db, row.venue_id))!)
  const people = new Map((await ctx.db.prepare('SELECT id,display_name FROM stump_people WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(rows.flatMap(row => [row.person_id, row.created_by]))])).all<{ id: string; display_name: string }>()).results.map(row => [row.id, row.display_name]))
  const products = new Map((await ctx.db.prepare('SELECT id,name,urls FROM stump_products WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(rows.map(row => row.product_id).filter(Boolean))])).all<{ id: string; name: string; urls: string }>()).results.map(row => [row.id, row]))
  const rules = await readRules(ctx.db)
  const items = new Map((await ctx.db.prepare('SELECT id,revision,text,flags,ai FROM stump_items WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(rows.map(row => row.item_id).filter(Boolean))).all<DraftRevision & { id: string; flags: string; ai: string | null }>()).results
    .map(row => [row.id, { revision: row.revision, text: row.text, flags: JSON.parse(row.flags) as unknown[], ai: row.ai === null ? null : JSON.parse(row.ai) as { fields_sent?: string[] } }]))
  const out: HandoffRecord[] = []
  for (const row of rows) {
    const venue = venues.get(row.venue_id)!
    const reviewed = row.answer_review_id
    const tags = await campaignLinkTags(ctx.db, 'handoff', row.id, row.campaign)
    const draft = reviewed ? row.draft_text : row.draft_text === null ? null : await tagOwnLinks(ctx.db, { text: row.draft_text, route: 'handoff', source: venue.platform ?? venue.name, ...tags, content: shortContent(row.id) }, rules)
    const product = row.product_id ? products.get(row.product_id) : undefined
    const link = row.show_hn || reviewed ? null : productLink(row, venue, product ? JSON.parse(product.urls) as string[] : [], rules, tags)
    const item = row.item_id ? items.get(row.item_id) : undefined
    // Who wrote the draft: a draft generated with the person's voice guide is in their voice; any other is the preparer's words.
    const drafted = row.draft_text === null ? null : { ai: !!item?.ai, in_voice: !!item?.ai?.fields_sent?.includes('voice'), by: { person_id: row.created_by, name: people.get(row.created_by) ?? null } }
    out.push(handoffRecord(row, venue, { person_name: people.get(row.person_id) ?? null, product_name: product?.name ?? null, history: history.get(row.id)!, flags: item?.flags ?? [], item: item ?? null, draft_text: draft, drafted, link }))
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

export async function one(ctx: Pick<ActionContext, 'db' | 'now' | 'person'>, id: string) {
  const row = await handoffOrRefuse(ctx, id)
  const [record] = await records(ctx, [row])
  const handoff = record!
  const [venue, member, person, item] = await Promise.all([
    readVenue(ctx.db, row.venue_id),
    ctx.db.prepare('SELECT * FROM stump_venue_members WHERE venue_id=? AND person_id=?').bind(row.venue_id, row.person_id).first<MemberRow>(),
    readPerson(ctx.db, row.person_id),
    row.item_id ? ctx.db.prepare(`SELECT i.*,${SOURCE_CHANGED} FROM stump_items i WHERE i.id=?`).bind(row.item_id).first<Row & DraftRevision>() : null,
  ])
  const postedRule = handoff.rules.posting
  const prepared = handoff.history.find(entry => entry.action === 'prepared')?.detail.delivery as (ReservedStep & {
    format: string; target_url: string | null; requested_account_id: string | null
  }) | undefined
  const hn = isHackerNews(handoff.venue.url)
  // The company's own channel has no rule to cite: a person posts there because Stump cannot.
  const own = venue?.kind === 'own_channel' && prepared?.rule === 'posting' && !prepared.source_url
  const memberRequirement = postedRule?.value === 'members_only' ? {
    reason: postedRule.detail ?? 'Only members can post here.', source_url: postedRule.sourced ? postedRule.source_url : null, read_at: postedRule.read_at,
  } : null
  const requirement = hn ? {
    reason: handoff.show_hn ? 'The maker writes and submits their own post and links something readers can try.' : 'The author writes and posts their own words on Hacker News.',
    source_url: handoff.show_hn ? SHOW_HN_RULES : HN_GUIDELINES, read_at: '2026-12-13',
  } : memberRequirement ?? (own || prepared?.rule !== 'posting' || handoff.venue.platform === 'linkedin' ? prepared ?? null : null)
  const target = hn && !handoff.thread_url ? HN_SUBMIT : handoff.thread_url ?? handoff.venue.url
  const now = ctx.now()
  const mayPost = row.state === 'open' && (own || !!requirement?.source_url) && !!target && person?.status === 'active' && person.role !== 'viewer'
    && (row.next_open_at === null || row.next_open_at <= now) && (row.due_at === null || now < row.due_at)
    && !!venue && eligibility(venue, row.person_id, member, now).eligible && !await currentRuleHold(ctx.db, venue, row, now)
  let checkedRevision: number | null = null
  // The connected variant remains reserved, and its words must still pass the rules for a manual delivery.
  const aim = item && venue ? threadOf(venue, { reply_to: item.reply_to as string | null, options: String(item.options) }) : null
  if (mayPost && item && revisionFrom(handoff.item_revision, row.draft_text, item) === item.revision
    && row.route === 'handoff_draft' && handoff.draft_text?.trim() && item.text === row.draft_text
    && item.person_id === row.person_id && item.venue_id === row.venue_id && item.product_id === row.product_id
    && item.format === (prepared?.format ?? 'post') && item.parts === null && ['draft', 'ready', 'held'].includes(String(item.state))
    && (item.account_id === null || item.account_id === prepared?.requested_account_id) && !item.source_changed
    && (aim === row.thread_url || !!aim && !!row.thread_url && sameLink(aim, row.thread_url))) {
    const check = await checkRow(ctx, { ...item, account_id: null, text: handoff.draft_text })
    if (check.passed) {
      const current = await ctx.db.prepare(`SELECT i.revision FROM stump_items i JOIN stump_handoffs h ON h.item_id=i.id
        WHERE i.id=? AND i.revision=? AND i.state=? AND h.id=? AND h.revision=? AND h.state='open'`)
        .bind(row.item_id, item.revision, item.state, row.id, row.revision).first<{ revision: number }>()
      checkedRevision = current?.revision ?? null
    }
  }
  const media = checkedRevision === null ? [] : (await ctx.db.prepare(`SELECT m.id,m.name,m.type,m.size,m.alt,m.sha256
    FROM stump_media m JOIN stump_items i ON i.id=m.item_id WHERE i.id=? AND i.revision=? ORDER BY m.created_at,m.rowid`)
    .bind(row.item_id, checkedRevision).all<ImageSummary>()).results
  const ownWords = !row.item_id && row.draft_text === null
  return { ...handoff, media, delivery: prepared ?? null, step: { requirement, target, account_handle: member?.handle ?? null, may_post: mayPost && (ownWords || checkedRevision !== null) }, checked_revision: checkedRevision }
}

export type HandoffDetail = Awaited<ReturnType<typeof one>>
