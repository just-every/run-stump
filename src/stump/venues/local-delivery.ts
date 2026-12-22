import { refuse } from '../actions/refusals.ts'
import { localProblems } from '../drafting/local-networks.ts'
import { META_ACCESS_SOURCE, type LocalNetwork } from '../lib/meta/index.ts'
import type { Delivery, ReservedStep } from './delivery.ts'
import type { VenueRow } from './model.ts'

// A post for a Facebook Page, an Instagram account or a Google Business Profile
// that no connection of Stump's reaches. A person puts it there from the brief
// (STUMP-HANDOFF-001) and it counts as posted when they say where it stands.

/** Read 22 Dec 2026, as docs/networks.md records. */
const READ_AT = '2026-12-22'
const GOOGLE_ACCESS = 'https://developers.google.com/my-business/content/prereqs'

const why = (network: LocalNetwork, venue: VenueRow) => network === 'google'
  ? { reason: `Stump has no connection to Google Business Profile: Google grants its posting access company by company, on application. Someone who manages ${venue.name} posts it.`, source_url: GOOGLE_ACCESS }
  : { reason: `No ${network === 'facebook' ? 'Facebook Page' : 'Instagram account'} connected to Stump is ${venue.name}. Someone who can post there posts it; an owner can connect the company's own in Settings, Accounts.`, source_url: META_ACCESS_SOURCE }

/** The step a person takes, once the post is one the network will take. */
export async function byHandAt(db: D1Database, network: LocalNetwork, venue: VenueRow, delivery: Delivery): Promise<ReservedStep> {
  const text = delivery.item?.text ?? delivery.text
  if (delivery.item || text !== null) {
    const problems = await localProblems(db, network, { id: delivery.item?.id, text, format: delivery.format })
    if (problems.length) refuse(problems.every(problem => problem.code === 'text_too_long') ? 'over_limit' : 'not_publishable', { network, venue_id: venue.id, item_id: delivery.item?.id ?? null, problems: problems.map(({ code, message, media_id }) => ({ code, reason: message, ...(media_id ? { media_id } : {}) })) })
  }
  return { step: delivery.format === 'reply' ? 'Post the reply by hand' : 'Post it by hand', rule: 'connection', read_at: READ_AT, ...why(network, venue) }
}
