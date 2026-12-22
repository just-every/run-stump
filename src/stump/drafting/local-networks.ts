import { captionProblems, GOOGLE_TEXT_MAX, hasPhoneNumber, INSTAGRAM_PICTURES_MAX, pictureProblems, type LocalNetwork, type Picture, type PostProblem } from '../lib/meta/index.ts'
import { countText, extractUrls } from '../lib/text/index.ts'
import type { Flag } from './records.ts'

// What Facebook, Instagram and Google Business Profile refuse, said on the draft
// rather than on the day (docs/networks.md, STUMP-DRAFT-001). The same list stops
// a hand-off to a person, who would meet the same refusal.

export const isLocalNetwork = (network: unknown): network is LocalNetwork => network === 'facebook' || network === 'instagram' || network === 'google'

/** What the network would refuse in this post, with its limit and what to do. */
export async function localProblems(db: D1Database, network: LocalNetwork, post: { id?: string; text: string | null; format: string }): Promise<PostProblem[]> {
  const text = post.text ?? '', problems: PostProblem[] = []
  const { count, limit } = network === 'google' ? { count: text.length, limit: GOOGLE_TEXT_MAX } : countText({ network }, text)
  if (count > limit) problems.push({ code: 'text_too_long', message: `The text is ${count} characters and ${NAMES[network]} takes ${limit}. Shorten it.` })
  if (network === 'instagram') problems.push(...captionProblems(text))
  if (post.format !== 'post') return problems
  const pictures = post.id ? (await db.prepare('SELECT id,name,type,size,bytes FROM stump_media WHERE item_id=? ORDER BY created_at,id').bind(post.id)
    .all<Omit<Picture, 'bytes'> & { bytes: ArrayBuffer | number[] }>()).results.map(row => ({ ...row, bytes: new Uint8Array(row.bytes) })) : []
  problems.push(...pictureProblems(network, pictures))
  if (network === 'instagram' && !pictures.length) problems.push({ code: 'picture_required', message: 'Instagram takes no post without a picture. Attach a JPEG with stump.items.media.' })
  if (network === 'instagram' && pictures.length > INSTAGRAM_PICTURES_MAX) problems.push({ code: 'pictures_too_many', message: `The post has ${pictures.length} pictures; Instagram takes ${INSTAGRAM_PICTURES_MAX}.` })
  if (network === 'google' && pictures.length > 1) problems.push({ code: 'pictures_too_many', message: `The post has ${pictures.length} pictures; Stump prepares a Google update with one.` })
  return problems
}

const NAMES: Record<LocalNetwork, string> = { facebook: 'Facebook', instagram: 'Instagram', google: 'Google Business Profile' }

/** What the network takes and its readers will not get. */
function notes(network: LocalNetwork, text: string): PostProblem[] {
  if (network === 'instagram' && extractUrls(text).length) return [{ code: 'link_not_clickable', message: 'An address in an Instagram caption cannot be tapped. Say where to find the link, such as the one in the profile.' }]
  if (network === 'google' && hasPhoneNumber(text)) return [{ code: 'phone_number', message: 'Google may turn down an update with a phone number in its text. Leave it out and choose the Call button when posting.' }]
  return []
}

/**
 * The flags a draft carries for its network. They stop a post that Stump would
 * send itself; on a draft for a person to post they are said and stop nothing here,
 * and the hand-off refuses what the network would.
 */
export async function localFlags(db: D1Database, network: LocalNetwork, post: { id?: string; text: string | null; format: string; account_id: string | null }, counted: boolean): Promise<Flag[]> {
  const problems = (await localProblems(db, network, post)).filter(problem => !counted || problem.code !== 'text_too_long')
  const flag = (blocking: boolean) => ({ code, message, media_id }: PostProblem): Flag => ({ code, blocking, network, network_rule: true, reason: message, ...(media_id ? { media_id } : {}) })
  return [...problems.map(flag(post.account_id !== null)), ...notes(network, post.text ?? '').map(flag(false))]
}
