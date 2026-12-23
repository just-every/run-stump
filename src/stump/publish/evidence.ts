import type { ApprovalSummary } from '../../modules/agent-door/index.ts'
import type { AccountRow } from '../accounts/store.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { publishedLinks } from '../links/evidence.ts'
import { sendsCard } from './outgoing.ts'
import { textsOf } from './parts.ts'
import type { DueItem } from './types.ts'

// What an approver approves when a publication waits for them (STUMP-SURFACE-009,
// BASE-AGENT-007): the words that go out, the item's revision, and a digest of
// everything sent with them. The approval's summary carries one line per post,
// so any change to the text, the reply target, the options or the media before
// the approval runs changes the summary, and the approval asks again.

const enc = new TextEncoder()
const hex = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
const EXCERPT = 120

/** Who will see a post: everyone, unless a draft for a server that speaks Mastodon's API chose otherwise. */
export function readers(network: string, { visibility }: DueItem['options']) {
  if (network !== 'mastodon') return 'Everyone'
  return visibility === 'unlisted' ? 'Everyone with the link or who follows the account' : visibility === 'private' || visibility === 'followers' ? 'Followers only' : 'Everyone'
}

/** A page's own words on one line, saying so where they are cut. */
const oneLine = (said: string) => { const words = said.replace(/\s+/g, ' ').trim(); return words.length > 300 ? `${words.slice(0, 300)}…` : words }

/** A poll as its network is asked for it: its answers, how long it takes votes, and whether a reader may pick several. */
function pollWords(network: string, { options, duration_minutes, expires_in, multiple }: NonNullable<DueItem['options']['poll']>) {
  const set = network === 'mastodon' ? expires_in ?? (duration_minutes ?? 1440) * 60 : (duration_minutes ?? Math.round((expires_in ?? 86_400) / 60)) * 60
  const [size, unit] = ([[86_400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']] as const).find(([seconds]) => set % seconds === 0) ?? [1, 'second']
  return `poll: ${options.join(' | ')}, open for ${set / size} ${unit}${set === size ? '' : 's'}${multiple && network === 'mastodon' ? ', several answers allowed' : ''}`
}

/** One planned post as the approval shows and binds it. */
async function approvalDetails(item: { id: string; revision: number }, accountId: string, due: DueItem) {
  const media = await Promise.all(due.media.map(async file => ({ id: file.id, sha256: await hex(file.bytes), alt: file.alt ?? null })))
  const content = await hex(enc.encode(JSON.stringify({ account_id: accountId, format: due.format, text: due.text, parts: due.parts, reply_to: due.reply_to, options: due.options, media })))
  const words = textsOf(due).join(' / ').replace(/\s+/g, ' ').trim()
  const excerpt = words.length > EXCERPT ? `${words.slice(0, EXCERPT - 1)}…` : words
  const images = media.length ? ` with ${media.length === 1 ? 'one image' : `${media.length} images`}` : ''
  const linked = textsOf(due).length, thread = due.format === 'thread' && linked > 1 ? ` as a thread of ${linked} linked posts` : ''
  const { poll, link, content_warning } = due.options, seenBy = readers(due.network, due.options)
  const beside = [...(due.reply_to ? [`answers ${due.reply_to.url}`] : []), ...(poll ? [['mastodon', 'x'].includes(due.network) ? pollWords(due.network, poll) : `the poll is left out: Stump sends none to ${due.network}`] : []),
    // Facebook is sent the address alone and writes the card itself; the others show the words sent with it.
    ...(link && sendsCard(due.network, media.length > 0) ? [`link card to ${link.url}${due.network === 'facebook' ? '' : [link.title, link.description].filter((said): said is string => !!said).map(said => `, "${oneLine(said)}"`).join('')}`] : []),
    ...(content_warning ? [due.network === 'mastodon' ? `content warning: ${content_warning}` : `the content warning is left out: Stump sends none to ${due.network}`] : []), ...(seenBy === 'Everyone' ? [] : [`seen by ${seenBy.toLowerCase()}`]), ...media.map(file => file.alt ? `image described as "${file.alt}"` : 'image without a description')]
  return { content, post: [`${excerpt ? `"${excerpt}"` : 'No words'}${thread}${images} (item ${item.id}, revision ${item.revision}, content ${content.slice(0, 16)})`, ...beside].join(' · ') }
}

/** The post as the approval shows it, with everything that goes out beside its words and where each of the company's short links leads now. */
export async function approvalLine(ctx: Pick<ActionContext, 'db' | 'env'>, item: { id: string; revision: number }, accountId: string, due: DueItem): Promise<string> {
  return [(await approvalDetails(item, accountId, due)).post, ...await destinations(ctx.db, ctx.env.AUTH_ORIGIN, due)].join(' · ')
}

/**
 * A yes covers the posts it was shown, at their revisions. What runs was read again since, so a post
 * saved in between is asked for again; commit then holds the write to the revision compared here.
 */
export async function asApproved(ctx: ActionContext, now: () => Promise<ApprovalSummary>) {
  if (!ctx.approved) return
  const said = await now(), posts = ({ target, items }: Readonly<ApprovalSummary>) => JSON.stringify([target, items])
  if (posts(said) !== posts(ctx.approved)) refuse('approval_evidence_changed')
}

/** Bind a local short URL to the current redirect revision, including a
 * change back to an earlier destination. Reading this never counts a hit. */
export async function destinations(db: D1Database, origin: string, due: Pick<DueItem, 'format' | 'text' | 'parts' | 'options'>) {
  const refs = publishedLinks([...textsOf(due), due.options.link?.url].join('\n'), origin, [])
  return Promise.all(refs.map(async path => {
    const current = await db.prepare('SELECT revision,destination FROM stump_short_link_versions WHERE code=? ORDER BY revision DESC LIMIT 1')
      .bind(path.slice(3)).first<{ revision: number; destination: string }>()
    return current ? `${path} v${current.revision} → ${current.destination}` : `${path} missing`
  }))
}

export async function deliveryEvidence(db: D1Database, origin: string, account: AccountRow, due: DueItem) {
  const { post, content } = await approvalDetails(due, account.id, due)
  const links = await destinations(db, origin, due)
  const evidence = await hex(enc.encode(JSON.stringify([account.network, account.handle, account.network_user_id, due.id, due.revision, content, links])))
  return { post, links, evidence }
}
