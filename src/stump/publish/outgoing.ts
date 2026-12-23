import { originalPublication } from '../ledger/entry.ts'
import { tagOwnLinks } from '../links/index.ts'
import { campaignLinkTags } from '../links/tag.ts'
import type { DueItem } from './types.ts'

/** An address in an Instagram caption or comment cannot be tapped: it goes out as written, short enough to read and type. */
export const untappable = (network: string | null) => network === 'instagram'

/**
 * An item as it leaves for its network: every part of its text, and its link
 * card, passed through the company's link tagging with route published and the
 * network as source, so only links to the company's own domains carry UTM tags
 * (STUMP-LINK-001). Checks and the send both use this text, so a limit is
 * measured on what actually goes out.
 */
export async function outgoing(db: D1Database, item: DueItem, campaign: string | null, label: string | null): Promise<DueItem> {
  if (untappable(item.network)) return item
  const campaignTags = await campaignLinkTags(db, 'item', item.id, campaign)
  const tag = (text: string) => tagOwnLinks(db, { text, route: 'published', source: item.network, ...campaignTags, content: label ?? item.id })
  const link = item.options.link
  return {
    ...item,
    text: item.text === null ? null : await tag(item.text),
    parts: item.parts ? await Promise.all(item.parts.map(tag)) : null,
    options: link ? { ...item.options, link: { ...link, url: await tag(link.url) } } : item.options,
  }
}

/** Only these networks are sent a link box, and a picture takes its place. */
export const sendsCard = (network: string | null, pictures: boolean) => !pictures && ['bluesky', 'linkedin', 'facebook'].includes(network ?? '')

/** The link box a network will show under a post, with its address as it leaves. Facebook is sent the address alone and fills the box itself. */
export async function previewCard(db: D1Database, item: { id: string; network: string | null; campaign: string | null; utm_content: string; options: DueItem['options'] }) {
  const link = item.options.link
  if (!link || !sendsCard(item.network, await db.prepare('SELECT 1 FROM stump_media WHERE item_id=? LIMIT 1').bind(item.id).first() !== null)) return null
  const url = await tagOwnLinks(db, { text: link.url, route: 'published', source: item.network!, ...await campaignLinkTags(db, 'item', item.id, item.campaign), content: item.utm_content })
  return item.network === 'facebook' ? { url } : { ...link, url }
}

/** States in which an item has left Compose for its network. */
const SENDING = new Set(['scheduled', 'posting', 'posted', 'partly_posted', 'uncertain'])

/**
 * The text an item goes out with, as Compose shows it once scheduled: the text its network
 * read back once posted (on the ledger), else its text with the company's links tagged as
 * they will leave. Only sent_text stays null while drafting or after cancellation.
 */
export async function previewText(db: D1Database, item: { id: string; state: string; network: string | null; campaign: string | null; utm_content: string; text: string }) {
  const sending = SENDING.has(item.state)
  const posted = sending && await db.prepare(`${originalPublication} AND l.item_id=? ORDER BY l.posted_at DESC LIMIT 1`)
    .bind(item.id).first<{ original: string | null }>()
  if (posted && posted.original !== null) return { sent_text: posted.original, tagged_text: posted.original }
  const campaignTags = await campaignLinkTags(db, 'item', item.id, item.campaign)
  const tagged_text = untappable(item.network) ? item.text : await tagOwnLinks(db, { text: item.text, route: 'published', source: item.network ?? '', ...campaignTags, content: item.utm_content })
  return { tagged_text, sent_text: sending ? tagged_text : null }
}
