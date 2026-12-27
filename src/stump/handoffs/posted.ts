// stump.handoffs.check_link record: the named person (or their agent) records
// the posted link; Stump checks it is on the venue, confirms the post through the
// network where docs/networks.md lists a check, writes the ledger entry and marks
// the hand-off posted (STUMP-HANDOFF-001.5, .8, STUMP-HANDOFF-002, D-5, D-8).
import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { recordHandedOff } from '../ledger/record.ts'
import { annotateLedgerEntry } from '../stack/index.ts'
import { campaignLinkTags } from '../links/tag.ts'
import { tagOwnLinks } from '../links/index.ts'
import { shortContent } from './link-content.ts'
import { memberOf } from '../venues/members.ts'
import { rulesOf, venueOrRefuse, type VenueRow } from '../venues/model.ts'
import { recordedDisclosure } from './disclosure.ts'
import { attestPostedText } from './ledger.ts'
import { authorMatches, checkLink, methodFor, notOnVenueReason, onDestination, parseLink, replyMatches, sameLink, type Checked } from './link.ts'
import { hnItemUrl } from '../lib/discovery/hn.ts'
import { showHnWatch } from '../watches/show-hn.ts'
import { isShowHnTitle, matchesShowHnDemo } from './show-hn.ts'
import { handoffOrRefuse, move, readHandoff, revisionFor, showHnOf, type HandoffRow, type Hold } from './model.ts'
import { refreshed } from './refresh.ts'

export const TOOL = 'stump.handoffs.check_link'

/** A link fetch to check the post is a call outside the company, to the venue (STUMP-SURFACE-002); a person-confirmed link reaches nobody. */
export async function linkClasses(args: Args, ctx: ActionContext) {
  const row = await handoffOrRefuse(ctx, args.handoff_id)
  const venue = await venueOrRefuse(ctx.db, row.venue_id)
  const link = parseLink(String(args.url))
  const method = row.state === 'posted' ? null : methodFor(venue, link)
  return method && method.method !== 'person'
    ? [{ class: 'external' as const, facts: { measure: 1, counterparty: 'known' as const, provider: venue.name } }]
    : [{ class: 'standard' as const, facts: { measure: 1 } }]
}

const answer = (row: Pick<HandoffRow, 'state' | 'confirmation' | 'ledger_id' | 'url'>, extra: Record<string, unknown> = {}) =>
  ({ state: row.state, confirmation: row.confirmation, ledger_id: row.ledger_id, url: row.url, ...extra })

/** Only the named person, or an agent acting for them, records the post (STUMP-HANDOFF-001.8). */
function named(ctx: ActionContext, row: HandoffRow) {
  if (ctx.person.id !== row.person_id) refuse('forbidden', { action: 'record', handoff_id: row.id, person_id: row.person_id, reason: 'Only the named person, or their agent, records the post.' })
}
/** An agent records for its person but never attests or supplies that person's own words (D-1, D-3, D-8). */
async function agentLimits(ctx: ActionContext, row: HandoffRow, venue: VenueRow, args: Args) {
  if (!ctx.agent) return
  if (row.attestation_required === 1) await refuseAct(ctx, TOOL, 'record', { rule: 'D-8', source: 'STUMP-HANDOFF-001' }, { handoff_id: row.id, reason: 'The person attests their own words; an agent cannot.' })
  if (args.own_words !== undefined || args.attest_own_words !== undefined) {
    const rule = rulesOf(venue).ai_text
    await refuseAct(ctx, TOOL, 'record', row.route === 'handoff_brief' ? { rule: 'D-3', source: rule?.source_url ?? 'STUMP-VENUE-002' } : { rule: 'D-1', source: 'STUMP-TRUTH-001' },
      { handoff_id: row.id, field: args.own_words !== undefined ? 'own_words' : 'attest_own_words', reason: 'A person\'s own words come from that person, not their agent.' })
  }
}

function repeated(row: HandoffRow, link: URL) {
  if (row.state !== 'posted' || !row.url) return false
  if (sameLink(row.url, link.href)) return true
  refuse('link_conflict', { handoff_id: row.id, recorded_url: row.url, url: link.href, reason: 'This hand-off already has a posted link. Which is the post?' })
}

export async function record(args: Args, ctx: ActionContext) {
  const actor = { db: ctx.db, person: ctx.person, agent: ctx.agent, now: ctx.now }
  const read = await handoffOrRefuse(ctx, args.handoff_id)
  named(ctx, read)
  const [row] = await refreshed(actor, [read])
  const venue = await venueOrRefuse(ctx.db, row!.venue_id), link = parseLink(String(args.url))
  named(ctx, row!)
  const showHn = showHnOf(row!)
  await agentLimits(ctx, row!, venue, args)
  const ownWords = typeof args.own_words === 'string' && args.own_words.trim() ? args.own_words : null
  const attested = args.attest_own_words === true
  if (repeated(row!, link)) {
    const added = ownWords !== null && await attestPostedText(ctx, row!, ownWords, attested)
    return answer(row!, added ? { text_updated: true } : { repeated: true })
  }
  const late = row!.state !== 'open' && args.late_evidence === true && ['expired', 'skipped', 'held'].includes(row!.state)
  if (row!.state !== 'open' && !late) {
    const hold = row!.hold ? JSON.parse(row!.hold) as Hold : null
    refuse('handoff_not_open', { handoff_id: row!.id, state: row!.state, ...(hold ? { rule: hold.rule, reason: hold.reason, source_url: hold.source_url, ...(hold.matches ? { matches: hold.matches, window_days: hold.window_days, change_window: hold.change_window } : {}) } : {}), ...(row!.state === 'join_first' ? { join_steps: JSON.parse(row!.join_steps) } : {}) })
  }
  const thread = row!.thread_url ? parseLink(row!.thread_url) : null
  if (!onDestination(venue, link, thread)) {
    if (thread && methodFor(venue, thread).network === 'reddit') {
      refuse('link_not_on_venue', { handoff_id: row!.id, venue_id: venue.id, venue: venue.name, url: link.href, network: 'reddit',
        reason: `Paste the permalink to your own reply in the assigned thread on ${venue.name}. The submission and the comment you answered do not count.` })
    }
    refuse('link_not_on_venue', { handoff_id: row!.id, venue_id: venue.id, venue: venue.name, url: link.href,
      reason: thread ? `Paste the post in the hand-off's destination on ${venue.name}.` : notOnVenueReason(venue, link) })
  }
  // D-8: the person attests their words are their own.
  if (row!.attestation_required === 1 && !attested) refuse('attestation_required', { handoff_id: row!.id, rule: 'D-8', reason: 'Attest that the words you posted are your own.' })
  // D-2: words that name the product say how the person is connected before they are recorded as posted, checked before any request.
  if (ownWords !== null) await recordedDisclosure(ctx.db, row!, ownWords, 'own_words', methodFor(venue, link).network, ctx.now())

  const checked: Checked = await checkLink(ctx.env, venue, link)
  if (late && checked.confirmation === 'person' && ctx.agent) {
    refuse('attestation_required', { reason: 'The poster must supply the late link when the network cannot verify it.' })
  }
  if (checked.confirmation === 'network') {
    const member = (await memberOf(ctx.db, venue.id, row!.person_id)).member
    if (!member || !await authorMatches(ctx.env, checked, member.handle, link.hostname)) {
      // The network names the author in its own words: anything but a handle or an id is a stranger's sentence, and is left out.
      const named = checked.author_handle ?? checked.author, author = named !== null && /^[^\s<>]{1,120}$/u.test(named) ? named : 'another account'
      refuse('author_mismatch', { handoff_id: row!.id, network: checked.network, author, ...(checked.author_handle ? { author_did: checked.author } : {}), handle: member?.handle ?? null,
        reason: `The post's author is not ${member?.handle ?? 'the person'} on ${venue.name}.` })
    }
  }
  if (thread && !showHn && !await replyMatches(ctx.env, checked, thread)) {
    refuse('link_not_on_venue', { handoff_id: row!.id, venue_id: venue.id, thread_url: thread.href, url: link.href,
      reason: `The network did not identify the post as a reply in the hand-off's destination on ${venue.name}.` })
  }
  if (!showHn && checked.method === 'hn' && !thread && !checked.hn_story) {
    refuse('link_not_on_venue', { handoff_id: row!.id, reason: 'Provide the link to the Hacker News submission.' })
  }
  const story = showHn ? checked.hn_story : undefined
  if (showHn) {
    if (!story || !isShowHnTitle(story.title) || !checked.network_id) {
      refuse('post_not_found', { network: 'hn', url: link.href, reason: 'Paste the link to your submitted Show HN story.' })
    }
    if (!matchesShowHnDemo(showHn.demo_url, story.links)) {
      refuse('post_not_found', { network: 'hn', url: link.href, reason: 'That Show HN story does not link to the demo in this brief.' })
    }
  }
  const postedUrl = showHn ? hnItemUrl(checked.network_id!) : link.href
  const postedText = story ? [story.title, story.body].filter(Boolean).join('\n\n') : checked.text
  // Check the observed text when available, and keep the prepared draft's disclosure check for link-only receipts.
  if (postedText !== null) await recordedDisclosure(ctx.db, row!, postedText, 'url', checked.network, ctx.now())
  else if (ownWords === null && row!.draft_text !== null) await recordedDisclosure(ctx.db, row!, row!.draft_text, 'draft_text', checked.network, ctx.now())
  // D-8 needs the poster's own words. Other link-only receipts can leave the text unknown.
  if (row!.attestation_required && postedText === null && ownWords === null) {
    refuse('own_words_required', { handoff_id: row!.id, rule: row!.route === 'handoff_brief' ? 'ai_text' : 'own_words', source_url: rulesOf(venue).ai_text?.source_url ?? null, reason: 'Paste the words you posted.' })
  }
  const now = ctx.now(), ledgerId = crypto.randomUUID(), postedAt = checked.posted_at ?? (late ? null : now)
  const preparer = row!.agent ? JSON.parse(row!.agent) as { id: string; name: string } : null
  const recorder = ctx.agent ? { id: ctx.agent.id, name: ctx.agent.name } : null
  const item = row!.item_id ? await ctx.db.prepare('SELECT revision,claims_used,text FROM stump_items WHERE id=?')
    .bind(row!.item_id).first<{ revision: number; claims_used: string; text: string | null }>() : null
  const pinned = row!.item_id ? await revisionFor(ctx.db, row!.id) : null
  const preparedItem = item?.text === row!.draft_text && (pinned === null || pinned === item.revision) ? item : null
  const text = postedText ?? ownWords
  const preparedText = row!.draft_text === null ? null : await tagOwnLinks(ctx.db, {
    text: row!.draft_text, route: 'handoff', source: venue.platform ?? venue.name,
    ...await campaignLinkTags(ctx.db, 'handoff', row!.id, row!.campaign), content: shortContent(row!.id),
  })
  const { statements: entries, prior } = await recordHandedOff(ctx.db, {
    handoff_id: row!.id, item_id: row!.item_id, venue_id: venue.id, network: checked.network, network_id: checked.network_id, url: postedUrl,
    person_id: row!.person_id, agent: preparer ?? recorder, text, disclosure_line: row!.disclosure_line,
    claims: preparedItem ? JSON.parse(preparedItem.claims_used) as string[] : (JSON.parse(row!.facts) as Array<{ claim_id: string }>).map(fact => fact.claim_id),
    product_id: row!.product_id, campaign: row!.campaign, confirmation: checked.confirmation, posted_at: postedAt, handoff_state: row!.state,
    proof: {
      prepared: { text: preparedText, handoff_revision: row!.revision, item_revision: pinned ?? preparedItem?.revision ?? null, person_id: row!.created_by, agent: preparer },
      link: { person_id: ctx.person.id, agent: recorder, network_author: checked.author, ...(late ? { recorded_after: row!.state } : {}), network_posted_at: checked.posted_at === null ? null : new Date(checked.posted_at).toISOString() },
      text: { source: postedText !== null ? 'network' : ownWords !== null ? 'person' : 'unknown', person_id: attested || (postedText === null && ownWords !== null) ? ctx.person.id : null,
        ...(attested ? { own_words_attested: true } : {}) },
    },
  }, ledgerId, now)
  const result = await ctx.db.batch([
    ...entries,
    ...move(actor, row!, 'posted', late ? 'late_receipt' : 'posted', { url: postedUrl, ledger_id: ledgerId, confirmation: checked.confirmation, posted_at: postedAt,
      own_words: postedText === null || postedText === ownWords ? ownWords : null, attested_at: attested ? now : null, hold: late ? row!.hold : null },
    { url: postedUrl, confirmation: checked.confirmation, network: checked.network, ledger_id: ledgerId }, { receiptId: ledgerId }),
    ...(story ? [showHnWatch(ctx.db, { id: checked.network_id!, title: story.title, productId: row!.product_id,
      personId: row!.person_id, handoffId: row!.id, ledgerId, now })] : []),
  ])
  if (!result[entries.length]!.meta.changes) {
    const current = await readHandoff(ctx.db, row!.id)
    if (current) {
      named(ctx, current)
      if (repeated(current, link) && (ownWords === null || (checked.network === 'reddit' && current.own_words === ownWords))) {
        return answer(current, { repeated: true })
      }
    }
    if ((checked.network_id || checked.network === 'reddit') && await prior.first()) {
      refuse('link_conflict', { handoff_id: row!.id, reason: checked.network === 'reddit'
        ? 'Another hand-off already records this reply. Check which reply belongs to this brief.'
        : 'This publication already has a hand-off receipt.' })
    }
    refuse('revision_conflict', { handoff_id: row!.id })
  }
  ctx.emit('handoff.posted', `stump://handoffs/${row!.id}`, { ledger_id: ledgerId })
  // Each post is annotated in Vane; with Vane not connected the annotation waits as an offer.
  const annotation = await annotateLedgerEntry(ctx.env, ledgerId, ctx.person.id, now)
  return { state: 'posted' as const, confirmation: checked.confirmation, ledger_id: ledgerId, url: postedUrl, network: checked.network, annotation: annotation.status }
}
