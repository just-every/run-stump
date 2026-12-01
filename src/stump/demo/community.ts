import { SHOW_HN_RULES } from '../handoffs/show-hn.ts'
import { placeKey, priorityRank } from '../venues/model.ts'
import { RELEASE_POST } from './publishing.ts'
import { CAMPAIGN, CLAIM, CLAIM_TEXT, DAY, DISCLOSURE, FORUM, FORUM_URL, HOUR, PRODUCT, PROOF, TEAMMATE, X_ACCOUNT, type Sample } from './types.ts'

export function seedCommunity({ add, owner, now, stamp }: Sample) {
  const sourced = (value: string, source_url = FORUM_URL + '/guidelines') => ({ value, source_url, read_at: new Date(now - 2 * DAY).toISOString().slice(0, 10), sourced: true })
  const rules = JSON.stringify({ posting: sourced('members_only'), ai_text: sourced('banned'), self_promotion: sourced('allowed'), links: sourced('allowed') })
  const hn = 'https://news.ycombinator.com'
  const hnRules = JSON.stringify({ posting: sourced('members_only', SHOW_HN_RULES), ai_text: sourced('banned', `${hn}/newsguidelines.html`), links: sourced('allowed', SHOW_HN_RULES) })
  const venues = [
    { id: FORUM, name: 'Field Notes Forum', url: FORUM_URL, kind: 'forum', status: 'ready', priority: 'top', fit: 94,
      audience: 'Independent dispatchers and field-service operations leads', why: 'Members share checklists and route-planning practices.' },
    { id: 'demo-hacker-news', name: 'Hacker News', url: hn, kind: 'forum', platform: 'hn', status: 'ready', priority: 'high', fit: 78,
      audience: 'People who build and try new software', why: 'The maker can share a working demo in Show HN.', rules: hnRules },
    { id: 'demo-dispatch-roundup', name: 'The Dispatch Roundup', url: 'https://dispatch-roundup.example', kind: 'newsletter', status: 'editorial', priority: 'high', fit: 82,
      audience: 'Owners of small installation and repair firms', why: 'A monthly column on planning the working week.' },
    { id: 'demo-workshop-radio', name: 'Workshop Radio', url: 'https://workshop-radio.example', kind: 'podcast', status: 'candidate', priority: 'medium', fit: 67,
      audience: 'Crew leads and independent tradespeople', why: 'Interviews about keeping a small crew organised.' },
  ]
  for (const { fit, ...venue } of venues) {
    const { platform, rules: venueRules, ...record } = venue
    add('stump_venues', {
      ...record, ...(platform ? { platform } : {}), ...(venueRules ? { rules: venueRules } : {}), url_key: placeKey(venue.url, venue.name), priority: priorityRank(venue.priority), ...stamp,
      ...(venue.id === FORUM ? { rules, how_to_post: JSON.stringify({ thread: 'Dispatch Q&A' }),
        reader_value: 'A quick way to hand next week’s route and bookings to a cover dispatcher.' } : {}),
    })
    add('stump_venue_products', { venue_id: venue.id, product_id: PRODUCT, fit }, ['venue_id', 'product_id'])
    add('stump_venue_history', { id: venue.id + '-added', venue_id: venue.id, action: 'create', person_id: owner, at: now })
  }
  for (const [person, handle] of [[owner, 'elena_dispatch'], [TEAMMATE, 'nadia_fieldnotes']] as const) {
    add('stump_venue_members', {
      venue_id: FORUM, person_id: person, handle, joined_on: new Date(now - 21 * DAY).toISOString().slice(0, 10), created_at: now - 21 * DAY,
    }, ['venue_id', 'person_id'])
  }

  const facts = JSON.stringify([{ claim_id: CLAIM, text: CLAIM_TEXT, proof: PROOF }])
  const thread = FORUM_URL + '/threads/dispatch-qa'
  const brief = {
    venue_id: FORUM, product_id: PRODUCT, route: 'handoff_brief', own_words_required: 1,
    rules, facts, campaign: CAMPAIGN, lapse: 'next_slot', ...stamp,
  }
  add('stump_handoffs', {
    ...brief, id: 'demo-dispatch-qa', person_id: owner, state: 'open', due_at: now + HOUR,
    disclosure_line: DISCLOSURE, thread_url: thread,
    talking_points: JSON.stringify(['Answer what a cover dispatcher needs on the first day.', 'Explain which fields to export, then show how to share a copy.']),
  })
  const done = now - 2 * HOUR
  const link = thread + '#cover-sheet'
  const reply = 'Start with a single page: visit order, contact number and access notes. I work on Juniper Calendar and use its CSV export for the first pass.'
  add('stump_handoffs', {
    ...brief, id: 'demo-cover-sheet', person_id: TEAMMATE, state: 'posted', posted_at: done,
    own_words: reply, disclosure_line: DISCLOSURE, thread_url: thread, url: link,
    ledger_id: 'demo-ledger-cover-sheet', confirmation: 'person',
    created_at: done - DAY, updated_at: done,
  })
  for (const entry of [
    { id: 'demo-dispatch-qa', person: owner, state: 'open', at: now },
    { id: 'demo-cover-sheet', person: TEAMMATE, state: 'posted', at: done },
  ]) {
    add('stump_handoff_history', { id: entry.id + '-history', handoff_id: entry.id, action: entry.state === 'open' ? 'prepared' : 'posted',
      to_state: entry.state, person_id: entry.person, at: entry.at })
  }
  add('stump_ledger', {
    id: 'demo-ledger-cover-sheet', handoff_id: 'demo-cover-sheet', venue_id: FORUM, person_id: TEAMMATE, by_label: 'Nadia Flores',
    url: link, text: reply, disclosure_line: DISCLOSURE, claims: facts, product_id: PRODUCT, campaign: CAMPAIGN,
    route: 'handed_off', state: 'posted', confirmation: 'person', posted_at: done, created_at: done, updated_at: done,
  })

  const inbox = [
    { id: 'demo-inbox-tomas', author: 'tomas_reed', name: 'Tomas Reed', kind: 'reply', hours: 0.5,
      text: 'Does the CSV include the crew assigned to each visit? That would save me a second spreadsheet.' },
    { id: 'demo-inbox-leah', author: 'leah_at_work', name: 'Leah Morgan', kind: 'mention', hours: 3,
      text: 'We’ve been looking for a way to hand over tomorrow’s bookings to the cover dispatcher. Can the export be filtered by day?' },
    { id: 'demo-inbox-dev', author: 'dev_raman', name: 'Dev Raman', kind: 'quote', hours: 0.75,
      text: 'This is the sort of small improvement that makes a Friday handover easier.' },
  ]
  add('stump_inbox_cursors', {
    account_id: X_ACCOUNT, polled_at: now - HOUR / 4, polled_by: owner, reads: inbox.length, charge_micro: 5000 * inbox.length,
  }, ['account_id'])
  for (const mention of inbox) {
    const attached = mention.kind !== 'mention'
    const url = `https://social.example/${mention.author}/posts/${mention.id}`
    const occurred = now - mention.hours * HOUR
    const offer = mention.kind === 'reply' ? 'demo-orbit-tomas' : null
    add('stump_inbox_items', {
      id: mention.id, account_id: X_ACCOUNT, network: 'x', network_id: mention.id, kind: mention.kind,
      url, text: mention.text, author_handle: mention.author, author_name: mention.name, engaged_first: 1,
      occurred_at: occurred, received_at: occurred, offer_id: offer,
      ...(attached ? { parent_network_id: RELEASE_POST.networkId, parent_url: RELEASE_POST.url, parent_own: 1 } : {}),
    })
    if (offer) add('stump_stack_offers', {
      id: offer, seed: 'orbit', kind: 'engager', network: 'x', network_id: mention.id, handle: mention.author,
      display_name: mention.name, post_url: url, engagement: 'Asked about the crew field in the CSV export',
      occurred_at: occurred, created_by: owner, created_at: occurred,
    })
  }
}
