import type { ActionContext } from '../actions/types.ts'
import { extractUrls } from '../lib/text/index.ts'
import { readConnection } from '../stack/connections.ts'
import { publishedLinks } from './evidence.ts'
import { readRules } from './rules.ts'
import { onlyHere } from './short.ts'
import { campaignLinkTags, tagOwnLinksDetailed } from './tag.ts'

/** What Stump will be able to count from a post's links once it is out, said while the draft can still change. */
export interface LinkResults {
  status: 'counted' | 'not_counted' | 'untagged'
  /** short_link: clicks on a Stump short link. vane: visits read from the connected Vane site. */
  by: Array<'short_link' | 'vane'>
  message: string
  next?: string
  /** This Stump's short links open only on its own computer (short.ts onlyHere). */
  warning?: string
  /** The company links to shorten, each with the tagged destination the post would send. */
  shorten?: Array<{ original: string; destination: string }>
}

interface Draft { id: string; utm_content: string; network: string | null; campaign: string | null; text: string }

/**
 * The result a published draft's links can show, or null where nothing is out to count: no link, or only other
 * people's sites. It reads the text as it will go out, the way the ledger does: only a link that carries this post's
 * own label counts for it. A post cannot gain a click counter after it goes out, so the check says so beforehand.
 */
export async function linkResults(ctx: Pick<ActionContext, 'db' | 'env'>, draft: Draft): Promise<LinkResults | null> {
  if (!draft.network) return null
  const rules = await readRules(ctx.db), origin = ctx.env.AUTH_ORIGIN, label = draft.utm_content
  if (!rules || !rules.own_domains.length && !publishedLinks(draft.text, origin, []).length) {
    if (!extractUrls(draft.text, { bare: false }).length) return null
    return { status: 'untagged', by: [], message: 'No company domain is on record, so links go out without tags and no visit can be traced to this post.',
      next: 'To count visits, an owner or admin records the company\'s domains with stump.links.manage set_rules. Every link to them then goes out with visible utm_ tags, in planned posts too, so ask the owner first.' }
  }
  if (draft.network === 'instagram' && !publishedLinks(draft.text, origin, rules.own_domains).some(ref => ref.startsWith('/s/'))) {
    if (!extractUrls(draft.text, { extraBareHosts: rules.own_domains }).length) return null
    return { status: 'not_counted', by: [], message: 'An address in an Instagram caption cannot be tapped. It goes out as you wrote it, without tags, and Stump cannot count anything from it.',
      next: 'Leave the address out, or say where to find it: the link in the profile, or a phone number.' }
  }
  const tags = await campaignLinkTags(ctx.db, 'item', draft.id, draft.campaign)
  const { text, links } = await tagOwnLinksDetailed(ctx.db, { text: draft.text, route: 'published', source: draft.network, ...tags, content: label }, rules)
  const refs = publishedLinks(text, origin, rules.own_domains)
  if (!refs.length) return null
  const codes = refs.filter(ref => ref.startsWith('/s/')).map(ref => ref.slice(3))
  const short = codes.length ? (await ctx.db.prepare('SELECT DISTINCT utm_content FROM stump_short_link_versions WHERE code IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(codes)).all<{ utm_content: string | null }>()).results.map(row => row.utm_content) : []
  // A short link older than recorded labels (null) is given the benefit of the doubt.
  const ownShort = short.some(content => content === null || content === label)
  const direct = links.filter(link => link.own && publishedLinks(link.tagged, origin, rules.own_domains)[0] === label)
  const others = [...refs.filter(ref => !ref.startsWith('/s/')), ...short].filter(content => content && content !== label)
  const shared = others.length > 0 && await ctx.db.prepare('SELECT 1 FROM stump_items WHERE id<>? AND utm_content IN (SELECT value FROM json_each(?)) LIMIT 1')
    .bind(draft.id, JSON.stringify(others)).first() !== null
  if (shared || !ownShort && !direct.length) {
    return { status: 'not_counted', by: [], message: shared ? 'A link here was made for another post, so clicks cannot be told apart between the two.'
      : 'No link here carries this post\'s own label, so nothing can be counted for it.',
      next: `Give this post its own link: call stump.links.manage preview with the page's plain address as text, route published, source ${draft.network} and content ${label}, shorten the tagged address it returns, save the text with that short_url (stump.drafts.revise save), and run this check again.` }
  }
  const vane = await readConnection(ctx.db, 'vane')
  const by: LinkResults['by'] = [...(ownShort ? ['short_link' as const] : []), ...(vane?.state === 'connected' && vane.stats_key_sealed ? ['vane' as const] : [])]
  const local = onlyHere(origin), warning = local ? { warning: local } : {}
  if (by.length) return { status: 'counted', by, message: 'Read the result with stump.ledger.search get (traffic) after the post is out.', ...(ownShort ? warning : {}) }
  return { status: 'not_counted', by, message: 'Stump cannot count anything from this post: its link is direct and Vane Stats is not connected. A click counter cannot be added once the post is out.', ...warning,
    next: `Your site's own analytics can still count its visits and signups under utm_content ${label}. To count clicks in Stump as well${local ? ', where the warning does not rule it out' : ''}, call stump.links.manage shorten with each destination below, save the text with its short_url in place of the original (stump.drafts.revise save), and run this check again.`,
    shorten: direct.map(link => ({ original: link.original, destination: /^https?:\/\//i.test(link.tagged) ? link.tagged : `https://${link.tagged}` })) }
}
