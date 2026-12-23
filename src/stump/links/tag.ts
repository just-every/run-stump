import { tagLinks, type Route, type TagResult } from '../lib/text/index.ts'
import { readRules, type StoredRules } from './rules.ts'
import { shortPaths } from './short.ts'

export interface TagInput {
  /** The text of the item, before it goes out or to a person. */
  text: string
  /** published (Stump posts it) or handoff (a named member posts it by hand). */
  route: Route
  /** The network or the venue it goes to; becomes utm_source. */
  source: string
  /** The item's campaign; becomes utm_campaign. */
  campaign?: string | null
  /** Set when the item belongs to a campaign workspace. */
  replaceCampaign?: boolean
  /** Public content label for this creative. */
  content: string
}

/**
 * The text with UTM tags on every link to the company's own domains, by the
 * naming rules the company set (STUMP-LINK-001). Links to other sites are left
 * exactly as written. With no rules set there is no list of own domains, so
 * nothing is tagged.
 */
export async function tagOwnLinks(db: D1Database, input: TagInput, rules?: StoredRules | null): Promise<string> {
  return (await tagOwnLinksDetailed(db, input, rules)).text
}

/** The same tagging, with each link and whether it was changed (the rules page shows this). */
export async function tagOwnLinksDetailed(db: D1Database, input: TagInput, rules?: StoredRules | null): Promise<TagResult & { rules_set: boolean }> {
  if (rules === undefined) rules = await readRules(db)
  if (!rules) return { text: input.text, links: [], rules_set: false }
  return { ...tagLinks(input.text, rules, { source: input.source, route: input.route, campaign: input.campaign ?? '',
    replaceCampaign: input.replaceCampaign, content: input.content, shortPaths: await shortPaths(db, input.text) }), rules_set: true }
}

/** Free-form campaign tags keep the link author's existing UTM. A workspace takes precedence. */
export async function campaignLinkTags(db: D1Database, kind: 'item' | 'handoff', id: string, campaign: string | null) {
  const member = campaign && await db.prepare(`SELECT c.utm_campaign FROM stump_campaigns c
    JOIN stump_campaign_members m ON m.campaign_id=c.id
    WHERE c.utm_campaign=? AND m.kind=? AND m.id=?`).bind(campaign, kind, id).first<{ utm_campaign: string }>()
  return { campaign: campaign ?? '', replaceCampaign: !!member }
}
