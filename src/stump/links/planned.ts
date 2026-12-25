import { countText, type Network } from '../lib/text/index.ts'
import { tagOwnLinks } from './tag.ts'
import type { StoredRules } from './rules.ts'

export interface TooLong { item_id: string; network: Network; scheduled_at: string | null; count: number; limit: number }
interface Planned { id: string; network: Network; text: string | null; parts: string | null; campaign: string | null; workspace: number; utm_content: string | null; scheduled_at: number | null }

/** The posts with a time that fit as they are written and are too long once these rules tag their links, the next one first. The network would refuse them at their time. */
export async function tooLongWithTags(db: D1Database, rules: StoredRules | null): Promise<TooLong[]> {
  if (!rules?.own_domains.length) return []
  const { results } = await db.prepare(`SELECT i.id,i.network,i.text,i.parts,i.campaign,i.utm_content,i.scheduled_at,
      EXISTS (SELECT 1 FROM stump_campaign_members m JOIN stump_campaigns c ON c.id=m.campaign_id WHERE m.kind='item' AND m.id=i.id AND c.utm_campaign=i.campaign) AS workspace FROM stump_items i
    WHERE i.state IN ('scheduled','held','paused') AND i.scheduled_at IS NOT NULL AND i.network IN ('x','mastodon','bluesky','linkedin')
      AND EXISTS (SELECT 1 FROM json_each(?) d WHERE instr(lower(COALESCE(i.parts,i.text)),d.value)>0) ORDER BY i.scheduled_at,i.id`).bind(JSON.stringify(rules.own_domains)).all<Planned>()
  const long: TooLong[] = []
  for (const row of results) for (const text of row.parts ? JSON.parse(row.parts) as string[] : [row.text ?? '']) {
    const tagged = countText({ network: row.network }, await tagOwnLinks(db, { text, route: 'published', source: row.network, campaign: row.campaign, replaceCampaign: !!row.workspace, content: row.utm_content ?? row.id }, rules))
    if (tagged.fits || !countText({ network: row.network }, text).fits) continue
    long.push({ item_id: row.id, network: row.network, scheduled_at: row.scheduled_at === null ? null : new Date(row.scheduled_at).toISOString(), count: tagged.count, limit: tagged.limit })
    break
  }
  return long
}
