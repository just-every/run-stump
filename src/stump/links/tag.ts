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

const tagsOf = (kind: 'item' | 'handoff') => `SELECT c.utm_campaign FROM stump_campaign_members m JOIN stump_campaigns c ON c.id=m.campaign_id WHERE m.kind='${kind}' AND m.id=?`
export const CAMPAIGN_TAGS = { item: tagsOf('item'), handoff: tagsOf('handoff') }
/** Free-form campaign tags keep the link author's existing UTM. A workspace takes precedence. */
export async function campaignLinkTags(db: D1Database, kind: 'item' | 'handoff', id: string, campaign: string | null) {
  const tags = campaign ? (await db.prepare(CAMPAIGN_TAGS[kind]).bind(id).all<{ utm_campaign: string }>()).results : []
  return { campaign: campaign ?? '', replaceCampaign: tags.some(tag => tag.utm_campaign === campaign) }
}
