import { BANNED_ACTS, refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { readAccount, type AccountRow } from '../accounts/store.ts'
import { checkDraft, type Brand } from '../drafting/check.ts'
import { draftOf } from '../drafting/items.ts'
import { isLocalNetwork } from '../drafting/local-networks.ts'
import type { StumpPerson } from '../people/store.ts'
import { parseHttpUrl } from '../lib/discovery/url.ts'
import { statusIdIn } from '../lib/mastodon/index.ts'
import type { FullItemRow } from '../publish/items.ts'
import { EDITORS } from '../people/roles.ts'
import { agentRuleBroken } from '../publish/rules.ts'
import { strangerRule } from '../publish/stranger.ts'
import { eligibility, gatesOf, memberOf } from './members.ts'
import { byHandAt } from './local-delivery.ts'
import { rulesOf, type VenueRow } from './model.ts'
import { isOwnMetaPage, venueNetwork } from './network.ts'
import { holdFor, routesFor } from './rules.ts'
import { usage } from './limits.ts'

export type DeliveryFormat = 'post' | 'reply' | 'thread'
type Destination = { format: DeliveryFormat | 'pitch'; target: URL | null }
export interface Delivery {
  format: DeliveryFormat
  target: URL | null
  account_id: string | null
  person: StumpPerson
  at: number
  item: FullItemRow | null
  text: string | null
  generated: boolean
  exact: boolean
}

const handle = (value: string) => value.replace(/^@/, '').toLowerCase()

/** An API grant is usable only for the account and destination it can actually reach. */
function matches(venue: VenueRow, delivery: Destination, account: AccountRow) {
  if (account.network !== venueNetwork(venue, [account]) || !venue.url) return false
  const home = new URL(venue.url)
  if (account.network === 'facebook' || account.network === 'instagram') return !delivery.target && isOwnMetaPage(home, account)
  if (delivery.format === 'reply' && delivery.target && account.network !== 'bluesky') {
    if (account.network === 'x') return /^\/[^/]+\/status(?:es)?\/\d{1,19}\/?$/.test(delivery.target.pathname)
    if (account.network === 'mastodon') return statusIdIn(delivery.target) !== null
    return false
  }
  if (delivery.target) {
    if (account.network !== 'bluesky' || delivery.format !== 'reply' || delivery.target.origin !== 'https://bsky.app'
      || !/^\/profile\/[^/]+\/post\/[\w.:-]+\/?$/.test(delivery.target.pathname)) return false
    if (/^\/profile\/[^/]+\/post\//.test(home.pathname)) return home.pathname === delivery.target.pathname
  }
  const details = JSON.parse(venue.details) as { handle?: string | null }
  const path = home.pathname.replace(/\/+$/, '')
  if (account.network === 'mastodon' && (!account.instance || home.origin !== new URL(account.instance).origin)) return false
  if (account.network === 'linkedin') return !path || details.handle != null && handle(details.handle) === handle(account.handle)
  const profile = account.network === 'bluesky' ? /^\/profile\/([^/]+)$/.exec(path)?.[1]
    : account.network === 'mastodon' ? /^\/@([^/]+)$/.exec(path)?.[1] : /^\/([^/]+)$/.exec(path)?.[1]
  const own = handle(account.handle)
  const sameHandle = (recorded: string) => handle(recorded) === own
    || account.network === 'mastodon' && handle(recorded) === own.split('@')[0]
  if (details.handle && !sameHandle(details.handle)) return false
  if (account.network === 'bluesky' && !account.network_user_id) return false
  return profile ? sameHandle(profile) || profile === account.network_user_id : !path
}

function unreachable(venue: VenueRow, delivery: Destination, account: AccountRow) {
  const network = venueNetwork(venue, [account])
  if (!network || network === 'google') return `Stump has no connection that posts at ${venue.name}. It posts to Bluesky, X, LinkedIn, Facebook Page and Instagram addresses, and to the Mastodon server of a connected account.`
  if (network === account.network && account.network_user_id && !delivery.target) {
    return `Account ${account.handle} posts to its own profile, and the venue's recorded address is another page. Record a venue at that profile or at the network itself, with its rules.`
  }
  return 'Choose a connected account with access to publish this format to the exact destination.'
}

export function connectedPostingIssue(venue: VenueRow, delivery: Destination, account: AccountRow) {
  const posting = routesFor(venue).reasons.find(reason => reason.route === 'publish')!
  if (!posting.open) return { rule: posting.rule, reason: posting.because, source_url: posting.source_url ?? null }
  const grant = rulesOf(venue).posting
  if (!grant?.sourced || !grant.source_url || !grant.read_at) {
    return { rule: 'posting', reason: 'Record the source and read date for connected posting.', source_url: posting.source_url ?? null }
  }
  if (!matches(venue, delivery, account)) {
    return { rule: 'posting', reason: unreachable(venue, delivery, account), source_url: posting.source_url ?? null }
  }
  return null
}

export function itemVenueIssue(venue: VenueRow, row: { format: Destination['format']; reply_to: string | null }, account: AccountRow) {
  const url = row.reply_to ? (JSON.parse(row.reply_to) as { url: string }).url : null
  return connectedPostingIssue(venue, { format: row.format, target: url ? parseHttpUrl(url) : null }, account)
}

export interface ReservedStep { step: string; reason: string; rule: string; source_url: string | null; read_at: string | null }

export async function routeDelivery(ctx: ActionContext, venue: VenueRow, delivery: Delivery, brand: Brand): Promise<ReservedStep> {
  const routes = routesFor(venue), rules = rulesOf(venue)
  if (!routes.routes.length) {
    const closed = routes.reasons[0]!
    refuse('route_closed', { venue_id: venue.id, venue: venue.name, rule: closed.rule, reason: `${venue.name}: ${closed.because}`,
      ...(closed.rule === 'self_promotion' ? { route: 'skip', source_url: closed.source_url, read_at: closed.read_at } : {}) })
  }
  const writing = routes.reasons.find(reason => reason.route === 'handoff_draft')!
  const posting = routes.reasons.find(reason => reason.route === 'publish')!
  const isReply = delivery.format === 'reply'
  const manual = (step: string, reason: string, rule: string, source_url: string | null, read_at: string | null): ReservedStep =>
    ({ step, reason, rule, source_url, read_at })
  if (delivery.exact && !venue.url && !delivery.target) {
    refuse('route_unavailable', { venue_id: venue.id, reason: 'Record the exact destination for this delivery.' })
  }
  const network = venueNetwork(venue, (await ctx.db.prepare("SELECT network,instance FROM stump_accounts WHERE network='mastodon' AND state<>'disconnected'").all<Pick<AccountRow, 'network' | 'instance'>>()).results)
  // The company's own channel where Stump has no way to publish needs no rule from anybody: a person posts there because Stump cannot.
  // On LinkedIn it publishes to a member's profile and to no page.
  const unpublished = !network || network === 'linkedin' && /^\/(?:company|school|showcase)\//.test(new URL(venue.url!).pathname)
  if (venue.kind === 'own_channel' && writing.open && !posting.open && !posting.source_url) {
    if (unpublished) return manual(isReply ? 'Post the reply by hand' : 'Post it by hand', `Stump does not publish to ${venue.name}.`, 'posting', null, null)
    // Nor does a Facebook Page, Instagram account or Google profile no connected account reaches, once the post is one the network takes.
    if (isLocalNetwork(network)) {
      const { results } = await ctx.db.prepare("SELECT * FROM stump_accounts WHERE network=? AND state<>'disconnected'").bind(network).all<AccountRow>()
      if (!results.some(account => matches(venue, { format: delivery.format, target: null }, account))) return byHandAt(ctx.db, network, venue, delivery)
    }
  }
  if (!posting.open && delivery.exact && !posting.source_url && (writing.open || !writing.source_url)) {
    refuse('route_unavailable', { venue_id: venue.id, rule: 'posting', reason: 'Record the terms that reserve this act for a person.' })
  }
  if (!posting.open) return manual(isReply ? 'Write and post the reply' : 'Write and post the submission',
    posting.because, 'posting', posting.source_url ?? null, posting.read_at ?? null)
  if (!writing.open && (!delivery.item || delivery.item.ai || delivery.item.agent || delivery.generated)) {
    return manual(isReply ? 'Write and post the reply' : 'Write and post the submission',
      writing.because, 'ai_text', writing.source_url ?? null, writing.read_at ?? null)
  }
  if (network === 'linkedin' && isReply) {
    if (!delivery.target || !/^\/(?:feed\/update\/urn:li:|posts\/)/.test(delivery.target.pathname)) {
      refuse('invalid_arguments', { field: 'thread_url', reason: 'Give the LinkedIn post the reply answers.' })
    }
    const source = BANNED_ACTS.comment_linkedin!
    return manual('Post the reply by hand', 'Stump cannot comment through the LinkedIn posting integration.', 'posting', source.source, source.read_at ?? null)
  }
  const accountId = delivery.account_id
  const wanted = accountId ? await readAccount(ctx.db, accountId) : null
  if (accountId && !wanted) refuse('not_found', { account_id: accountId })
  // An account whose access has run out still shows who engaged with it; someone else's own account says nothing about this one's reply.
  let accounts = wanted ? [wanted] : network ? (await ctx.db.prepare(`SELECT * FROM stump_accounts WHERE network=?1 AND state<>'disconnected'
    AND (owner_kind='company' OR (owner_person_id=?2 AND owner_person_id=?3)) ORDER BY id`)
    .bind(network, ctx.person.id, delivery.person.id).all<AccountRow>()).results : []
  if (isReply && delivery.target) {
    const answers = await Promise.all(accounts.map(account => strangerRule(ctx.db, network, [account], delivery.target!)))
    const stranger = answers.length ? answers.every(Boolean) && answers[0] : await strangerRule(ctx.db, network, [], delivery.target)
    if (stranger) return manual('Post the reply by hand', stranger.reason, 'posting', stranger.source.source, stranger.source.read_at ?? null)
    accounts = accounts.filter((_account, index) => !answers[index])
  }
  const candidates = accounts.filter(candidate => candidate.state === 'connected' && candidate.credentials && (!delivery.item?.network || delivery.item.network === candidate.network) && matches(venue, delivery, candidate)
    && EDITORS.includes(ctx.person.role)
    && (candidate.owner_kind === 'company' || candidate.owner_person_id === ctx.person.id && candidate.owner_person_id === delivery.person.id))
  const account = candidates.find(candidate => !ctx.agent || !agentRuleBroken(candidate))
  if (!account) {
    const broken = candidates[0] && agentRuleBroken(candidates[0])
    if (broken) refuse('route_unavailable', { venue_id: venue.id, account_id: candidates[0]!.id, reason: broken.message, source: broken.source })
    const lapsed = accounts.find(candidate => candidate.state === 'expired' && matches(venue, delivery, candidate))
    if (lapsed) refuse('account_not_connected', { account_id: lapsed.id, state: lapsed.state, reconnect_url: lapsed.reconnect_url, reason: 'Software may post this here, from that account.' })
    // Nothing connected reaches this Facebook, Instagram or Google address: the post is ready for a person to put there.
    if (isLocalNetwork(network) && !wanted) return byHandAt(ctx.db, network, venue, delivery)
    refuse('route_unavailable', { venue_id: venue.id, account_id: accountId, format: delivery.format,
      reason: 'Choose a connected account with access to publish this format to the exact destination.' })
  }
  if (network === 'linkedin' && delivery.format !== 'post') {
    refuse('route_unavailable', { venue_id: venue.id, account_id: account.id, format: delivery.format, reason: 'The LinkedIn posting integration supports single posts.' })
  }
  if (Object.values(gatesOf(venue)).some(Boolean)) {
    const member = account.owner_kind === 'person' ? (await memberOf(ctx.db, venue.id, delivery.person.id)).member : null
    if (!member || handle(member.handle) !== handle(account.handle) || !eligibility(venue, delivery.person.id, member, delivery.at).eligible) {
      refuse('route_unavailable', { venue_id: venue.id, account_id: account.id, rule: 'gates',
        reason: 'The connected account must be recorded as meeting this venue’s posting gates.', source_url: rules.gates?.source_url ?? null })
    }
  }
  const target = delivery.target?.href ?? null
  const hold = holdFor(venue, { account_id: account.id, text: delivery.item?.text ?? delivery.text, parts: delivery.item?.parts ?? null,
    reply_to: isReply ? JSON.stringify({ url: target }) : null, options: JSON.stringify({ thread_url: target }) }, delivery.at)
  if (hold) refuse('venue_rule', { venue_id: venue.id, account_id: account.id, ...hold })
  if (delivery.item) {
    const checked = await checkDraft(ctx.db, brand, { ...draftOf({ ...delivery.item }), account_id: account.id }, delivery.person, ctx.now())
    const flags = checked.flags.filter(flag => flag.blocking)
    if (flags.length) refuse('variant_flagged', { item_id: delivery.item.id, account_id: account.id, flags })
  }
  const capacity = await usage(ctx.db, venue, delivery.at, delivery.item?.id)
  if (!capacity.open) refuse('shared_limit', { venue_id: venue.id, account_id: account.id, rule: 'shared_limit', next_open_at: capacity.next_open_at })
  // The schedule action still checks the draft, authority, sign-off, Pause and provider requirements.
  const issue = connectedPostingIssue(venue, delivery, account)
  if (issue) refuse('route_unavailable', { venue_id: venue.id, account_id: account.id, ...issue })
  refuse('route_publish', { venue_id: venue.id, venue: venue.name, route: 'publish', rule: 'posting', reason: posting.because,
    source_url: posting.source_url, read_at: posting.read_at, account_id: account.id, item_id: delivery.item?.id ?? null,
    format: delivery.format, target_url: target ?? venue.url, at: new Date(delivery.at).toISOString(),
    next: delivery.item ? { tool: 'stump.items.schedule', action: 'schedule' } : { tool: 'stump.drafts.write', action: 'create' } })
}
