import { BLUESKY_ACCOUNT, CAMPAIGN, CLAIM, COMPANY, DAY, DISCLOSURE, HOUR, PRODUCT, PROOF, SITE, X_ACCOUNT, type Sample } from './types.ts'

export const RELEASE_POST = {
  id: 'demo-export-post', networkId: 'demo-export-announcement',
  url: 'https://social.example/juniper_demo/posts/calendar-export',
  text: 'Juniper Calendar exports bookings as CSV. Crew leads can take a copy of next week’s visits into the planning meeting. I work on Juniper Calendar.',
}

export function seedPublishing({ add, owner, now, stamp }: Sample) {
  const accounts = [
    { id: X_ACCOUNT, network: 'x', handle: 'juniper_demo', limit: 280 },
    { id: BLUESKY_ACCOUNT, network: 'bluesky', handle: 'juniper-fieldwork.example', limit: 300 },
  ]
  for (const account of accounts) {
    add('stump_accounts', {
      id: account.id, network: account.network, handle: account.handle, display_name: COMPANY + ' (sample)',
      owner_kind: 'company', connected_by: owner, connected_at: now - 12 * DAY,
      state: 'connected', post_limit: account.limit, created_at: now - 12 * DAY, updated_at: now,
    })
    add('stump_queue_slots', {
      account_id: account.id, time_zone: 'America/Denver',
      slots: JSON.stringify([{ days: ['tue', 'thu'], times: ['09:30'] }]),
      updated_by: owner, updated_at: now,
    }, ['account_id'])
  }

  const master = 'demo-export-draft'
  const text = 'Never miss a visit again. See next week’s bookings in Juniper Calendar.'
  const sources = JSON.stringify([{ url: PROOF, title: 'Export bookings' }])
  add('stump_masters', {
    id: master, person_id: owner, product_id: PRODUCT, text, account_ids: JSON.stringify(accounts.map(account => account.id)),
    sources, ...stamp,
  })
  const item = { person_id: owner, product_id: PRODUCT, format: 'post', campaign: CAMPAIGN, ...stamp }
  for (const account of accounts) {
    const id = `demo-export-draft-${account.network}`
    add('stump_items', {
      ...item, id, network: account.network, account_id: account.id, master_id: master, state: 'draft', text, sources,
      flags: JSON.stringify([{ code: 'claim_banned', blocking: true, text: 'Never miss a visit again', start: 0, end: 24,
        claim_id: 'demo-no-show-guarantee', reason: 'Reminders cannot guarantee attendance.' }]),
    })
    draftHistory({ add, owner, now }, id, text, 'draft', 'drafted')
  }
  const checklist = 'What our crew leads print before a Monday dispatch meeting: the route order, the customer contact, and one line per job.'
  add('stump_items', { ...item, id: 'demo-dispatch-draft', network: 'bluesky', account_id: BLUESKY_ACCOUNT, state: 'draft', text: checklist })
  draftHistory({ add, owner, now }, 'demo-dispatch-draft', checklist, 'draft', 'drafted')

  const imported = 'demo-buffer-reminder'
  const reminder = 'A printable schedule for the days a crew lead is away from a screen.'
  add('stump_items', {
    ...item, id: imported, network: 'bluesky', account_id: BLUESKY_ACCOUNT, state: 'paused',
    text: reminder, scheduled_at: now, time_zone: 'America/Denver',
    options: JSON.stringify({ imported_from: 'buffer', buffer_update_id: 'demo-crew-reminder' }),
    hold: JSON.stringify({ owner_id: owner, reason: 'Imported from Buffer. Clear it from Buffer’s queue before releasing it here.', next_attempt_at: null, kind: 'import' }),
  })
  draftHistory({ add, owner, now }, imported, reminder, 'paused', 'imported from Buffer')

  const posted = now - HOUR
  add('stump_items', {
    ...item, id: RELEASE_POST.id, network: 'x', account_id: X_ACCOUNT, state: 'posted', text: RELEASE_POST.text,
    posted_at: posted, url: RELEASE_POST.url, network_id: RELEASE_POST.networkId, claims_used: JSON.stringify([CLAIM]),
    created_at: posted, updated_at: posted,
  })
  draftHistory({ add, owner, now: posted }, RELEASE_POST.id, RELEASE_POST.text, 'posted', 'posted')
  add('stump_item_parts', {
    item_id: RELEASE_POST.id, account_id: X_ACCOUNT, part: 0, network_id: RELEASE_POST.networkId,
    url: RELEASE_POST.url, text: RELEASE_POST.text, posted_at: posted,
  }, ['item_id', 'account_id', 'part'])
  add('stump_ledger', {
    id: 'demo-ledger-export', item_id: RELEASE_POST.id, network: 'x', account_id: X_ACCOUNT, person_id: owner,
    by_label: 'Elena Park', text: RELEASE_POST.text, url: RELEASE_POST.url, network_id: RELEASE_POST.networkId,
    product_id: PRODUCT, campaign: CAMPAIGN, route: 'published', state: 'posted', confirmation: 'network',
    claims: JSON.stringify([{ claim_id: CLAIM, proof: PROOF }]), revision: 1, posted_at: posted, charge_usd: 0.015,
    created_at: posted, updated_at: posted,
  })
  add('stump_ledger', {
    id: 'demo-ledger-export-faq', network: 'bluesky', account_id: BLUESKY_ACCOUNT, person_id: owner,
    by_label: 'Elena Park', text: `Planning the week offline? Here’s the export guide. ${DISCLOSURE} ${SITE}/docs/export-bookings`,
    url: 'https://social.example/juniper-fieldwork/posts/export-guide', network_id: 'demo-export-faq',
    product_id: PRODUCT, campaign: CAMPAIGN, route: 'published', state: 'posted', confirmation: 'network',
    disclosure_line: DISCLOSURE, posted_at: now - 3 * DAY, created_at: now - 3 * DAY, updated_at: now - 3 * DAY,
  })
}

function draftHistory({ add, owner, now }: Pick<Sample, 'add' | 'owner' | 'now'>, id: string, text: string, state: string, reason: string) {
  add('stump_item_revisions', { item_id: id, revision: 1, text, saved_by: owner, at: now }, ['item_id', 'revision'])
  add('stump_item_history', { id: id + '-history', item_id: id, to_state: state, person_id: owner, reason, at: now })
}
