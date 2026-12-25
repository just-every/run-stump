// The owner's first yes to what agents send to the public (Base modules/agent-door/ADOPTING.md,
// "Ask before the first customer send"): the kinds of send, which one a post is, and the words it
// sends. Where company policy does not name sends outside the company, the first of a kind waits for
// the owner, who may answer for that one or for all later ones.
import type { ActionContext } from '../actions/types.ts'
import { shownHandle } from '../accounts/handle.ts'
import type { AccountRow } from '../accounts/store.ts'
import { KNOWN_REPLY } from './dispatch.ts'
import { readers } from './evidence.ts'
import type { FullItemRow } from './items.ts'
import { textsOf } from './parts.ts'
import { readOnce } from './read-once.ts'
import type { DueItem } from './types.ts'

export const POST = 'stump.post', COMMENT = 'stump.comment', REPLY = 'stump.reply'
export const REPLY_WORDS = { [REPLY]: 'Agents may answer people who wrote to your connected accounts first, in public, once for each message.' }
export const SEND_WORDS = {
  [POST]: 'Agents may schedule and publish posts on your connected accounts.',
  [COMMENT]: 'Agents may answer other people\'s posts from your connected accounts, also where that person did not write to you first.',
  ...REPLY_WORDS,
}

/** For the description of each tool that sends: when a send waits for the owner, and when it does not. */
export const FIRST_YES = 'An agent\'s first post, reply or comment waits for the owner\'s yes and does not go out before it. It does not wait where a policy rule that names external lets it go, after the owner\'s lasting yes to that kind, or for a revision the owner signed off. A yes to one send does not cover the next one, and a policy that asks each time still asks. _meta com.runeditrun/standing says which kinds wait for you now.'

/** The revision, and the account it goes out on, that the owner, signed in, signed off: scheduling it carries out that yes. */
const OWNER_SIGNED = `SELECT r.revision,r.account_id FROM stump_item_signoff r
  JOIN stump_signoff_paths path ON path.id=r.path_id AND path.account_id=r.account_id AND r.next_step>json_array_length(path.steps)
  JOIN stump_item_history signed ON signed.item_id=r.item_id AND signed.agent_id IS NULL AND signed.reason LIKE 'signed off revision '||r.revision||', step %'
  JOIN stump_people p ON p.id=signed.person_id AND p.role='owner' AND p.status='active'
  WHERE r.item_id=? AND r.comment IS NULL
    AND signed.at>=(SELECT max(at) FROM stump_item_history WHERE item_id=r.item_id AND reason='submitted revision '||r.revision||' for sign-off')`
const KNOWN = `SELECT ${KNOWN_REPLY('i')} AS known FROM stump_items i WHERE i.id=?`

/** The kind of send these posts are together, or null when the owner already signed off every one. The least familiar decides. */
export async function sendKind(ctx: ActionContext, posts: Array<{ item: Pick<FullItemRow, 'id' | 'revision' | 'reply_to'>; account_id: string | null }>): Promise<string | null> {
  const kinds = new Set<string>(), look = readOnce(ctx.db), replies = posts.filter(({ item }) => item.reply_to).map(({ item }) => item.id)
  await Promise.all([look.together(OWNER_SIGNED, 'r.item_id', posts.map(({ item }) => item.id)), replies.length && look.together(KNOWN, 'i.id', replies)])
  for (const { item, account_id } of posts) {
    // One more post of a kind already found changes nothing.
    if (!item.reply_to && kinds.has(POST)) continue
    const signed = await look.prepare(OWNER_SIGNED).bind(item.id).first<{ revision: number; account_id: string }>()
    if (signed?.revision === item.revision && signed.account_id === account_id) continue
    const engaged = item.reply_to && (await look.prepare(KNOWN).bind(item.id).first<{ known: number }>())?.known
    kinds.add(!item.reply_to ? POST : engaged ? REPLY : COMMENT)
  }
  return [COMMENT, REPLY, POST].find(kind => kinds.has(kind)) ?? null
}

export interface Outgoing { account: Pick<AccountRow, 'network' | 'handle'>; due: Pick<DueItem, 'format' | 'text' | 'parts' | 'options'>; /** When it goes out, unless that is on the yes. */ when?: string }

/** What goes out and from where, for the approval's first lines: the post itself in full, or each post under its account and time. */
export function outgoingWords(posts: Outgoing[]): { text?: string; recipients?: string[] } {
  if (!posts.length) return {}
  const words = posts.map(({ due }) => textsOf(due).join('\n\n')), from = posts.map(({ account }) => `${account.network} ${shownHandle(account)}`)
  const recipients = [...new Set(posts.map(({ account, due }, index) => `${readers(account.network, due.options)}, on ${from[index]}`))]
  // A picture may go out without a word; the approval's own line then says so and describes the picture.
  if (posts.length === 1 && !words[0]) return { recipients }
  return { text: posts.length === 1 ? words[0]! : words.map((text, index) => `${from[index]}${posts[index]!.when ? `, ${posts[index]!.when}` : ''}:\n${text}`).join('\n\n'), recipients }
}
