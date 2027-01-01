import { doorAnswers, type AnswerEntry, type DoorAnswer } from '../../modules/agent-door/answers.ts'
import { changeWindow, repeats, takeDown, type DuplicateMatch } from '../drafting/duplicates.ts'
import { IMAGE_MAX_BYTES } from '../drafting/image-limits.ts'

/**
 * Stump's refusal codes -> what happened and what the agent does next, added to
 * the door's table through createAgentDoor({ answers }). An entry for a door
 * code (not_found, conflict, forbidden, ...) replaces the door's so the answer
 * names the Stump record. Every refusal's own fields still travel beside the words.
 */
type Fields = Record<string, unknown> & { origin?: string }

const text = (value: unknown) => String(value ?? '')
const list = (value: unknown) => Array.isArray(value) ? value.map(item => typeof item === 'object' && item && 'code' in item ? text(item.code) : text(item)).join(', ') : text(value)
/** The record a refusal is about, from its first `<kind>_id` field: "item 5", "inbox item 7". */
function record(f: Fields, fallback = 'record') {
  const key = Object.keys(f).find(name => name.endsWith('_id') && (typeof f[name] === 'string' || typeof f[name] === 'number'))
  return key ? `${key.slice(0, -3).replace(/_/g, ' ')} ${text(f[key])}` : fallback
}
/** The record as a sentence's subject: "Item 5", else the fallback. */
const subject = (f: Fields, fallback: string) => { const named = record(f, fallback); return named[0]!.toUpperCase() + named.slice(1) }
/** A refusal's own sentence (`reason`, else a network's `message`), appended after the table's words. */
function because(f: Fields) {
  const said = typeof f.reason === 'string' && /\s/.test(f.reason) ? f.reason : typeof f.message === 'string' && /\s/.test(f.message) ? f.message : ''
  return said ? ` ${said.trim()}${/[.!?]$/.test(said.trim()) ? '' : '.'}` : ''
}
const state = (f: Fields) => f.state === undefined || f.state === null ? '' : ` (it is ${text(f.state)})`
const door = (code: keyof typeof doorAnswers, f: Fields): DoorAnswer => {
  const entry = doorAnswers[code] as AnswerEntry
  return typeof entry === 'function' ? entry({ ...f, code }) : entry
}
const reconnect = (f: Fields) => f.reconnect_url
  ? `Reconnecting is a person's step at ${text(f.reconnect_url)}; tell the person who owns the account. Carry on with other work or another connected account.`
  : 'A person reconnects it in Stump (stump.accounts.connect, action reconnect, starts it); tell them and carry on with other work or another connected account.'
const recheck = 'Revise the text with stump.drafts.revise, run stump.drafts.check until it passes, then resend.'
const pictureFix = 'Attach pictures with stump.items.media, where replaces names the media_id a new one takes the place of, and change words with stump.drafts.revise; then resend.'
const readRules = 'Read the venue\'s rules page with stump.venues.rules (action check_page), record what it says with set, giving its source_url and read date, then run stump.drafts.check again. If the rules keep posting for members, use stump.handoffs.prepare.'
/** What clears a flagged item: a venue nobody has read needs its rules, not new words. */
const clearFlags = (f: Fields) => {
  const flags = Array.isArray(f.flags) ? f.flags as Fields[] : []
  if (flags.some(flag => flag.code === 'venue_rule' && flag.unrecorded === true)) return readRules
  // An imported post that lost a picture says itself what to do; its words are fine.
  if (flags.length && flags.every(flag => flag.code === 'media_missing')) return flags.map(flag => text(flag.reason)).join(' ')
  // What the network itself would turn down names its own way out: another picture, not other words.
  const refused = flags.filter(flag => flag.network_rule === true).map(flag => text(flag.reason))
  if (refused.length) return `${refused.join(' ')} ${pictureFix}`
  const repeat = flags.find(flag => flag.code === 'near_duplicate')
  return repeat ? `${recheck}${takeDown(matchesOf(repeat), 'save this one again with stump.drafts.revise and resend')}${changeWindow(matchesOf(repeat), 'run stump.drafts.check again and resend')}` : recheck
}
const matchesOf = (found: Fields | undefined) => (Array.isArray(found?.matches) ? found.matches : []) as DuplicateMatch[]
/** What a near-duplicate repeats and when, from its flag or its hold. */
const repeated = (found: Fields | undefined) => found && Array.isArray(found.matches) && found.window_days ? ` It nearly repeats ${repeats(found.matches as DuplicateMatch[], found.window_days)}.` : ''
const repeatFlag = (f: Fields) => repeated(Array.isArray(f.flags) ? (f.flags as Fields[]).find(flag => flag.code === 'near_duplicate') : undefined)
const newConnection = 'Start a new connection with stump.accounts.connect (action start); the person who owns the account signs in at the link it returns.'

export const stumpAnswers = {
  // Door codes, worded for Stump's records.
  not_found: f => ({ message: `Stump has no ${record(f)} that this agent can see.${because(f)}`,
    next: 'Check the current id with list or get and reconcile any earlier attempt before requesting new work.' }),
  conflict: f => ({ message: `The ${record(f)} is in a state that does not allow this change${state(f)}.${because(f)} This call was refused. Check any earlier attempt separately.`,
    next: 'Read the record again to see its current state, then send a call that fits it.' }),
  forbidden: f => ({ message: `The person this agent acts for${f.role ? ` (role ${text(f.role)})` : ''} lacks the access${f.action ? ` to ${text(f.action)}` : ''}${Object.keys(f).some(key => key.endsWith('_id')) ? ` on ${record(f)}` : ''} here.${because(f)}`,
    next: 'Carry on with other work; an owner or editor does this step in Stump, or gives your sponsor the role it needs.' }),
  invalid_arguments: f => Array.isArray(f.problems) && f.action
    ? { ...door('invalid_arguments', f), message: `The arguments for action ${text(f.action)} do not fit. ${door('invalid_arguments', f).message}` }
    : f.accounts_url
    ? { message: `${text(f.reason)} Stump needs an account to send or schedule item ${text(f.item_id)}, so nothing was sent.`,
      next: `Pass account_id, from stump.desk.read (action accounts). A person connects an account at ${text(f.accounts_url)}.` }
    : typeof f.reason === 'string' && /\s/.test(f.reason)
    ? { message: `Argument ${text(f.field ?? 'value')}${f.action ? ` of ${text(f.action)}` : ''} was refused:${because(f)}`, next: door('invalid_arguments', f).next }
    : door('invalid_arguments', f),
  invalid_state: f => ({ message: `The ${record(f)} is ${text(f.state)}, and this action does not apply in that state.${because(f)} This call was refused. Check any earlier attempt separately.`,
    next: typeof f.next === 'string' ? f.next : 'Read it again with the matching get or list action and choose an action that fits its current state.' }),
  invalid_claim: f => ({ message: `The claim is invalid: ${Array.isArray(f.errors) ? f.errors.map(error => `${text((error as Fields).field)} ${text((error as Fields).code)}`).join(', ') : 'see errors'}.`,
    next: 'Check earlier attempts before correcting the fields. Use a new key only for a new authorized operation.' }),
  rate_limited: f => f.network ? {
    message: `${text(f.network)} limited Stump's requests for now${f.reset_at ? ` until ${text(f.reset_at)}` : ''}.${because(f)}`,
    next: `Try again ${f.reset_at ? `after ${text(f.reset_at)}` : 'later'}; carry on with other work meanwhile.` } : door('rate_limited', f),

  body_too_large: f => ({ message: `This request is ${f.sent_bytes === undefined ? 'larger' : `${text(f.sent_bytes)} bytes, more`} than the ${text(f.max_bytes)} bytes this app takes in one request. Nothing ran.`,
    next: `A picture holds at most ${IMAGE_MAX_BYTES} bytes before base64. Save it smaller, such as a JPEG 1080 pixels wide, and attach it again. Split other work across calls.` }),

  // Accounts and networks
  account_not_connected: f => ({ message: `Account ${text(f.account_id)} is not connected${f.state ? ` (state ${text(f.state)})` : ''}, so Stump cannot use it.${because(f)}`, next: reconnect(f) }),
  account_owned: f => ({ message: `The ${text(f.network)} account ${text(f.handle)} is already connected in Stump by ${text((f.owner as Fields | undefined)?.name ?? 'someone else')}.`,
    next: 'Use that account through its owner, or connect a different account.' }),
  not_account_owner: f => ({ message: `Only the owner of account ${text(f.account_id)} (or an editor, for a company account) can do this.`,
    next: 'Use an account the person you work for owns, or ask the account\'s owner to do this step.' }),
  app_not_set: f => ({ message: `Stump has no ${text(f.network)} app keys set, so ${text(f.network)} accounts cannot connect or be read.${because(f)}`,
    next: 'An owner or admin sets the app up once under Settings, Publishing. stump.setup.apps list gives the steps to pass on, and stump.accounts.connect list the page\'s address (apps_url). Carry on with drafts and other networks meanwhile.' }),
  network_unsupported: f => ({ message: `Stump cannot do this on ${text(f.network)}.`,
    next: 'Use an account on a network that supports it, or give the post to a person with stump.handoffs.prepare.' }),
  network_mismatch: f => ({ message: `The post is for ${text(f.item_network)}, but the account is on ${text(f.account_network)}.`,
    next: `Choose a connected ${text(f.item_network)} account and resend.` }),
  network_refused: f => ({ message: `${text(f.network)} refused the request${f.code ? ` (${text(f.code)})` : ''}.${because(f)}`,
    next: 'Check the account and content against what the network said, then try again; if it repeats, report the network\'s words to the person you work for.' }),
  network_error: f => ({ message: `${text(f.network)} did not answer the request.${because(f)}`,
    next: 'Try again later; carry on with other work meanwhile.' }),
  credits_exhausted: f => ({ message: `The ${text(f.network)} API credits for this installation are used up.${because(f)}`,
    next: 'Adding credits is a person\'s step at the network; tell the person you work for and carry on with other networks.' }),
  different_account: f => ({ message: `The account that signed in is ${text(f.handle)}, not account ${text(f.account_id)} being reconnected${f.expected ? ` (${text(f.expected)})` : ''}. Nothing changed.`,
    next: f.connected_as ? `Stump already holds the account that signed in, as ${text(f.connected_as)}. If posts wait on ${text(f.account_id)} and that is where they belong, release them, then schedule each with account_id ${text(f.connected_as)}.`
      : `The account's owner reconnects again, signed in as the original account.${f.may_name_handle ? ` If it is the same account under a new name, call reconnect again with handle set to the name it has now.` : ` Posts that wait on it stay there. To post as ${text(f.handle)} as well, connect it with start, as an account of its own.`}` }),
  choose_page: f => ({ message: `The sign-in opened ${Array.isArray(f.pages) ? f.pages.length : 'several'} ${text(f.network)} accounts, and nothing is connected yet.`,
    next: 'Ask the person you work for which one it is, then call stump.accounts.connect complete with this connection_id and that page_id within 15 minutes.' }),
  consent_used: { message: 'This connection link was already completed.', next: newConnection },
  consent_not_yours: { message: 'This connection was started by another person.', next: newConnection },
  consent_expired: { message: 'This connection link expired before it was completed.', next: newConnection },
  consent_declined: f => ({ message: `The network reported the sign-in was declined${f.error ? ` (${text(f.error)})` : ''}. Nothing connected.`, next: newConnection }),
  installation_key_missing: f => ({ message: `This installation has no key to seal secrets, so it cannot store this one.${because(f)}`,
    next: 'Setting the installation key is a deploy step for the person who runs Stump; tell them and carry on with other work.' }),
  sealing_unavailable: { message: 'This installation cannot seal the secret this call carries while it waits for approval, so the call did not run.',
    next: 'Setting the installation key is a deploy step for the person who runs Stump; tell them and carry on with other work.' },

  // Drafts and checks
  ai_failed: f => ({ message: `The AI provider${f.host ? ` at ${text(f.host)}` : ''} did not produce the draft.${because(f)}`,
    next: f.provider_code === 'ai_disabled'
      ? 'Choosing an AI provider is a person\'s step in Settings (stump.setup.ai); meanwhile write the text yourself with stump.drafts.write.'
      : 'Resend later with the same idempotency_key, or write the text yourself with stump.drafts.write.' }),
  source_unreadable: f => ({ message: `Stump could not read ${text(f.source_url)}.${because(f)}`,
    next: 'Use a public page with text, or pass the facts yourself and draft with stump.drafts.write.' }),
  checks_failed: f => ({ message: `${subject(f, 'The draft')} failed its checks: ${list(f.codes)}${Array.isArray(f.words) && f.words.length ? ` (words: ${list(f.words)})` : ''}. Nothing changed.`, next: recheck }),
  item_flagged: f => ({ message: `${subject(f, 'The post')} has an unresolved check: ${list(f.flags ?? f.flag)}.${repeatFlag(f)} Nothing was sent.`, next: clearFlags(f) }),
  variant_flagged: f => ({ message: `${subject(f, 'The variant')} has unresolved checks${Array.isArray(f.flags) && f.flags.length ? `: ${list(f.flags)}` : ''}.${repeatFlag(f)}${because(f)}`, next: clearFlags(f) }),
  variant_mismatch: f => ({ message: `This draft is not the one checked for this hand-off.${because(f)}`,
    next: 'Put right what it names, or use the draft stump.drafts.check checked for this venue and target, and resend.' }),
  variant_unavailable: f => ({ message: `${subject(f, 'The variant')} cannot be handed off${state(f)}.${because(f)}`,
    next: 'Read the item and resolve its delivery or hold first, or hand off another variant.' }),
  not_editable: f => ({ message: `The ${record(f)} can no longer be edited${state(f)}.`,
    next: 'Read its current state; write a new draft or hand-off instead of editing this one.' }),
  held: f => f.rule === 'tone_review' ? {
    message: `${subject(f, 'The draft')} is held for tone review.${because(f)}`,
    next: 'Read tone_reviews and tone_status with stump.drafts.revise get. Only a released revision can proceed. Check the current revision and any hand-off before preparing it.',
  } : ({ message: `${subject(f, 'The post')} is held${f.rule ? ` by ${text(f.rule)}` : ''} and will not publish until the hold is resolved.${f.rule === 'near_duplicate' ? repeated(f.hold as Fields) : ''}${because(f)}`,
    next: f.rule === 'near_duplicate' ? `Rewrite it with stump.drafts.revise save, which checks it again and lifts the hold once it no longer repeats.${takeDown(matchesOf(f.hold as Fields | undefined), 'save this one again')}${changeWindow(matchesOf(f.hold as Fields | undefined), 'save the same words again')}`
      : f.rule === 'self_promotion' ? 'Check the current rule with stump.venues.manage get. Leave banned promotion on hold. For a standalone post held outside a permitted thread, use stump.drafts.revise aim with the blocking flag’s venue_id and thread_url. For a community reply inspect stump.drafts.check answer_review and request decide_answer from an independent authorized reviewer or escalate to an editor in Compose.'
      : f.release ? `${f.clearance_id ? `An editor recorded its removal from ${text(f.from ?? 'Buffer')}.` : `Ask an editor to remove it from ${text(f.from ?? 'Buffer')} and choose Record removal only in Settings → Import. You cannot make that statement for them.`} Then read hold.clearance.id with stump.drafts.revise get and supply it as clearance_id to ${text((f.release as Fields).tool)} (action ${text((f.release as Fields).action)}). A draft stays a draft after that: schedule it as you meant to.`
      : 'Read the hold and fix what it names (stump.drafts.revise), or ask a person to release it; carry on with other posts.' }),
  claim_not_current: f => ({ message: `Claim ${text(f.claim_id)} is not current: it is banned, retired or due for review.`,
    next: 'Use a current claim (stump.brand.manage, action claim_list) or leave the claim out.' }),
  voice_archived: f => ({ message: `Voice ${text(f.voice_id)} is archived.`, next: 'Use an active voice (stump.brand.manage, action voice_list).' }),
  held_call_too_large: f => ({ message: `A person must approve this call, and a waiting call can carry at most ${text(f.max_bytes)} bytes of arguments. These are ${text(f.sent_bytes)} bytes. Nothing ran and nobody was asked.`,
    next: 'Send an image as a smaller copy. Send an export as gzip in base64 (stump.data.import, file.gzip), or with less history. Split any other table by rows and repeat its heading line in every part.' }),
  media_too_large: f => ({ message: `The image is ${text(f.size)} bytes, over Stump's ${text(f.limit)} byte limit.`, next: 'Resize it below the limit and attach it again.' }),
  alt_text_missing: f => ({ message: `Image ${text(f.media_id)} on item ${text(f.item_id)} has no alt text, so the post is not sent.`,
    next: 'Set the alt text with stump.items.media (action set_alt), then resend.' }),
  over_limit: f => ({ message: `The post is too long for ${text(f.network)}: ${list(f.problems)}.`, next: recheck }),
  not_publishable: f => ({ message: `The post cannot publish on ${text(f.network)}: ${list(f.problems)}.${Array.isArray(f.problems) ? f.problems.map(problem => because(problem as Fields)).join('') : ''}`,
    next: Array.isArray(f.problems) && f.problems.some(problem => text((problem as Fields).code).startsWith('picture')) ? pictureFix : recheck }),

  // Scheduling and publishing
  publishing_paused: f => ({ message: `Publishing is paused for ${f.scope === 'account' ? `account ${text(f.account_id)}` : 'this company'}. This call cannot send or schedule. Check earlier attempts separately.`,
    next: 'Read the pause with stump.calendar.pause (action state); lifting it is for the person who paused it. Keep drafting meanwhile.' }),
  not_schedulable: f => ({ message: `${subject(f, 'The post')} cannot be scheduled${state(f)}.`,
    next: f.state === 'uncertain' ? 'It may be out already. Settle it first with stump.items.schedule, action resolve, decision posted, which looks for it at the network.'
      : 'Finish the draft (stump.drafts.revise, action mark_ready) or read its current state, then schedule.' }),
  in_the_past: f => ({ message: `The time ${text(f.at)} is in the past.`, next: 'Send a future time, or leave the time out to take the next open slot.' }),
  no_open_slot: f => ({ message: `Account ${text(f.account_id)} has no open slot in its posting schedule.`,
    next: 'Schedule at an explicit time, or ask a person to add slots.' }),
  signoff_required: f => ({ message: `Revision ${text(f.revision)} of item ${text(f.item_id)} needs sign-off before it is scheduled.${because(f)}`,
    next: 'Send it for sign-off with stump.drafts.revise (action submit) and schedule it once sign-off completes; carry on with other work.' }),
  signoff_unconfigured: f => ({ message: `Account ${text(f.account_id)} has no sign-off path.${because(f)}`,
    next: 'Choose an account with a sign-off path, or ask a person to set one with stump.team.signoff.' }),
  signoff_out_of_order: f => ({ message: `Sign-off steps go in order${f.next_step ? `; the next step is ${text(f.next_step)}` : ''}, and this is not the step this person signs now.`,
    next: 'Wait for the person at the current step; send this step after theirs.' }),
  shared_limit: f => ({ message: `The shared posting limit${f.venue_id ? ` for venue ${text(f.venue_id)}` : ''} is reached${f.next_open_at ? ` until ${text(f.next_open_at)}` : ''}.`,
    next: f.next_open_at ? `Schedule at or after ${text(f.next_open_at)}, or carry on with other work.` : 'Schedule later, or carry on with other work.' }),
  not_uncertain: f => ({ message: `${subject(f, 'The post')} is not waiting on an uncertain send${state(f)}, so there is nothing to resolve.`,
    next: 'Read its current state and act on that; resolve applies only when a send\'s outcome is uncertain.' }),
  outcome_unconfirmed: f => ({ message: `The network has not confirmed whether this send went out, so its outcome stays unknown.${because(f)}`,
    next: 'Check whether the post is on the network; if it is, resolve the item as posted, otherwise wait and check again.' }),
  not_found_at_network: f => ({ message: `${text(f.network ?? 'The network')} does not show this post now. It can still appear later.${because(f)}`,
    next: f.network === 'x' || f.network === 'mastodon' ? 'While it reads uncertain, do not send it another way. A post the network took can show hours later. Look again later today and tomorrow, and ask the person you work for to look at the account. If the post is there, resolve it as posted with its url. If it is missing the next day too, resolve it with decision not_posted: it can then be scheduled again.'
      : 'Read the item again. While it reads uncertain, do not send it again: check once more later, and if the post stays missing give the item id to the person you work for.' }),
  not_resumable: f => ({ message: `${subject(f, 'The post')} cannot resume${state(f)}; only a partly posted thread resumes.`, next: 'Read its current state and act on that.' }),
  not_item_person: f => ({ message: `Item ${text(f.item_id)} belongs to a different person than the owner of account ${text(f.account_id)}.`,
    next: 'Schedule it on an account its author owns, or on a company account.' }),
  not_hold_owner: f => ({ message: `Only the hold's owner${f.owner_id ? ` (${text(f.owner_id)})` : ''} can release item ${text(f.item_id)}.`,
    next: 'Ask the hold\'s owner to release it; carry on with other posts.' }),

  // Venues and hand-offs
  route_unavailable: f => ({ message: `Stump has no usable delivery route to venue ${text(f.venue_id)}${f.account_id ? ` through account ${text(f.account_id)}` : ''}.${because(f)}`,
    next: 'Fix what it names in the venue\'s rules (stump.venues.rules), or give the post to a person with stump.handoffs.prepare.' }),
  route_closed: f => ({ message: `${text(f.venue ?? f.venue_id)} is closed to this post${f.rule ? ` (rule ${text(f.rule)})` : ''}.${because(f)}`, next: 'Choose another venue.' }),
  route_publish: f => ({ message: `${text(f.venue ?? f.venue_id)} takes posts Stump publishes, not a hand-off.${because(f)}`,
    next: 'Schedule it with stump.items.schedule instead.' }),
  venue_rule: f => ({ message: `A rule of venue ${text(f.venue_id)}${f.rule ? ` (${text(f.rule)})` : ''} holds this delivery.${because(f)}`,
    next: `Follow the rule${f.source_url ? ` at ${text(f.source_url)}` : ''} or ask a person; carry on with other venues.` }),
  venue_excluded: f => ({ message: `${text(f.name ?? f.venue_id)} is on the excluded list.${because(f)}`, next: 'Do not add it; choose another venue.' }),
  duplicate_venue: f => ({ message: `${text(f.name)} is already registered as venue ${text(f.venue_id)}.`, next: `Use venue ${text(f.venue_id)}.` }),
  handle_taken: f => ({ message: `The handle ${text(f.handle)} on venue ${text(f.venue_id)} already belongs to person ${text(f.person_id)}.`,
    next: 'Use that person\'s membership, or a different handle.' }),
  already_member: f => ({ message: `Person ${text(f.person_id)} is already a member${f.venue_id ? ` of venue ${text(f.venue_id)}` : ''}.`,
    next: 'Nothing to do; read the members to confirm.' }),
  gate_unmet: f => ({ message: `Person ${text(f.person_id)} does not yet meet the gates of ${text(f.venue ?? f.venue_id)}: ${list(f.gates)}.`,
    next: 'Choose another person or venue, or wait until they meet the gates.' }),
  person_cannot_act: f => ({ message: `${because(f).trim() || `Person ${text(f.person_id)} does not post.`}`, next: 'Hand it to an editor or owner.' }),
  delivery_reserved: f => ({ message: `${subject(f, 'This post')} is already reserved by hand-off ${text(f.handoff_id)}.`,
    next: 'Open that ID with stump.handoffs.manage get. Reconcile its status and check the saved revision before preparing anything else. Pasted text creates a separate draft.' }),
  link_not_on_venue: f => f.network === 'reddit'
    ? { message: text(f.reason), next: 'Check the reply link with the person who posted it. Do not post again.' }
    : { message: `The link ${text(f.url ?? f.thread_url ?? '')} is not on ${text(f.venue ?? f.venue_id ?? 'the venue')}.${because(f)}`,
      next: 'Send the link to the post or thread on that venue itself.' },
  link_check_failed: f => ({ message: `Stump could not check the link${f.network ? ` on ${text(f.network)}` : ''}.${because(f)}`,
    next: 'Check again later; if it keeps failing, give the person the link to confirm by hand.' }),
  link_conflict: f => f.recorded_url
    ? { message: `${f.handoff_id ? `Hand-off ${text(f.handoff_id)}` : 'This hand-off'} already has a different posted link (${text(f.recorded_url)}).${because(f)}`,
      next: 'Confirm with the person who posted which link is the post; the recorded link stays until a person corrects it.' }
    : { message: text(f.reason ?? 'This publication already has a hand-off receipt.'), next: 'Confirm which post belongs to this hand-off with the person who posted it.' },
  post_not_found: f => ({ message: `No ${text(f.network)} post was found at ${text(f.url)}.${because(f)}`, next: f.entry_id ? 'Ask the owner to open the address. If the post is gone, record it with stump.ledger.correct mark_removed. Do not post it again unasked.'
    : 'Check the link and resend with the exact post\'s address.' }),
  author_mismatch: f => ({ message: `The post at that link was written by ${text(f.author)}${f.handle ? `, not the hand-off's poster ${text(f.handle)}` : ''}.`,
    next: 'Send the link to the post the named poster wrote.' }),
  attestation_required: f => ({ message: `The poster must attest the posted words are their own${f.rule ? ` (rule ${text(f.rule)})` : ''}.${because(f)}`,
    next: 'Only the poster can attest; ask them to record the posted link with their attestation.' }),
  own_words_required: f => ({ message: `This venue needs the poster's own words${f.rule ? ` (rule ${text(f.rule)})` : ''}.${because(f)}`,
    next: 'Ask the poster to record the words they posted.' }),
  no_draft: f => ({ message: `Hand-off ${text(f.handoff_id)} carries no draft${f.rule ? ` under rule ${text(f.rule)}` : ''}: the poster writes their own words.${because(f)}`,
    next: 'Give the poster facts only; they write and post the words themselves.' }),
  disclosure_required: f => ({ message: `This hand-off needs its disclosure line${f.disclosure_line ? ` "${text(f.disclosure_line)}"` : ''} (rule ${text(f.rule ?? 'D-2')}).${because(f)}`,
    next: 'Add the disclosure line to the text and resend.' }),
  text_conflict: f => ({ message: `Entry ${text(f.entry_id)} already has the text read from the network.${because(f)}`, next: 'Leave the text as the network shows it.' }),
  handoff_not_open: f => ({ message: `Hand-off ${text(f.handoff_id)} is not open${state(f)}.${because(f)}`, next: 'Read the hand-off with stump.handoffs.manage and act on its current state.' }),
  not_open: f => ({ message: `Hand-off ${text(f.handoff_id)} is not open${state(f)}.`, next: 'Read the hand-off with stump.handoffs.manage and act on its current state.' }),
  not_held: f => ({ message: `Hand-off ${text(f.handoff_id)} is not held${state(f)}, so there is nothing to release.`, next: 'Read the hand-off and act on its current state.' }),
  rule_hold: f => ({ message: `Hand-off ${text(f.handoff_id)} is held by venue rule ${text(f.rule)}.${because(f)}`,
    next: `Follow the rule${f.source_url ? ` at ${text(f.source_url)}` : ''}; a person releases a rule hold. Carry on with other work.` }),
  owner_protected: f => ({ message: `The owner's record cannot be changed this way.${because(f)}`, next: 'Leave the owner out of this change.' }),
  person_only: f => ({ message: `${text(f.field ?? f.action)} is for a signed-in person, not an agent.${because(f)}`,
    next: f.field === 'app_password' ? 'Ask the person you work for to connect the account in Stump under Settings › Accounts, where they type the app password. Then read stump.accounts.connect list for its account id.'
      : 'Leave it out of the call (send the rest without it), and ask the person you work for to do this step in Stump.' }),
  already_posted: f => ({ message: `${text(f.from ?? 'Buffer')} already sent item ${text(f.item_id)}${f.posted_at ? ` at ${text(f.posted_at)}` : ''}, so it is not sent again.`,
    next: `Read it on the ledger (stump.ledger.search get, entry_id ${text(f.entry_id)}) and drop this copy with stump.drafts.revise discard.` }),
  confirm_source_cleared: f => ({ message: `The posts are not released until a person confirms the tool they came from no longer holds them.${because(f)}`,
    next: 'Read hold.clearance.id with stump.drafts.revise get. If missing or stale, have an editor verify removal and choose Record removal only in Settings → Import. Retry release_import with the current clearance_id.' }),
  insufficient_scope: f => f.scope === 'stump:import' ? { message: 'The owner has not allowed this agent to import (scope stump:import).',
    next: 'Ask the owner to press Allow imports beside this agent in Settings → Agents. The same token then works. An agent connected through Business needs a token that includes the scope.' } : door('insufficient_scope', f),
  import_refused: f => ({ message: `The import was refused (${text(f.cause)}).${because(f)}`,
    next: f.cause === 'plan_not_found' ? 'A later import_plan of the same source replaces a plan nobody applied. Read import_status, or plan the file again and use the new plan_id.'
      : f.cause === 'namespace_has_pending_import' ? 'An earlier import of this source is only partly written. Read its plan_id with import_status, then finish it with import_apply, or take it back with undo true.'
      : f.cause === 'import_taken_back' ? 'This import was taken back, or is being taken back. Finish that with undo true if import_status shows it, then plan the file again and apply the new plan_id.'
      : f.cause === 'import_review_required' ? 'Nothing was written. Plan the same file again with import_plan and apply the new plan_id.'
      : f.cause === 'import_superseded' ? `Take back the newer import first${f.plan_id ? ` (plan_id ${text(f.plan_id)})` : ''}, then this one.`
      : f.cause === 'owner_required' ? 'Access changed while this ran, and nothing of this call was written. Check that agents are on and that the owner still allows imports, then call again with a new idempotency_key.'
      : f.requiresNewPlan ? 'Nothing of this call was written. Take the import back with undo true, then plan the file again.'
      : 'Nothing of this call was written. Correct what the reason names, or read import_status, then call again with a new idempotency_key.' }),
  // A teammate who has not signed in yet is a wait and not a forbidden act (people/store.ts notActiveReason).
  act_refused: f => f.rule === 'D-1' && f.person_id && f.reason ? { message: `Stump writes and hands off only for people on the team who have signed in.${because(f)}`,
    next: 'Have them sign in from their invitation, or have the owner invite them, then send this again. Never put their words under another name meanwhile.' } : ({ message: `Stump does not do this${f.action ? ` (${text(f.action)})` : ''}: rule ${text(f.rule)} forbids it${f.source ? `, per ${text(f.source)}` : ''}.`,
    // X's own rule for software; a person in Compose is not bound by it.
    next: f.reason === 'x_automated_label' && f.state === 'uncertain' ? 'Without X\'s Automated label on record an agent cannot send it again. Ask the person you work for to look at the account. If the post is there, resolve it with decision posted and its url. If it is not, resolve it with decision not_posted, and they schedule it in Compose.'
      : f.reason === 'x_automated_label' ? 'X asks an account software posts from to carry its Automated label, with the operator named in the bio, and this account has none on record. Keep the post as a draft and ask the person you work for to schedule it in Compose. Or the owner sets the label at X and records it under Settings, Accounts: then you can schedule here.'
      : f.route === 'handoff' ? 'Software may not send this reply. If the thread is worth answering, a named person can post it themselves: stump.handoffs.prepare with format reply and the post as thread_url. Otherwise skip it.'
      : 'Skip it and do not try it another way; carry on with permitted work.' }),
  unknown_action: f => ({ message: `There is no action ${text(f.action)} here. Actions: ${list(f.actions)}.`, next: 'Resend with one of those actions.' }),

  // Watches, inbox, stack and team
  watch_muted: f => ({ message: `Watch ${text(f.watch_id)} is muted and sends nothing.`, next: 'Check previous polling evidence before requesting a new poll. Only unmute with permission.' }),
  poll_in_progress: f => ({ message: `Another poll of watch ${text(f.watch_id)} is running.`, next: 'Read the watch\'s findings in a minute instead of resending now.' }),
  reddit_not_a_source: f => ({ message: `Stump does not read Reddit.${because(f)}`, next: `Use ${list(f.alternatives) || 'another source'} instead.` }),
  source_required: f => ({ message: `A contact route needs ${text(f.field)}: the public page it came from and when it was read.`, next: 'Add the source address and read_at, then resend.' }),
  reply_target_not_found: f => ({ message: `The reply this answers is gone.${because(f)}`, next: 'Mark the inbox item done; carry on with other replies.' }),
  not_connected: f => ({ message: `${text(f.seed)} is not connected to Stump.${because(f)}`, next: `Connect ${text(f.seed)} with stump.stack.connect, then resend.` }),
  previous_invitation_refused: { message: 'The last invitation mail to this person could not be sent, and nothing was sent now.',
    next: 'Tell the person you work for: they look at the mail settings, cancel the invitation under Settings, Team, and invite them again. Where Team lists no invitation there is nothing to cancel, and a new one can go out seven days after the one that failed.' },
  mail_unavailable: { message: 'Stump cannot send mail right now, so the invitation was not sent.',
    next: 'Resend later; if it keeps failing, tell the person who runs Stump that mail is not set up.' },
} satisfies Record<string, AnswerEntry>

export type StumpCode = keyof typeof stumpAnswers
