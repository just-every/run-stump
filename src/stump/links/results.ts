import type { ActionContext } from '../actions/types.ts'
import { extractUrls } from '../lib/text/index.ts'
import { readConnection } from '../stack/connections.ts'
import { publishedLinks } from './evidence.ts'
import { campaignLinkTags, tagOwnLinksDetailed } from './tag.ts'

/** What Stump will be able to count from a post's links once it is out, said while the draft can still change. */
export interface LinkResults {
  status: 'counted' | 'not_counted' | 'untagged'
  /** short_link: clicks on a Stump short link. vane: visits read from the connected Vane site. */
  by: Array<'short_link' | 'vane'>
  message: string
  next?: string
  /** The company links to shorten, each with the tagged destination the post would send. */
  shorten?: Array<{ original: string; destination: string }>
}

interface Draft { id: string; utm_content: string; network: string | null; campaign: string | null; text: string }

/**
 * The result a published draft's links can show, or null where nothing is out to count: no link, or only other
 * people's sites. A post cannot gain a click counter after it goes out, so the check says so beforehand.
 */
export async function linkResults(ctx: Pick<ActionContext, 'db' | 'env'>, draft: Draft): Promise<LinkResults | null> {
  if (!draft.network) return null
  const short = publishedLinks(draft.text, ctx.env.AUTH_ORIGIN, []).length > 0
  const tags = await campaignLinkTags(ctx.db, 'item', draft.id, draft.campaign)
  const { links, rules_set } = await tagOwnLinksDetailed(ctx.db, { text: draft.text, route: 'published', source: draft.network, ...tags, content: draft.utm_content })
  if (!rules_set) {
    if (!extractUrls(draft.text, { bare: false }).length) return null
    return { status: 'untagged', by: [], message: 'No company domain is on record, so links go out without tags and no visit can be traced to this post.',
      next: 'An owner or admin records the company\'s domains with stump.links.manage set_rules. Then run this check again.' }
  }
  const direct = links.filter(link => link.own && !publishedLinks(link.original, ctx.env.AUTH_ORIGIN, []).length)
  if (!short && !direct.length) return null
  const vane = await readConnection(ctx.db, 'vane')
  const by: LinkResults['by'] = [...(short ? ['short_link' as const] : []), ...(vane?.state === 'connected' && vane.stats_key_sealed ? ['vane' as const] : [])]
  if (by.length) return { status: 'counted', by, message: 'Read the result with stump.ledger.search get (traffic) after the post is out.' }
  return { status: 'not_counted', by, message: 'Stump cannot count anything from this post: its link is direct and Vane Stats is not connected. That cannot be added once the post is out.',
    next: 'To count clicks, call stump.links.manage shorten with each destination below, save the text with its short_url in place of the original (stump.drafts.revise save), and run this check again.',
    shorten: direct.map(link => ({ original: link.original, destination: /^https?:\/\//i.test(link.tagged) ? link.tagged : `https://${link.tagged}` })) }
}
