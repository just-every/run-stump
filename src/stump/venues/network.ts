import type { AccountRow } from '../accounts/store.ts'
import type { VenueRow } from './model.ts'

// Which network a venue's address is on, and whether that address is one
// connected account's own page.

const handle = (value: string) => value.replace(/^@/, '').toLowerCase()
const FACEBOOK = ['facebook.com', 'fb.com']
/** Where Google Business Profile shows a post or shares one. */
const GOOGLE = ['google.com', 'g.page', 'maps.app.goo.gl', 'share.google', 'posts.gle', 'g.co']

/** Facebook, Instagram or Google Business Profile, by host. */
export function localHost(host: string): 'facebook' | 'instagram' | 'google' | null {
  const on = (names: string[]) => names.some(name => host === name || host.endsWith(`.${name}`))
  if (on(FACEBOOK)) return 'facebook'
  if (on(['instagram.com'])) return 'instagram'
  return on(GOOGLE) && !/^(?:groups|docs|sites|play|support|developers)\./.test(host) ? 'google' : null
}

export function venueNetwork(venue: Pick<VenueRow, 'url' | 'platform' | 'details'>) {
  const host = venue.url ? new URL(venue.url).hostname.replace(/^www\./, '') : ''
  if (host === 'bsky.app') return 'bluesky'
  if (['x.com', 'twitter.com', 'mobile.twitter.com', 'mobile.x.com'].includes(host)) return 'x'
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return 'linkedin'
  const local = localHost(host)
  if (local) return local
  const details = JSON.parse(venue.details) as { network?: string }
  return (venue.platform ?? details.network)?.toLowerCase() === 'mastodon' ? 'mastodon' : null
}

/** Whether a Facebook or Instagram address is this connected account's own page, or the network itself. */
export function isOwnMetaPage(home: URL, account: Pick<AccountRow, 'handle' | 'network_user_id'>): boolean {
  const parts = home.pathname.split('/').filter(Boolean)
  if (!parts.length) return true
  const named = parts[0] === 'profile.php' ? home.searchParams.get('id') : ['people', 'pages', 'p'].includes(parts[0]!) ? parts.at(-1)!.split('-').at(-1)! : parts.length === 1 ? decodeURIComponent(parts[0]!) : null
  return named !== null && (handle(named) === handle(account.handle) || named === account.network_user_id)
}
